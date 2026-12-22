// Players made of rules. They see only what a person sees: the snapshot, and the same warning levels as the gauges.
import { createSimulation, DEFAULT_CONTROLS } from '../src/sim/index';
import { foodLevel, LEVELS } from '../src/sim/levels';
import { createRandom } from '../src/sim/rng';
import { RUN_SECONDS, SOLS_TO_RESCUE, type ActionId, type Controls, type Simulation, type Snapshot } from '../src/sim/types';

export const SOLS_PER_SECOND = SOLS_TO_RESCUE / RUN_SECONDS;

export type Run = { snapshot: Snapshot; sim: Simulation };
export type Bot = (sim: Simulation) => void; // called once per half second of play
export const TICK = SOLS_PER_SECOND / 2;

export const play = (seed: number, bot: Bot): Run => {
  const sim = createSimulation(seed);
  while (sim.snapshot.status === 'running') {
    bot(sim);
    sim.advance(TICK);
  }
  return { sim, snapshot: sim.snapshot };
};

const charge = (s: Snapshot): number => s.power.batteryKWh / s.power.capacityKWh;
const can = (s: Snapshot, id: ActionId): boolean => s.actions.some((a) => a.id === id && a.available);
const active = (s: Snapshot, id: Snapshot['events'][number]['id']): boolean => s.events.some((e) => e.id === id && e.phase === 'active');
const coming = (s: Snapshot, id: Snapshot['events'][number]['id']): boolean => s.events.some((e) => e.id === id);

/** Every job done at the right moment, at once. */
const jobs = (sim: Simulation, seal = true): void => {
  const s = sim.snapshot;
  if (can(s, 'patchLeak')) sim.act('patchLeak');
  else if (can(s, 'clearBlight')) sim.act('clearBlight');
  else if (s.air.o2KPa < 17 && can(s, 'releaseO2')) sim.act('releaseO2');
  else if (s.power.panelDust > 0.15 && can(s, 'dustPanels')) sim.act('dustPanels');
  else if (seal && s.sol > 5 && can(s, 'sealConcrete')) sim.act('sealConcrete');
};

export const idle: Bot = () => {};

/** Dials never move. The jobs are still done perfectly: the hardest fair test of "no single setting wins". */
export const constant = (controls: Controls, withJobs = true, seal = true): Bot => {
  let set = false;
  return (sim) => {
    if (!set) sim.setControls(controls);
    set = true;
    if (withJobs) jobs(sim, seal);
  };
};

/**
 * A careful first-timer. Looks at the alarms, picks the worst one, and does one thing about it 3 to 5 seconds later.
 * Moves one dial at a time, by 25 to 40 points, which is usually too far, and then looks again. Jobs are one click on a
 * highlighted button, so one can be on their mind next to a dial, with the same delay. Never plans ahead, except that a
 * storm forecast makes them turn the lamps down.
 */
