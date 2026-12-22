// The dome. Gases, carbon, food, water and heat are stocks; every flow moves something from one stock to another.
// Kilograms, kWh, kcal and litres, all per sol. Day and night are averaged: at play speed they would only flicker.
import { co2Factor, clamp, lightFactor, lines, nutrientFactor, potatoHarvestIndex, potatoWarmth, soyWarmth, sunFactor } from './curves';
import { burn, createCrew, inspired, live, weightLoss, workRate, type Air, type Body } from './crew';
import { planEvents, type PlannedEvent } from './events';
import { foodLevel, LEVELS } from './levels';
import { P } from './params';
import { createRandom } from './rng';
import {
  CREW_SIZE, SOLS_TO_RESCUE,
  type ActionId, type ActionState, type ActiveEvent, type CO2Flows, type Controls, type DeathCause, type FoodFlows, type LogEntry,
  type O2Flows, type PowerFlows, type Simulation, type Snapshot,
} from './types';

export const DEFAULT_CONTROLS: Controls = { lamps: 0.55, potatoShare: 0.7, scrubber: 0.45, electrolysis: 0.7, ration: 2100, compost: 0.2 };

const LIMITS: Record<keyof Controls, readonly [number, number]> = {
  lamps: [0, 1], potatoShare: [0, 1], scrubber: [0, 1], electrolysis: [0, 1], ration: [1000, 3200], compost: [0, 1],
};

/** Fixed step, in sols. CO2 turns over faster than this, so its sinks are solved for the end of the step (see settle). */
export const STEP = 0.1;

const GAS = 8.314462; // J per mol per K
const MOLAR = { o2: 0.031998, co2: 0.04401, n2: 0.028014 }; // kg per mol
const CARBON = 12.011 / 44.01; // kg of carbon per kg of CO2
const KELVIN = 273.15;
const HOURS = 24.66; // hours in a sol
const HYDROGEN_KWH = 4.96; // energy that leaves with the hydrogen, per kg of O2: 285.8 kJ per mol of water split
const KCAL_CARBON = P.co2PerKcal * CARBON;
const VOLUME = (2 / 3) * Math.PI * P.domeRadiusM ** 3;
const FLOOR = Math.PI * P.domeRadiusM ** 2;
const SHELL = 2 * FLOOR;
// ppm in Biosphere 2, where the concrete was measured, near 88 kPa of air.
const PPM_PER_KPA = 1e6 / 88;
// Discharge 0.6 times the choked-flow constant for air at 20 °C, in kg per sol per m2 of hole per Pa.
const HOLE_FLOW = 0.6 * 0.00236 * HOURS * 3600;

const JOBS: Record<ActionId, { sols: number; uses: number | null }> = {
  dustPanels: { sols: 8, uses: null },
  patchLeak: { sols: 5, uses: null },
  sealConcrete: { sols: 14, uses: 1 },
  releaseO2: { sols: 4, uses: 3 },
  clearBlight: { sols: 7, uses: null },
};
const JOB_IDS = Object.keys(JOBS) as ActionId[];
const RELEASE_SOLS = 8; // the bank empties over this time

type Stand = { /** share of the beds */ share: number; lush: number; health: number; /** kg dry on the way to food, in two stages */ filling: [number, number] };
type Totals = Snapshot['totals'];

const noO2 = (): O2Flows => ({ crops: 0, electrolysis: 0, reserve: 0, crew: 0, soil: 0, fire: 0, leak: 0 });
const noCO2 = (): CO2Flows => ({ crew: 0, soil: 0, crops: 0, scrubber: 0, concrete: 0, fire: 0, leak: 0 });
const O2_KEYS = Object.keys(noO2()) as (keyof O2Flows)[];
const CO2_KEYS = Object.keys(noCO2()) as (keyof CO2Flows)[];

class Dome implements Simulation {
  private readonly entries: LogEntry[] = [];
  private readonly controls: Controls = { ...DEFAULT_CONTROLS };
  private readonly plan: PlannedEvent[];
  private readonly fireLuck: () => number;
  /** What makes this dome different: its soil, the sunlight of its site, and the season in which it was sealed. */
  private readonly vigour: number;
  private readonly daylight: number;
  private readonly season: number;
  private cached: Snapshot | null = null;

  private steps = 0;
  private pending = 0;
  private status: Snapshot['status'] = 'running';
  private result: Snapshot['result'] = null;

  // Air
  private o2: number;
  private co2: number;
  private n2: number;
  private warmth = P.setpointC;
  private lostN2 = 0;
  // Carbon, kg of C
  private bulk = P.bulkCarbon * P.bedAreaM2;
  private labile: number;
  private readonly startSoil: number;
  private fresh = 0;
  private residue = P.startResidueKg * P.residueCarbon;
  private greens: number; // leaves and stems still growing
  private bodies = 0; // change in the carbon of the crew since the start
  private foodCarbon = P.startFoodKcal * P.startFoodCarbon;
  private concreteCO2 = 0;
  // Everything else
  private nutrients = P.startNutrients;
  private sealed = false;
  private battery = P.batteryKWh * P.startBattery;
  private dust = 0.02;
  private litres = P.startWaterL;
  private food = P.startFoodKcal;
  private foodProtein = (P.startFoodKcal / 1000) * P.startFoodProtein;
  private foodFat = (P.startFoodKcal / 1000) * P.startFoodFat;
  private readonly potato: Stand;
  private readonly soy: Stand;
  private readonly crew: Body[] = createCrew();
  private deaths: DeathCause[] = [];

  private blight = false;
  private holeM2 = 0;
  private job: { id: ActionId; done: number } | null = null;
  private readonly uses = new Map<ActionId, number>(JOB_IDS.flatMap((id) => (JOBS[id].uses === null ? [] : [[id, JOBS[id].uses]])));
  private releasing = 0; // kg still to come from the open bank
  private fireKg = 0; // kg of waste still burning
  private readonly cleared = new Set<PlannedEvent>();
  private readonly said = new Set<string>();

