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
    this.say('info', 'The dome is sealed. The rescue ship lands in 500 sols.');
    const soil =
      this.vigour > 1.4 ? 'The soil is very active: its microbes use a lot of oxygen.' : this.vigour < 0.8 ? 'The soil is quiet: its microbes use little oxygen.' : 'The soil is moderately active.';
    const light = this.daylight > 1.1 ? 'The site is sunny.' : this.daylight < 0.9 ? 'The site gets little sun.' : 'The site gets average sun.';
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
        if (e.id === 'dustStorm') this.say('info', 'The storm is over. Dust is left on the solar panels, so they give less power.');
        if (e.id === 'coldSnap') this.say('good', 'The cold snap is over. Heating needs less power again.');
        if (e.id === 'lampFailure') this.say('good', 'The lamps are repaired.');
      }
    }
  }

  private forecast(e: PlannedEvent): string {
    const hard = e.severity > 0.6;
    const inSols = `in ${e.startSol - e.warnSol} sols`;
    if (e.id === 'dustStorm') return `A ${hard ? 'severe ' : ''}dust storm arrives ${inSols}. Solar power and daylight will drop. Fill the battery.`;
    if (e.id === 'coldSnap') return `A ${hard ? 'hard ' : ''}cold snap comes ${inSols}. Heating will need more power.`;
    if (e.id === 'blight') return 'Spots on the potato leaves. It is blight. Clear it now, before it spreads.';
    return `Some lamp drivers are failing. They will go out ${inSols}. Store food and oxygen.`;
  }

  private hit(e: PlannedEvent): void {
    if (e.id === 'meteorite') {
      const mm = P.holeMinMm + e.severity * (P.holeMaxMm - P.holeMinMm);
      this.holeM2 += Math.PI * (mm / 2000) ** 2;
      this.say('bad', `A meteorite made a ${mm.toFixed(1)} mm hole in the dome. Air is leaking out. Patch it.`);
    } else if (e.id === 'blight') {
      this.blight = true;
      this.say('bad', 'Blight is killing the potatoes. Clear it to save the rest.');
    } else if (e.id === 'dustStorm') this.say('bad', 'The dust storm is here. Panels give little power and crops get little daylight.');
    else if (e.id === 'coldSnap') this.say('warn', 'The cold snap is here. Heating takes more power.');
    else this.say('warn', 'Many lamps went out. Crops grow slower and make less oxygen until they are repaired.');
  }

  private obstacle(id: ActionId): string | null {
    if (this.status !== 'running') return 'The run is over';
    if (this.job?.id === id) return 'The crew is on it';
    if (this.uses.get(id) === 0) return id === 'releaseO2' ? 'The reserve is empty' : 'Already done';
    if (id === 'dustPanels') {
      if (this.strength('dustStorm', 1, 1, 1, 1) > 0) return 'Wait for the storm to end';
      if (this.dust < 0.05) return 'The panels are clean';
    }
    if (id === 'patchLeak' && this.holeM2 === 0) return 'There is no hole';
    if (id === 'clearBlight' && !this.spotted()) return 'There is no blight';
    if (id === 'releaseO2' && this.releasing > 0) return 'A bank is still emptying';
    return this.job === null ? null : 'The crew is busy';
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
      this.say('warn', 'The storm stopped the work on the panels.');
      return;
    }
    if (this.job.done < 1) return;
    this.job = null;
    const left = this.uses.get(id);
    if (left !== undefined) this.uses.set(id, left - 1);
    if (id === 'dustPanels') {
      this.dust = 0.02;
      this.say('good', 'The solar panels are clean. They give full power again.');
    } else if (id === 'patchLeak') {
      this.holeM2 = 0;
      for (const e of this.plan) if (e.id === 'meteorite' && this.sol >= e.startSol) this.cleared.add(e);
      this.say('good', 'The hole is patched. The air that leaked out is gone.');
    } else if (id === 'sealConcrete') {
      this.sealed = true;
      this.say('good', 'The concrete is sealed. It hardly takes CO2 any more, so more stays in the air. Use the scrubber if it builds up.');
    } else if (id === 'releaseO2') {
      this.releasing = P.reserveKg;
      this.say('good', `A reserve bank is open. It adds ${P.reserveKg} kg of oxygen. ${left === 1 ? 'It was the last one.' : `${(left ?? 0) - 1} left.`}`);
    } else {
      const e = this.spotted();
      if (e !== undefined) this.cleared.add(e);
      this.blight = false;
      // Sick plants are pulled out.
      this.potato.health *= 0.9;
      this.waste(this.potato, 0.1, P.potatoCarbon);
      this.say('good', 'The blight is cleared. The sick plants are gone and the potatoes can grow back.');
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
    this.say('bad', `Fire in the dome. ${percent > LEVELS.o2Percent.safe[1] ? `At ${percent.toFixed(0)}% oxygen, things burn easily.` : 'It can happen at any oxygen level that people can breathe.'} It hurt the crew and the crops.`);
  }

  private watch(air: Air): void {
    const charge = this.battery / P.batteryKWh;
    const percent = (100 * air.o2KPa) / air.pressureKPa;
    const { o2, o2Percent, co2, temperature, pressure, water, dust } = LEVELS;
    const daysLeft = this.daysLeft();
    const food = foodLevel({ sol: this.sol, food: { stockKcal: this.food, flows: this.foodFlows } });
    this.notice('o2early', air.o2KPa < o2.safe[0], air.o2KPa > o2.safe[0] + 1, 'warn', `Oxygen is below ${o2.safe[0]} kPa. See what takes it from the air.`);
    this.notice('o2', air.o2KPa < 17.5, air.o2KPa > 18.5, 'warn', 'Oxygen is below 17.5 kPa. The crew tires faster and jobs take longer.');
    this.notice('o2bad', air.o2KPa < o2.limit[0], air.o2KPa > o2.limit[0] + 1, 'bad', 'Oxygen is close to the level that harms people.');
    this.notice('fire', percent > o2Percent.safe[1], percent < o2Percent.safe[1] - 1, 'warn', `Oxygen is above ${o2Percent.safe[1]}% of the air. The more there is, the easier things burn. Make less of it.`);
    this.notice('co2', air.co2KPa > co2.safe[1], air.co2KPa < 0.6, 'warn', 'CO2 is high. The crew has headaches and works more slowly.');
    this.notice('co2bad', air.co2KPa > co2.limit[1], air.co2KPa < co2.safe[1], 'bad', 'CO2 is harming the crew.');
    this.notice('carbon', air.co2KPa < co2.safe[0], air.co2KPa > 0.07, 'warn', this.sealed
      ? 'The crops are short of CO2. The scrubber may be taking too much.'
      : 'The crops are short of CO2. The scrubber and the bare concrete take it first.');
    this.notice('cold', this.warmth < temperature.safe[0], this.warmth > 17, 'warn', 'The dome is getting cold. Crops slow down below 16 °C.');
    this.notice('coldbad', this.warmth < temperature.limit[0], this.warmth > temperature.limit[0] + 2, 'bad', 'The cold now harms the crew. Crops die close to freezing.');
    this.notice('power', charge < 0.02, charge > 0.15, 'bad', 'The battery is flat. Every machine gets less power than it needs.');
    this.notice('dust', this.dust > dust.safe[1], this.dust < 0.1, 'warn', 'Dust covers the solar panels. They give a third less power.');
    this.notice('food', daysLeft < food.safe[0], daysLeft > food.safe[0] + 15, 'warn', `Food for ${Math.floor(daysLeft)} sols is left in the store. New growth takes about 45 sols to reach the plate.`);
    this.notice('foodbad', daysLeft < food.limit[0], daysLeft > 20, 'bad', 'The food store is almost empty. The crew can eat only what is harvested each sol.');
    this.notice('soil', this.nutrients < 0.35, this.nutrients > 0.5, 'warn', 'The soil is running out of nutrients. Crops need compost.');
    this.notice('water', this.litres < P.startWaterL * water.safe[0], this.litres > P.startWaterL * 0.25, 'warn', 'Water is low. Electrolysis uses most of it.');
    this.notice('waterbad', this.litres <= 0, this.litres > 50, 'bad', 'The water is gone. Without it people and crops die within sols.');
    this.notice('pressure', air.pressureKPa < pressure.safe[0], air.pressureKPa > pressure.safe[0] + 3, 'warn', 'The air is getting thin. Low pressure makes breathing harder.');
    this.notice('pressurebad', air.pressureKPa < pressure.limit[0], air.pressureKPa > pressure.limit[0] + 3, 'bad', 'The air is very thin. Each breath brings the crew much less oxygen.');
    const thin = this.crew.some((b) => b.alive && weightLoss(b) > 0.2);
    this.notice('thin', thin, false, 'bad', 'Someone has lost a fifth of their weight. Below this, health goes too.');
    const fat = this.crew.some((b) => b.alive && b.fatShare < 0.06);
    this.notice('fat', fat, false, 'warn', 'The diet has too little fat. The crew needs soybeans to stay healthy.');
    this.notice('sun', sunFactor(this.sol + this.season) < 0.85, sunFactor(this.sol + this.season) > 0.9, 'info', 'Mars is far from the Sun now. Daylight and solar power are at their weakest.');
  }

  private died(b: Body, cause: DeathCause): void {
    this.deaths.push(cause);
    const why: Record<DeathCause, string> = {
      hypoxia: 'There was too little oxygen.',
      co2: 'There was too much CO2.',
      starvation: 'There was too little food, or the wrong food.',
      cold: 'The dome was too cold.',
      thirst: 'There was no water.',
      decompression: 'The air pressure was too low.',
      fire: 'It was the fire.',
    };
    this.entries.push({ sol: this.sol, tone: 'bad', text: `${b.name} has died. ${why[cause]}`, death: { name: b.name, cause } });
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
    const title = !won ? 'The dome went silent' : alive.length < CREW_SIZE ? 'Rescued, but not all' : health <= 0.8 ? 'All four are alive' : lost > 0.15 ? 'All four lived, but thin' : 'All four in good health';
    this.result = { score, survivors: alive.length, title, cause };
    if (won) this.say('good', `The rescue ship has landed. ${alive.length} of ${CREW_SIZE} walked out.`);
    else this.say('bad', 'Nobody is left. The dome goes on without people.');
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