type Kind = 'job' | 'dial';
export const firstTimer = (seed: number): Bot => {
  const random = createRandom(seed ^ 0xbeef);
  const plans: Record<Kind, { at: number; run: (sim: Simulation) => void } | null> = { job: null, dial: null };
  let before: Snapshot | null = null;
  const tried = new Map<string, number>(); // how often each alarm was answered
  let stormSeen = -1;
  const seen = new Map<string, number>(); // when each alarm was last dealt with
  const step = (): number => 0.25 + 0.15 * random();
  const move = (key: keyof Controls, by: number) => (sim: Simulation) => sim.setControls({ [key]: sim.snapshot.controls[key] + by });
  const act = (id: ActionId) => (sim: Simulation) => void sim.act(id);
  // Several answers to one alarm: takes them in turn, the most direct one first.
  const pick = (alarm: string, options: ((sim: Simulation) => void)[]): ((sim: Simulation) => void) | null =>
    options[(tried.get(alarm) ?? 0) % Math.max(1, options.length)] ?? null;

  // Every alarm on screen, with how red it is: 2 critical, 1 warning, 0 a hint. The reddest one gets the attention.
  type Answer = { kind: Kind; alarm: string; red: number; run: (sim: Simulation) => void };
  const decide = (s: Snapshot, old: Snapshot): Answer[] => {
    const c = s.controls;
    const answers: Answer[] = [];
    const add = (alarm: string, red: number, run: ((sim: Simulation) => void) | null): void => void (run !== null && answers.push({ kind: 'dial', alarm, red, run }));
    const job = (red: number, id: ActionId): void => void (can(s, id) && answers.push({ kind: 'job', alarm: id, red, run: act(id) }));
    const { o2KPa, co2KPa, o2Percent } = s.air;
    const charged = charge(s);
    const falling = o2KPa < old.air.o2KPa;

    job(2, 'patchLeak');
    job(active(s, 'blight') ? 2 : 1, 'clearBlight');
    if (o2KPa < LEVELS.o2.limit[0]) job(2, 'releaseO2');
    if (o2KPa < LEVELS.o2.safe[0] && falling) {
      const options = [];
      if (c.electrolysis < 1) options.push(move('electrolysis', step()));
      if (c.compost > 0.05) options.push(move('compost', -step()));
      if (c.lamps < 1 && charged > 0.5) options.push(move('lamps', step()));
      if (options.length > 0) add('oxygen low', o2KPa < LEVELS.o2.limit[0] ? 2 : 1, pick('oxygen low', options));
    }
    if (co2KPa > LEVELS.co2.safe[1] && co2KPa >= old.air.co2KPa && c.scrubber < 1) add('co2 high', co2KPa > LEVELS.co2.limit[1] ? 2 : 1, move('scrubber', step()));
    if (charged < LEVELS.battery.safe[0] && charged <= charge(old)) {
      const red = charged < LEVELS.battery.limit[0] ? 2 : 1;
      if (c.lamps > 0.05) add('battery', red, move('lamps', -step()));
      else if (c.electrolysis > 0.05 && o2KPa > LEVELS.o2.safe[0]) add('battery', red, move('electrolysis', -step()));
    }
    if (o2Percent > LEVELS.o2Percent.safe[1] && !falling && c.electrolysis > 0) add('oxygen high', o2Percent > LEVELS.o2Percent.limit[1] ? 2 : 1, move('electrolysis', -step()));
    const water = s.water.litres / s.water.startLitres;
    if (water < LEVELS.water.safe[0] && o2KPa > LEVELS.o2.safe[0] && c.electrolysis > 0.05) add('water', water < LEVELS.water.limit[0] ? 2 : 1, move('electrolysis', -step()));
    const storm = s.events.find((e) => e.id === 'dustStorm');
    if (storm !== undefined && storm.startSol !== stormSeen && c.lamps > 0.2) {
      add('storm', 1, (sim) => {
        stormSeen = storm.startSol;
        move('lamps', -step())(sim);
      });
    }
    if (s.power.panelDust > LEVELS.dust.safe[1]) job(1, 'dustPanels');
    if (s.food.daysLeft < foodLevel(s).safe[0] && s.food.daysLeft <= old.food.daysLeft) {
      const options = [];
      if (c.ration > 1700) options.push(move('ration', -300 - 200 * random()));
      if (c.lamps < 1 && charged > 0.5) options.push(move('lamps', step()));
      if (options.length > 0) add('food', s.food.daysLeft < foodLevel(s).limit[0] ? 2 : 1, pick('food', options));
    }
    if (s.food.daysLeft > 60 && s.crew.some((p) => p.alive && p.ailment === 'starvation')) {
      if (s.crew.some((p) => p.massKg < 0.85 * p.startMassKg) && c.ration < 3000) add('hungry', 1, move('ration', 400));
      else if (c.potatoShare > 0.3) add('diet', 1, move('potatoShare', -step()));
    }
    if (s.crops.limitedBy === 'co2') {
      if (can(s, 'sealConcrete')) job(1, 'sealConcrete');
      else if (c.scrubber > 0) add('co2 low', co2KPa < LEVELS.co2.safe[0] ? 1 : 0, move('scrubber', -step()));
    }
    if (s.crops.limitedBy === 'nutrients' && c.compost < 1) add('nutrients', s.soil.nutrients < 0.35 ? 1 : 0, move('compost', step()));
    if (s.crops.limitedBy === 'light' && charged > 0.9 && c.lamps < 1 && storm === undefined) add('light', 0, move('lamps', step()));
    // Among equals, the one left alone the longest.
    return answers.sort((a, b) => b.red - a.red || (seen.get(a.alarm) ?? -1) - (seen.get(b.alarm) ?? -1));
  };

  return (sim) => {
    const s = sim.snapshot;
    const old = before;
    const answers = old === null ? [] : decide(s, old);
    for (const kind of ['job', 'dial'] as const) {
      const plan = plans[kind];
      if (plan === null) {
        const answer = answers.find((a) => a.kind === kind);
        if (answer === undefined) continue;
        seen.set(answer.alarm, s.sol);
        tried.set(answer.alarm, (tried.get(answer.alarm) ?? 0) + 1);
        plans[kind] = { at: s.sol + (3 + 2 * random()) * SOLS_PER_SECOND, run: answer.run };
      } else if (s.sol >= plan.at) {
        plan.run(sim);
        plans[kind] = null;
      }
    }
    before = s;
  };
};