  // The flows of the last step
  private o2Flows = noO2();
  private co2Flows = noCO2();
  private powerFlows: PowerFlows = { solar: 0, lamps: 0, heating: 0, scrubber: 0, electrolysis: 0, base: 0 };
  private foodFlows: FoodFlows = { potatoes: 0, soybeans: 0, eaten: 0, spoiled: 0 };
  private supplied = 1;
  private eatenProtein = 0;
  private limitedBy: Snapshot['crops']['limitedBy'] = 'none';
  private readonly totals: Totals = { o2: noO2(), co2: noCO2() };

  constructor(seed: number) {
    if (!Number.isFinite(seed)) throw new Error(`Bad seed: ${seed}`);
    this.plan = planEvents(seed);
    this.fireLuck = createRandom(seed ^ 0xf17e);
    const site = createRandom(seed ^ 0xd03e);
    this.vigour = P.soilLeast + site() * (P.soilMost - P.soilLeast);
    this.daylight = P.siteDim + site() * (P.siteBright - P.siteDim);
    this.season = site() * P.yearSols;
    this.labile = P.startLabileKg;
    this.startSoil = this.bulk + this.labile;
    const moles = (kPa: number): number => (kPa * 1000 * VOLUME) / (GAS * (KELVIN + P.setpointC));
    this.o2 = moles(P.startO2KPa) * MOLAR.o2;
    this.co2 = moles(P.startCO2KPa) * MOLAR.co2;
    this.n2 = moles(P.startPressureKPa - P.startO2KPa - P.startCO2KPa) * MOLAR.n2;
    // The beds were planted long before the doors closed, so harvests are already on the way.
    const share = DEFAULT_CONTROLS.potatoShare;
    const area = P.bedAreaM2 * P.daysPerSol * P.realism * 0.62;
    const stage = P.cropDelay / 2;
    const potatoes = area * share * P.potatoGrowth;
    const beans = area * (1 - share) * P.soyGrowth;
    const tubers = potatoes * P.potatoHarvest * stage;
    const pods = beans * P.soyHarvest * stage;
    this.potato = { share, lush: 0.8, health: 1, filling: [tubers, tubers] };
    this.soy = { share: 1 - share, lush: 0.8, health: 1, filling: [pods, pods] };
    this.greens = P.cropDelay * (potatoes * P.potatoCarbon + beans * P.soyCarbon) - 2 * (tubers * P.potatoCarbon + pods * P.soyBeanCarbon);
    this.say('info', '돔이 밀폐됐습니다. 구조선이 500솔 뒤에 도착합니다.');
    const soil =
      this.vigour > 1.4 ? '토양의 활동이 활발합니다. 미생물이 산소를 많이 소모합니다.' : this.vigour < 0.8 ? '토양의 활동이 적습니다. 미생물이 산소를 조금 소모합니다.' : '토양의 활동은 보통입니다.';
    const light = this.daylight > 1.1 ? '햇빛이 풍부한 곳입니다.' : this.daylight < 0.9 ? '햇빛이 적은 곳입니다.' : '햇빛은 보통입니다.';
    this.say('info', `${soil} ${light}`);
    this.flow(0);
  }

  get log(): readonly LogEntry[] {
    return this.entries;
  }

  get snapshot(): Snapshot {
    return (this.cached ??= this.describe());
  }

  setControls(next: Partial<Controls>): void {
    for (const [key, value] of Object.entries(next)) {
      if (!Object.hasOwn(LIMITS, key)) throw new Error(`Unknown control "${key}"`);
      if (typeof value !== 'number' || Number.isNaN(value)) throw new Error(`Control "${key}" must be a number, got ${String(value)}`);
    }
    for (const [key, value] of Object.entries(next) as [keyof Controls, number][]) this.controls[key] = clamp(value, ...LIMITS[key]);
    this.cached = null;
  }

  act(id: ActionId): boolean {
    if (!Object.hasOwn(JOBS, id)) throw new Error(`Unknown job "${String(id)}"`);
    if (this.obstacle(id) !== null) return false;
    this.job = { id, done: 0 };
    this.cached = null;
    return true;
  }

  advance(sols: number): void {
    if (!Number.isFinite(sols) || sols < 0) throw new Error(`advance() needs a number of sols of 0 or more, got ${sols}`);
    if (this.status !== 'running') return;
    this.pending += sols;
    // The small allowance keeps the step count the same however the time is cut into pieces.
    while (this.pending >= STEP - 1e-7 && this.status === 'running') {
      this.pending -= STEP;
      this.step(STEP);
      this.cached = null;
    }
  }

  /** kg of carbon in every place it can be, counted from the start. For the conservation test. */
  carbonLedger(): number {
    const gone = -(this.totals.co2.scrubber + this.totals.co2.leak) * CARBON;
    const growing = (this.potato.filling[0] + this.potato.filling[1]) * P.potatoCarbon + (this.soy.filling[0] + this.soy.filling[1]) * P.soyBeanCarbon;
    return this.co2 * CARBON + this.bulk + this.labile + this.fresh + this.residue + this.greens + growing + this.bodies + this.foodCarbon + this.concreteCO2 * CARBON + gone;
  }

  /** kg of each gas in the air, and the nitrogen lost so far. For the conservation test. */
  airMass(): { o2: number; co2: number; n2: number; lostN2: number } {
    return { o2: this.o2, co2: this.co2, n2: this.n2, lostN2: this.lostN2 };
  }

  private get sol(): number {
    return this.steps * STEP;
  }

  private kPa(kg: number, molar: number): number {
    return ((kg / molar) * GAS * (KELVIN + this.warmth)) / VOLUME / 1000;
  }

  private air(): Air {
    const o2KPa = this.kPa(this.o2, MOLAR.o2);
    const co2KPa = this.kPa(this.co2, MOLAR.co2);
    return {
      o2KPa,
      co2KPa,
      pressureKPa: o2KPa + co2KPa + this.kPa(this.n2, MOLAR.n2),
      temperatureC: this.warmth,
      fireDamage: this.fireKg > 0 ? 0.4 : 0,
      waterOut: this.litres <= 0,
    };
  }

  private say(tone: LogEntry['tone'], text: string): void {
    this.entries.push({ sol: this.sol, tone, text });
  }

  /** Says something when a state begins, and again only after it has fully ended. */
  private notice(key: string, begins: boolean, ended: boolean, tone: LogEntry['tone'], text: string): void {
    if (begins && !this.said.has(key)) {
      this.said.add(key);
      this.say(tone, text);
    } else if (ended) this.said.delete(key);
  }

  /** 0..1: how strongly an event of this kind is felt now, with soft edges. Times the chosen strength. */
  private strength(id: PlannedEvent['id'], from: number, to: number, rise: number, fall: number): number {
    let most = 0;
    for (const e of this.plan) {
      if (e.id !== id || e.endSol === null || this.sol < e.startSol || this.sol > e.endSol) continue;
      const edge = Math.min(1, (this.sol - e.startSol) / rise, (e.endSol - this.sol) / fall);
      most = Math.max(most, edge * (from + e.severity * (to - from)));
    }
    return most;
  }

  private step(dt: number): void {
    this.events();
    this.work(dt);
    const air = this.flow(dt);

    // Air
    const o2Before = this.o2;
    for (const key of O2_KEYS) {
      this.o2 += this.o2Flows[key] * dt;
      this.totals.o2[key] += this.o2Flows[key] * dt;
    }
    for (const key of CO2_KEYS) {
      this.co2 += this.co2Flows[key] * dt;
      this.totals.co2[key] += this.co2Flows[key] * dt;
    }
    if (this.o2 < 0 || this.co2 < 0) throw new Error(`The air ran negative on sol ${this.sol}: ${this.o2} kg O2 (from ${o2Before}), ${this.co2} kg CO2`);
    this.steps++;
    this.fire(air, dt);
    this.watch(this.air());
    this.finish();
  }