/** Someone who has played a lot: reads the flows, prepares for the forecast, moves up to two dials per second. */
export const expert = (): Bot => {
  let tick = 0;
  return (sim) => {
    const s = sim.snapshot;
    jobs(sim);
    if (tick++ % 2 === 1) return;
    const c = s.controls;
    const want: Partial<Controls> = {};

    // Oxygen: replace what is missing, aim for 21 kPa.
    const kgPerKPa = 29;
    const net = s.o2Flows.crops + s.o2Flows.crew + s.o2Flows.soil + s.o2Flows.fire + s.o2Flows.leak + s.o2Flows.reserve;
    want.electrolysis = clamp01((-net + ((21 - s.air.o2KPa) * kgPerKPa) / 25) / 10);

    // Power: spend what comes in, keep the battery for storms.
    const f = s.power.flows;
    const lampFull = c.lamps > 0.05 && f.lamps < 0 ? -f.lamps / c.lamps / Math.max(0.05, s.power.supplied) : 270;
    const dark = coming(s, 'dustStorm') || coming(s, 'coldSnap');
    const hold = dark && !active(s, 'dustStorm') && !active(s, 'coldSnap') ? 0.95 : active(s, 'dustStorm') ? 0.3 : 0.65;
    const spare = f.solar + f.heating + f.scrubber + f.base + f.electrolysis + ((charge(s) - hold) * s.power.capacityKWh) / 25;
    want.lamps = clamp01(spare / lampFull);

    // Carbon: enough for the crops, comfortable for the crew.
    const surplus = s.co2Flows.crew + s.co2Flows.soil + s.co2Flows.crops + s.co2Flows.fire + s.co2Flows.concrete + ((s.air.co2KPa - 0.22) * 40) / 12;
    want.scrubber = clamp01((surplus * (s.air.co2KPa + 0.04)) / s.air.co2KPa / 14);

    // Soil: live on its own richness first, then feed it.
    want.compost = clamp01((0.5 - s.soil.nutrients) * 5);

    // Food: spread the store over the sols that are left.
    const grown = s.food.flows.potatoes + s.food.flows.soybeans;
    const left = SOLS_TO_RESCUE - s.sol;
    const alive = Math.max(1, s.crew.filter((p) => p.alive).length);
    const reserve = Math.min(200_000, left * 2000);
    want.ration = Math.min(2900, Math.max(1700, (grown * 0.95 + (s.food.stockKcal - reserve) / Math.max(20, left)) / alive));
    want.potatoShare = 0.75;

    const size = (key: keyof Controls): number => Math.abs((want[key] ?? c[key]) - c[key]) / (key === 'ration' ? 2200 : 1);
    const moves = (Object.keys(want) as (keyof Controls)[]).filter((key) => size(key) > 0.03).sort((a, b) => size(b) - size(a)).slice(0, 2);
    for (const key of moves) sim.setControls({ [key]: want[key] });
  };
};

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export const randomControls = (random: () => number): Controls => ({
  lamps: random(), potatoShare: random(), scrubber: random(), electrolysis: random(), ration: 1600 + 1400 * random(), compost: random(),
});

export { DEFAULT_CONTROLS };