  /** Works out every flow for the present state. Moves the stocks that are not air by dt; 0 only looks. */
  private flow(dt: number): Air {
    const air = this.air();
    const c = this.controls;
    const storm = this.strength('dustStorm', P.stormMinLoss, P.stormMaxLoss, 6, 12);
    const cold = this.strength('coldSnap', P.coldMinK, P.coldMaxK, 5, 8);
    const failed = this.strength('lampFailure', 0.45, 0.75, 1, 1);
    const sun = this.daylight * sunFactor(this.sol + this.season) * (1 - storm);
    const alive = this.crew.filter((b) => b.alive);
    // Nobody can burn energy without oxygen.
    const breath = clamp(inspired(air) / 6, 0, 1);
    const burned = alive.map((b) => burn(b, this.warmth) * breath);
    const burnedAll = burned.reduce((a, b) => a + b, 0);

    // Power: what every machine asks for, then what it gets.
    const lampMol = c.lamps * P.lampMol * (1 - failed);
    const lampKWh = (lampMol * P.bedAreaM2) / (3.6 * P.lampEfficacy * P.lampDelivery);

    // Concrete: slower as the carbonated skin grows.
    const skin = this.concreteCO2 / (P.concreteCapacity * P.concreteAreaM2);
    const concretePerKPa =
      P.concreteRate * P.concreteAreaM2 * PPM_PER_KPA * P.concreteFresh * Math.max(0, 1 - skin) *
      (P.concreteSkin / (P.concreteSkin + skin)) * (this.sealed ? P.sealing : 1);
    // Soil: old carbon slowly, easy carbon faster, compost fastest. All need warmth and oxygen.
    const pace = P.q10 ** ((this.warmth - 20) / 10) * Math.min(1, air.o2KPa / 10) * (1 + P.tilling * c.compost);
    const bulkOut = P.soilO2 * P.bedAreaM2 * P.daysPerSol * (12.011 / 31.998) * pace * (1 + (this.vigour - 1) * Math.min(1, this.sol / P.soilSettleSols));
    const labileOut = (this.labile / P.labileSols) * pace;
    const freshOut = (this.fresh / P.compostSols) * pace;
    const soilCarbon = bulkOut + labileOut + freshOut;
    // CO2: the pressure at which crops, scrubber and concrete take what the step brings in.
    const foodF = nutrientFactor(this.nutrients);
    const waterF = this.litres > 0 ? 1 : 0.1;
    const bestLight = Math.max(0, lightFactor(P.sunMol * sun + lampMol * this.supplied));
    const bestCrops =
      this.grow(this.potato, P.potatoGrowth, bestLight, 1, foodF, waterF, potatoWarmth(this.warmth)) * (P.potatoCarbon / CARBON) +
      this.grow(this.soy, P.soyGrowth, bestLight, 1, foodF, waterF, soyWarmth(this.warmth)) * (P.soyCarbon / CARBON);
    const co2KPa = this.settle(air.co2KPa, burnedAll * P.co2PerKcal + soilCarbon / CARBON, bestCrops, concretePerKPa, c.scrubber * P.scrubberRate);

    const scrubberKg = (c.scrubber * P.scrubberRate * co2KPa) / (co2KPa + P.scrubberHalfKPa);
    const scrubberKWh = scrubberKg * P.scrubberKWh + c.scrubber * 5; // 5 kWh keeps its fans running
    const electrolysisKg = this.litres > 0 ? c.electrolysis * P.electrolysisMaxKg : 0;
    const electrolysisKWh = electrolysisKg * P.electrolysisKWh;
    const lossPerK = (P.shellU * SHELL * HOURS) / 1000;
    const vent = P.ventKWh * Math.max(0, this.warmth - P.setpointC - 0.5);
    const heatIn = FLOOR * P.sunKWh * P.sunHeat * sun + burnedAll * 1.163e-3;
    const heatOut = lossPerK * (this.warmth - (P.outsideC - cold));
    const wasted = P.baseKWh + lampKWh + scrubberKWh + electrolysisKWh * (1 - HYDROGEN_KWH / P.electrolysisKWh);
    const heatWanted = heatOut - heatIn - wasted + ((P.setpointC - this.warmth) * P.heatStore) / 2;
    const heatingKWh = clamp(heatWanted / P.heatPump, 0, P.heaterMaxKWh);
    const demand = P.baseKWh + lampKWh + scrubberKWh + electrolysisKWh + heatingKWh;
    const solar = P.panelAreaM2 * P.panelEfficiency * P.sunKWh * sun * (1 - this.dust);
    const step = dt > 0 ? dt : STEP;
    this.supplied = clamp((solar * step + this.battery) / (demand * step), 0, 1);
    const got = this.supplied;
    this.powerFlows = {
      solar, lamps: -lampKWh * got, heating: -heatingKWh * got, scrubber: -scrubberKWh * got, electrolysis: -electrolysisKWh * got, base: -P.baseKWh * got,
    };

    const composted = Math.min(c.compost * P.compostMaxKg * P.residueCarbon, this.residue / step);
    const burning = this.fireKg > 0 ? Math.min(12, this.fireKg / step, this.residue / step - composted) : 0; // kg of carbon per sol

    // Crops
    const light = P.sunMol * sun + lampMol * got;
    const lightF = lightFactor(light);
    const co2F = co2Factor(co2KPa);
    const potato = this.grow(this.potato, P.potatoGrowth, lightF, co2F, foodF, waterF, potatoWarmth(this.warmth));
    const soy = this.grow(this.soy, P.soyGrowth, lightF, co2F, foodF, waterF, soyWarmth(this.warmth));
    const gained = Math.max(0, potato) + Math.max(0, soy);
    const fallen = this.greens / P.cropDelay;
    // In the dark, crops live on their own leaves.
    const starving = Math.min(-(Math.min(0, potato) * P.potatoCarbon + Math.min(0, soy) * P.soyCarbon) * Math.min(1, air.o2KPa / 10), this.greens / step - fallen);
    const fixed = Math.max(0, potato) * P.potatoCarbon + Math.max(0, soy) * P.soyCarbon;

    // Air: concrete, holes
    const concrete = concretePerKPa * co2KPa;
    const airKg = this.o2 + this.co2 + this.n2;
    const leakShare = P.leakPerSol + Math.min(1, (this.holeM2 * air.pressureKPa * 1000 * HOLE_FLOW) / Math.max(1e-9, airKg));

    const reserve = Math.min(P.reserveKg / RELEASE_SOLS, this.releasing / step);
    this.o2Flows = {
      crops: Math.max(0, potato) * P.potatoO2 + Math.max(0, soy) * P.soyO2 - starving * (31.998 / 12.011),
      electrolysis: electrolysisKg * got,
      reserve,
      crew: -burnedAll * P.o2PerKcal,
      soil: -soilCarbon * (31.998 / 12.011),
      fire: -burning * (31.998 / 12.011),
      leak: -this.o2 * leakShare,
    };
    this.co2Flows = {
      crew: burnedAll * P.co2PerKcal,
      soil: soilCarbon / CARBON,
      crops: (starving - fixed) / CARBON,
      fire: burning / CARBON,
      scrubber: -scrubberKg * got,
      concrete: -concrete,
      leak: -this.co2 * leakShare,
    };
    this.limitedBy = this.limit(lightF, co2F, foodF, waterF);

    // Harvest
    const tubers = (this.potato.filling[1] * 2) / P.cropDelay;
    const beans = (this.soy.filling[1] * 2) / P.cropDelay;
    // Shares of the meal follow what each body burns. Nobody eats past full weight.
    const served = c.ration * alive.length;
    const wants = alive.map((b, i) => {
      const share = burnedAll > 0 ? (served * (burned[i] ?? 0)) / burnedAll : c.ration;
      return b.massKg >= b.startMassKg ? Math.min(share, burned[i] ?? 0) : share;
    });
    const wanted = wants.reduce((a, b) => a + b, 0);
    const eaten = Math.min(wanted, this.food / step);
    const spoiled = Math.min(this.food * P.spoilPerSol, this.food / step - eaten);
    this.foodFlows = { potatoes: tubers * P.potatoKcal, soybeans: beans * P.soyKcal, eaten: -eaten, spoiled: -spoiled };
    const protein = this.perKcal(this.foodProtein);
    const fat = this.perKcal(this.foodFat);
    this.eatenProtein = alive.length > 0 ? (eaten * protein) / alive.length : 0;
    if (dt === 0) return air;

    // Move the stocks
    this.battery = clamp(this.battery + dt * (solar - demand * got), 0, P.batteryKWh);
    this.dust = clamp(this.dust + dt * ((1 - this.dust) * P.dustPerSol + storm * 0.006), 0, 0.95);
    this.warmth += (dt * (heatIn + wasted * got + heatingKWh * got * P.heatPump - heatOut - vent)) / P.heatStore;
    const greens = fixed - this.fill(this.potato, Math.max(0, potato), potatoHarvestIndex(this.warmth), P.potatoCarbon, dt) - this.fill(this.soy, Math.max(0, soy), P.soyHarvest, P.soyBeanCarbon, dt);
    this.greens = Math.max(0, this.greens + dt * (greens - starving - fallen));
    this.tend(this.potato, lightF, co2F * foodF * potatoWarmth(this.warmth), P.potatoCarbon, this.blight, dt);
    this.tend(this.soy, lightF, co2F * foodF * soyWarmth(this.warmth), P.soyBeanCarbon, false, dt);
    this.replant(c.potatoShare, dt);

    const foodCarbon = this.perKcal(this.foodCarbon);
    const gone = (eaten + spoiled) * dt;
    const oilOut = gone * fat;
    this.foodProtein = Math.max(0, this.foodProtein + dt * (tubers * P.potatoProtein + beans * P.soyProtein) - gone * protein);
    this.foodFat = Math.max(0, this.foodFat + dt * (tubers * P.potatoFat + beans * P.soyFat) - oilOut);
    this.foodCarbon = Math.max(0, this.foodCarbon + dt * (tubers * P.potatoCarbon + beans * P.soyBeanCarbon) - gone * foodCarbon);
    this.food = Math.max(0, this.food + dt * (tubers * P.potatoKcal + beans * P.soyKcal) - gone);
    // What the body does not burn or store goes to the compost store, with what spoiled.
    const kept = eaten * Math.min(KCAL_CARBON, foodCarbon);
    this.bodies += dt * (kept - burnedAll * KCAL_CARBON);
    this.residue = Math.max(0, this.residue + dt * (fallen + (eaten + spoiled) * foodCarbon - kept - composted - burning));
    this.fireKg = Math.max(0, this.fireKg - burning * dt);

    this.bulk -= bulkOut * dt;
    this.labile = Math.max(0, this.labile - labileOut * dt);
    this.fresh = Math.max(0, this.fresh + (composted - freshOut) * dt);
    this.nutrients = clamp(
      this.nutrients + dt * (P.nutrientBase + (freshOut / P.residueCarbon) * P.nutrientReturn - gained * P.nutrientUse), 0, 1);
    this.concreteCO2 += concrete * dt;
    this.releasing = Math.max(0, this.releasing - reserve * dt);
    this.lostN2 += this.n2 * leakShare * dt;
    this.n2 -= this.n2 * leakShare * dt;
    this.litres = clamp(
      this.litres + dt * (burnedAll * P.metabolicWater - P.waterLossL * (1 + 4 * (1 - got)) - electrolysisKg * got * P.electrolysisWater), 0, P.startWaterL * 1.2);

    alive.forEach((b, i) => {
      const portion = wanted > 0 ? (eaten * (wants[i] ?? 0)) / wanted : 0;
      const cause = live(b, air, portion, burned[i] ?? 0, portion * protein, fat * 9, this.sol, dt);
      if (cause !== null) this.died(b, cause);
    });
    return air;
  }

  /** CO2 pressure at the end of a step in which the sinks work at that same pressure. Always above zero, however strong they are. */
  private settle(now: number, sourceKg: number, crops: number, concrete: number, scrubber: number): number {
    const perKPa = this.co2 / now; // kg
    let low = 0;
    let high = now + (sourceKg * STEP) / perKPa;
    for (let i = 0; i < 14; i++) {
      const p = (low + high) / 2;
      const taken = crops * co2Factor(p) + concrete * p + (scrubber * p) / (p + P.scrubberHalfKPa);
      if (p + (STEP * (taken - sourceKg)) / perKPa > now) high = p;
      else low = p;
    }
    return (low + high) / 2;
  }

  /** How much of a nutrient one kcal of the store carries. */
  private perKcal(stock: number): number {
    return this.food > 0 ? stock / this.food : 0;
  }

  /** kg dry per sol. Negative when the light is too weak to live on. */
  private grow(s: Stand, best: number, light: number, co2: number, food: number, water: number, warmth: number): number {
    const leaves = P.bedAreaM2 * s.share * s.lush * s.health * best * P.realism * P.daysPerSol;
    return light <= 0 ? leaves * light : leaves * light * co2 * food * water * warmth;
  }

  /** Sends new growth towards the harvest. Returns the carbon per sol that went into the eatable part. */
  private fill(s: Stand, growth: number, eatable: number, carbon: number, dt: number): number {
    const pass = 2 / P.cropDelay;
    const [first, second] = s.filling;
    s.filling = [first + dt * (growth * eatable - first * pass), second + dt * (first - second) * pass];
    return growth * eatable * carbon;
  }

  /** Leaves follow the conditions; blight, frost and thirst kill plants and what grows on them. */
  private tend(s: Stand, light: number, rest: number, carbon: number, blight: boolean, dt: number): void {
    const target = clamp(0.3 + 1.1 * Math.max(0, light) * rest, 0, 1);
    s.lush += (dt * (target - s.lush)) / (target > s.lush ? P.canopyGrow : P.canopyFade);
    const dying = (blight ? P.blightPerSol : 0) + lines(this.warmth, [[-6, 0.2], [4, 0]]) + (this.litres > 0 ? 0 : 0.05);
    if (dying > 0) {
      s.health *= 1 - dying * dt;
      this.waste(s, dying * dt, carbon);
    } else s.health = Math.min(1, s.health + 0.018 * dt);
  }

  private waste(s: Stand, share: number, carbon: number): void {
    this.residue += (s.filling[0] + s.filling[1]) * share * carbon;
    s.filling = [s.filling[0] * (1 - share), s.filling[1] * (1 - share)];
  }

  /** New beds start bare. */
  private replant(wanted: number, dt: number): void {
    const move = clamp(wanted - this.potato.share, -P.replantRate * dt, P.replantRate * dt);
    if (Math.abs(move) < 1e-9) return;
    const grows = move > 0 ? this.potato : this.soy;
    const shrinks = move > 0 ? this.soy : this.potato;
    const amount = Math.abs(move);
    grows.lush *= grows.share / (grows.share + amount);
    grows.share += amount;
    shrinks.share = Math.max(0, shrinks.share - amount);
  }

  private limit(light: number, co2: number, food: number, water: number): Snapshot['crops']['limitedBy'] {
    if (this.blight && this.potato.share > 0.1 && this.potato.health < 0.75) return 'blight';
    const warmth = this.potato.share * potatoWarmth(this.warmth) + this.soy.share * soyWarmth(this.warmth);
    const factors = [['water', water], ['co2', co2], ['nutrients', food], ['temperature', warmth], ['light', light]] as const;
    let worst: (typeof factors)[number] = factors[0];
    for (const f of factors) if (f[1] < worst[1]) worst = f;
    return worst[1] >= 0.85 ? 'none' : worst[0];
  }

  /** True in the one step that begins at this sol. */
  private reached(sol: number): boolean {
    return this.sol >= sol - 1e-9 && this.sol < sol + STEP - 1e-9;
  }

  private events(): void {
    for (const e of this.plan) {
      if (this.cleared.has(e)) continue;
      if (e.warnSol < e.startSol && this.reached(e.warnSol)) this.say('warn', this.forecast(e));
      if (this.reached(e.startSol)) this.hit(e);
      if (e.endSol !== null && this.reached(e.endSol)) {
        if (e.id === 'dustStorm') this.say('info', '모래폭풍이 끝났습니다. 먼지가 쌓인 태양광 패널은 발전량이 줄었습니다.');
        if (e.id === 'coldSnap') this.say('good', '한파가 끝났습니다. 난방 전력 수요가 줄었습니다.');
        if (e.id === 'lampFailure') this.say('good', '재배등이 복구됐습니다.');
      }
    }
  }

  private forecast(e: PlannedEvent): string {
    const hard = e.severity > 0.6;
    const inSols = `${e.startSol - e.warnSol}솔 뒤`;
    if (e.id === 'dustStorm') return `${inSols} ${hard ? '강한 ' : ''}모래폭풍이 닥칩니다. 일조량과 태양광 발전량이 줄어듭니다. 배터리를 충전하세요.`;
    if (e.id === 'coldSnap') return `${inSols} ${hard ? '심한 ' : ''}한파가 옵니다. 난방에 전력이 더 필요합니다.`;
    if (e.id === 'blight') return '감자 잎에 역병 반점이 생겼습니다. 퍼지기 전에 제거하세요.';
    return `재배등 일부가 ${inSols} 꺼집니다. 식량과 산소를 비축하세요.`;
  }

  private hit(e: PlannedEvent): void {
    if (e.id === 'meteorite') {
      const mm = P.holeMinMm + e.severity * (P.holeMaxMm - P.holeMinMm);
      this.holeM2 += Math.PI * (mm / 2000) ** 2;
      this.say('bad', `운석이 돔에 ${mm.toFixed(1)} mm 구멍을 냈습니다. 공기가 새고 있으니 막으세요.`);
    } else if (e.id === 'blight') {
      this.blight = true;
      this.say('bad', '역병으로 감자가 죽고 있습니다. 아직 살아 있는 감자를 지키세요.');
    } else if (e.id === 'dustStorm') this.say('bad', '모래폭풍이 닥쳤습니다. 패널 발전량과 작물에 닿는 햇빛이 줄었습니다.');
    else if (e.id === 'coldSnap') this.say('warn', '한파가 닥쳤습니다. 난방에 전력이 더 듭니다.');
    else this.say('warn', '재배등 여러 개가 꺼졌습니다. 복구될 때까지 작물 성장과 산소 생산이 줄어듭니다.');
  }

  private obstacle(id: ActionId): string | null {
    if (this.status !== 'running') return '임무가 끝났습니다';
    if (this.job?.id === id) return '대원이 이미 작업하고 있습니다';
    if (this.uses.get(id) === 0) return id === 'releaseO2' ? '예비 산소가 없습니다' : '이미 끝낸 작업입니다';
    if (id === 'dustPanels') {
      if (this.strength('dustStorm', 1, 1, 1, 1) > 0) return '폭풍이 끝나기를 기다리세요';
      if (this.dust < 0.05) return '패널이 깨끗합니다';
    }
    if (id === 'patchLeak' && this.holeM2 === 0) return '누출 구멍이 없습니다';
    if (id === 'clearBlight' && !this.spotted()) return '역병이 없습니다';
    if (id === 'releaseO2' && this.releasing > 0) return '예비 산소를 방출 중입니다';
    return this.job === null ? null : '대원이 다른 작업 중입니다';
  }

  /** The blight that shows now, spreading or not yet. */
  private spotted(): PlannedEvent | undefined {
    return this.plan.find((e) => e.id === 'blight' && !this.cleared.has(e) && this.sol >= e.warnSol);
  }

  private work(dt: number): void {
    if (this.job === null) return;
    const { id } = this.job;
    this.job.done += (dt * workRate(this.crew, this.air())) / JOBS[id].sols;
    if (id === 'dustPanels' && this.strength('dustStorm', 1, 1, 1, 1) > 0) {
      this.job = null;
      this.say('warn', '폭풍 때문에 패널 청소가 중단됐습니다.');
      return;
    }
    if (this.job.done < 1) return;
    this.job = null;
    const left = this.uses.get(id);
    if (left !== undefined) this.uses.set(id, left - 1);
    if (id === 'dustPanels') {
      this.dust = 0.02;
      this.say('good', '패널이 깨끗해졌습니다. 발전량이 회복됐습니다.');
    } else if (id === 'patchLeak') {
      this.holeM2 = 0;
      for (const e of this.plan) if (e.id === 'meteorite' && this.sol >= e.startSol) this.cleared.add(e);
      this.say('good', '구멍을 막았습니다. 이미 새어 나간 공기는 돌아오지 않습니다.');
    } else if (id === 'sealConcrete') {
      this.sealed = true;
      this.say('good', '콘크리트를 밀봉했습니다. 공기 중 CO₂가 더 많이 남습니다. 너무 쌓이면 제거기를 쓰세요.');
    } else if (id === 'releaseO2') {
      this.releasing = P.reserveKg;
      this.say('good', `예비 탱크가 열려 산소 ${P.reserveKg} kg을 공급합니다. ${left === 1 ? '마지막 예비분입니다.' : `${(left ?? 0) - 1}회 남았습니다.`}`);
    } else {
      const e = this.spotted();
      if (e !== undefined) this.cleared.add(e);
      this.blight = false;
      // Sick plants are pulled out.
      this.potato.health *= 0.9;
      this.waste(this.potato, 0.1, P.potatoCarbon);
      this.say('good', '역병을 제거했습니다. 병든 작물을 걷어내 감자가 다시 자랄 수 있습니다.');
    }
  }

  private fire(air: Air, dt: number): void {
    const luck = this.fireLuck(); // drawn every step, so that the draw does not depend on what the player does
    const percent = (100 * air.o2KPa) / air.pressureKPa;
    if (percent < 15 || this.fireKg > 0 || this.status !== 'running') return;
    if (luck >= dt * P.fireBase * Math.exp((percent - 21) / P.fireScale)) return;
    this.fireKg = Math.min(10, this.residue);
    if (this.fireKg <= 0) return;
    this.potato.health *= 0.8;
    this.soy.health *= 0.8;
    this.waste(this.potato, 0.2, P.potatoCarbon);
    this.waste(this.soy, 0.2, P.soyBeanCarbon);
    this.say('bad', `돔에 불이 났습니다. ${percent > LEVELS.o2Percent.safe[1] ? `산소가 ${percent.toFixed(0)}%이므로 불이 붙기 쉽습니다.` : '사람이 숨 쉴 수 있는 산소 농도에서는 언제든 화재가 날 수 있습니다.'} 대원과 작물이 피해를 입었습니다.`);
  }

  private watch(air: Air): void {
    const charge = this.battery / P.batteryKWh;
    const percent = (100 * air.o2KPa) / air.pressureKPa;
    const { o2, o2Percent, co2, temperature, pressure, water, dust } = LEVELS;
    const daysLeft = this.daysLeft();
    const food = foodLevel({ sol: this.sol, food: { stockKcal: this.food, flows: this.foodFlows } });
    this.notice('o2early', air.o2KPa < o2.safe[0], air.o2KPa > o2.safe[0] + 1, 'warn', `산소가 ${o2.safe[0]} kPa 아래입니다. 무엇이 산소를 쓰는지 확인하세요.`);
    this.notice('o2', air.o2KPa < 17.5, air.o2KPa > 18.5, 'warn', '산소가 17.5 kPa 아래입니다. 대원이 더 빨리 지쳐 작업 시간이 늘어납니다.');
    this.notice('o2bad', air.o2KPa < o2.limit[0], air.o2KPa > o2.limit[0] + 1, 'bad', '산소가 인체에 해로운 수준에 가깝습니다.');
    this.notice('fire', percent > o2Percent.safe[1], percent < o2Percent.safe[1] - 1, 'warn', `산소가 ${o2Percent.safe[1]}%를 넘었습니다. 산소가 많을수록 불이 붙기 쉽습니다. 생산량을 줄이세요.`);
    this.notice('co2', air.co2KPa > co2.safe[1], air.co2KPa < 0.6, 'warn', 'CO₂가 높습니다. 대원에게 두통이 생기고 작업이 느려집니다.');
    this.notice('co2bad', air.co2KPa > co2.limit[1], air.co2KPa < co2.safe[1], 'bad', 'CO₂가 대원의 건강을 해치고 있습니다.');
    this.notice('carbon', air.co2KPa < co2.safe[0], air.co2KPa > 0.07, 'warn', this.sealed
      ? '작물에 CO₂가 부족합니다. 제거기가 너무 많이 흡수하고 있을 수 있습니다.'
      : '제거기와 콘크리트가 CO₂를 먼저 흡수해 작물에 부족합니다.');
    this.notice('cold', this.warmth < temperature.safe[0], this.warmth > 17, 'warn', '돔이 차가워지고 있습니다. 16 °C 아래로 떨어지면 작물의 성장이 느려집니다.');
    this.notice('coldbad', this.warmth < temperature.limit[0], this.warmth > temperature.limit[0] + 2, 'bad', '추위가 대원의 건강을 해칩니다. 영하에 가까워지면 작물이 죽습니다.');
    this.notice('power', charge < 0.02, charge > 0.15, 'bad', '배터리가 방전됐습니다. 모든 장비의 전력이 부족합니다.');
    this.notice('dust', this.dust > dust.safe[1], this.dust < 0.1, 'warn', '태양광 패널에 먼지가 쌓여 발전량이 3분의 1 줄었습니다.');
    this.notice('food', daysLeft < food.safe[0], daysLeft > food.safe[0] + 15, 'warn', `저장한 식량은 ${Math.floor(daysLeft)}솔분입니다. 새 작물이 식탁에 오르기까지 약 45솔이 걸립니다.`);
    this.notice('foodbad', daysLeft < food.limit[0], daysLeft > 20, 'bad', '저장 식량이 거의 없습니다. 대원은 매 솔 수확분만 먹을 수 있습니다.');
    this.notice('soil', this.nutrients < 0.35, this.nutrients > 0.5, 'warn', '토양 양분이 고갈되고 있습니다. 작물에 퇴비가 필요합니다.');
    this.notice('water', this.litres < P.startWaterL * water.safe[0], this.litres > P.startWaterL * 0.25, 'warn', '물이 부족합니다. 대부분 전기분해에서 소모됩니다.');
    this.notice('waterbad', this.litres <= 0, this.litres > 50, 'bad', '물이 바닥났습니다. 수 솔 안에 대원과 작물이 죽을 수 있습니다.');
    this.notice('pressure', air.pressureKPa < pressure.safe[0], air.pressureKPa > pressure.safe[0] + 3, 'warn', '공기가 희박해지고 있습니다. 기압이 낮아 숨쉬기 어렵습니다.');
    this.notice('pressurebad', air.pressureKPa < pressure.limit[0], air.pressureKPa > pressure.limit[0] + 3, 'bad', '공기가 몹시 희박해 대원이 한 번 숨 쉴 때 얻는 산소가 크게 줄었습니다.');
    const thin = this.crew.some((b) => b.alive && weightLoss(b) > 0.2);
    this.notice('thin', thin, false, 'bad', '대원 중 한 명의 몸무게가 20% 줄었습니다. 더 줄면 건강이 악화됩니다.');
    const fat = this.crew.some((b) => b.alive && b.fatShare < 0.06);
    this.notice('fat', fat, false, 'warn', '식단에 지방이 너무 적습니다. 대원의 건강을 위해 콩이 필요합니다.');
    this.notice('sun', sunFactor(this.sol + this.season) < 0.85, sunFactor(this.sol + this.season) > 0.9, 'info', '화성이 태양에서 멀어져 햇빛과 태양광 발전량이 가장 낮습니다.');
  }

  private died(b: Body, cause: DeathCause): void {
    this.deaths.push(cause);
    const why: Record<DeathCause, string> = {
      hypoxia: '산소가 부족했습니다.',
      co2: 'CO₂가 과도했습니다.',
      starvation: '식량 또는 영양이 부족했습니다.',
      cold: '돔이 너무 추웠습니다.',
      thirst: '물이 없었습니다.',
      decompression: '기압이 너무 낮았습니다.',
      fire: '화재가 원인이었습니다.',
    };
    this.entries.push({ sol: this.sol, tone: 'bad', text: `${b.name} 사망. ${why[cause]}`, death: { name: b.name, cause } });
  }

  private finish(): void {
    const alive = this.crew.filter((b) => b.alive);
    const over = this.sol >= SOLS_TO_RESCUE - 1e-9;
    if (alive.length > 0 && !over) return;
    const won = alive.length > 0;
    this.status = won ? 'won' : 'lost';
    const counts = new Map<DeathCause, number>();
    for (const cause of this.deaths) counts.set(cause, (counts.get(cause) ?? 0) + 1);
    const cause = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const health = alive.reduce((sum, b) => sum + b.health, 0) / CREW_SIZE;
    // Up to 100 points for time, 150 per survivor, 300 for their health.
    const score = Math.round((100 * Math.min(this.sol, SOLS_TO_RESCUE)) / SOLS_TO_RESCUE + 150 * alive.length + 300 * health);
    const lost = alive.reduce((sum, b) => sum + weightLoss(b), 0) / Math.max(1, alive.length);
    const title = !won ? '돔이 고요해졌다' : alive.length < CREW_SIZE ? '구조됐지만 전원은 아니다' : health <= 0.8 ? '네 명 모두 생존' : lost > 0.15 ? '네 명 모두 생존, 체중 감소' : '네 명 모두 건강하게 생존';
    this.result = { score, survivors: alive.length, title, cause };
    if (won) this.say('good', `구조선이 착륙했습니다. ${CREW_SIZE}명 중 ${alive.length}명이 돔을 나왔습니다.`);
    else this.say('bad', '아무도 남지 않았습니다. 돔은 사람 없이 돌아갑니다.');
  }

  /** Sols the store would last if nothing more were harvested. */
  private daysLeft(): number {
    const eaters = Math.max(1, this.crew.filter((b) => b.alive).length);
    return this.food / Math.max(this.controls.ration * eaters * 0.5, -this.foodFlows.eaten, 1);
  }

  private describe(): Snapshot {
    const air = this.air();
    const events: ActiveEvent[] = this.plan
      .filter((e) => !this.cleared.has(e) && this.sol >= e.warnSol && (e.endSol === null || this.sol < e.endSol))
      .map((e) => ({ id: e.id, phase: this.sol < e.startSol ? 'warning' : 'active', startSol: e.startSol, endSol: e.endSol, severity: e.severity }));
    return {
      sol: this.sol,
      status: this.status,
      controls: { ...this.controls },
      air: {
        pressureKPa: air.pressureKPa,
        o2KPa: air.o2KPa,
        co2KPa: air.co2KPa,
        n2KPa: this.kPa(this.n2, MOLAR.n2),
        o2Percent: (100 * air.o2KPa) / air.pressureKPa,
        co2Percent: (100 * air.co2KPa) / air.pressureKPa,
        temperatureC: this.warmth,
      },
      o2Flows: { ...this.o2Flows },
      co2Flows: { ...this.co2Flows },
      power: { batteryKWh: this.battery, capacityKWh: P.batteryKWh, flows: { ...this.powerFlows }, panelDust: this.dust, supplied: this.supplied },
      water: { litres: this.litres, startLitres: P.startWaterL },
      food: { stockKcal: this.food, daysLeft: this.daysLeft(), flows: { ...this.foodFlows }, proteinG: this.eatenProtein },
      crops: {
        areaM2: P.bedAreaM2,
        potatoGrowth: this.potato.lush * this.potato.health,
        soyGrowth: this.soy.lush * this.soy.health,
        health: clamp(this.potato.share * this.potato.health + this.soy.share * this.soy.health, 0, 1),
        limitedBy: this.limitedBy,
      },
      soil: { organicCarbonKg: this.bulk + this.labile + this.fresh, startOrganicCarbonKg: this.startSoil, nutrients: this.nutrients },
      concrete: { carbonatedFraction: this.concreteCO2 / (P.concreteCapacity * P.concreteAreaM2), sealed: this.sealed, absorbedKg: this.concreteCO2 },
      crew: this.crew.map(({ name, role, alive, health, massKg, startMassKg, ailment, diedSol }) => ({ name, role, alive, health, massKg, startMassKg, ailment, diedSol })),
      events,
      actions: JOB_IDS.map((id): ActionState => {
        const reason = this.obstacle(id);
        return { id, available: reason === null, reason, progress: this.job?.id === id ? this.job.done : null, usesLeft: this.uses.get(id) ?? null };
      }),
      totals: { o2: { ...this.totals.o2 }, co2: { ...this.totals.co2 } },
      result: this.result === null ? null : { ...this.result },
    };
  }
}

/** The simulation, with two extra readings for the tests. */
export const createSimulation = (seed: number): Dome => new Dome(seed);
