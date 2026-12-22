// What must hold in every dome, whatever the player does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idle, play, randomControls } from '../scripts/bots';
import { createSimulation, DEFAULT_CONTROLS, STEP } from '../src/sim/index';
import { createRandom } from '../src/sim/rng';
import type { ActionId, Snapshot } from '../src/sim/types';

type Sim = ReturnType<typeof createSimulation>;
const JOBS: ActionId[] = ['dustPanels', 'patchLeak', 'sealConcrete', 'releaseO2', 'clearBlight'];
const sum = (flows: Record<string, number>): number => Object.values(flows).reduce((a, b) => a + b, 0);
const near = (got: number, want: number, share: number, what: string): void =>
  assert.ok(Math.abs(got - want) <= Math.abs(want) * share, `${what}: got ${got}, expected ${want}`);

/** Turns random dials and tries random jobs every few sols, until the run ends. Runs `check` after each move. */
const mash = (seed: number, check: (sim: Sim) => void): Sim => {
  const sim = createSimulation(seed);
  const random = createRandom(seed + 999);
  while (sim.snapshot.status === 'running') {
    if (random() < 0.3) sim.setControls(randomControls(random));
    // All the way to the ends as well, where things break first.
    if (random() < 0.1) sim.setControls({ scrubber: random() < 0.5 ? 0 : 1, electrolysis: random() < 0.5 ? 0 : 1, lamps: random() < 0.5 ? 0 : 1 });
    if (random() < 0.4) sim.act(JOBS[Math.floor(random() * JOBS.length)] as ActionId);
    sim.advance(random() * 6);
    check(sim);
  }
  return sim;
};

/** Every number in the snapshot, with its path. */
const numbers = (value: unknown, path = ''): [string, number][] => {
  if (typeof value === 'number') return [[path, value]];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => numbers(inner, `${path}.${key}`));
};
const MAY_BE_NEGATIVE = /flows|totals|temperatureC/i;

test('air: every kilogram is the start plus the integrated flows', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const start = createSimulation(seed).airMass();
    const sim = mash(seed, () => {});
    const end = sim.airMass();
    const { totals } = sim.snapshot;
    near(end.o2, start.o2 + sum(totals.o2), 1e-9, `O2 of seed ${seed}`);
    near(end.co2, start.co2 + sum(totals.co2), 1e-6, `CO2 of seed ${seed}`);
    near(end.n2 + end.lostN2, start.n2, 1e-9, `N2 of seed ${seed}`);
  }
});

test('air: the flows shown on screen are the ones that move the air', () => {
  const sim = createSimulation(3);
  for (let i = 0; i < 500; i++) {
    const before = sim.airMass();
    sim.advance(STEP);
    const after = sim.airMass();
    near(after.o2, before.o2 + sum(sim.snapshot.o2Flows) * STEP, 1e-9, `O2 at step ${i}`);
    near(after.co2, before.co2 + sum(sim.snapshot.co2Flows) * STEP, 1e-6, `CO2 at step ${i}`);
  }
});

test('air: pressures follow the ideal gas law', () => {
  mash(5, (sim) => {
    const { air } = sim.snapshot;
    const { o2, co2, n2 } = sim.airMass();
    const volume = (2 / 3) * Math.PI * 10.2 ** 3;
    const kPa = (kg: number, molar: number): number => ((kg / molar) * 8.314462 * (273.15 + air.temperatureC)) / volume / 1000;
    near(air.o2KPa, kPa(o2, 0.031998), 1e-9, 'O2');
    near(air.co2KPa, kPa(co2, 0.04401), 1e-9, 'CO2');
    near(air.n2KPa, kPa(n2, 0.028014), 1e-9, 'N2');
    near(air.pressureKPa, air.o2KPa + air.co2KPa + air.n2KPa, 1e-9, 'total');
  });
});

test('carbon: none appears or disappears, in air, soil, plants, food, bodies and concrete', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const start = createSimulation(seed).carbonLedger();
    mash(seed, (sim) => near(sim.carbonLedger(), start, 1e-6, `carbon of seed ${seed} on sol ${sim.snapshot.sol}`));
  }
});

test('time: the size of the pieces does not matter', () => {
  const run = (pieces: () => number): Snapshot => {
    const sim = createSimulation(11);
    for (let stop = 50; stop <= 200; stop += 50) {
      let left = 50;
      while (left > 0) {
        const piece = Math.min(left, pieces());
        sim.advance(piece);
        left -= piece;
      }
      sim.setControls({ lamps: stop / 250, electrolysis: 1 - stop / 400 });
      sim.act('dustPanels');
    }
    return sim.snapshot;
  };
  const whole = run(() => 50);
  assert.ok(whole.sol > 150, `the run is too short to prove anything: ${whole.sol} sols`);
  const random = createRandom(4);
  assert.deepEqual(run(() => 500 / 120 / 60), whole, '60 frames per second');
  assert.deepEqual(run(() => 500 / 120 / 144), whole, '144 frames per second');
  assert.deepEqual(run(() => random() * 3), whole, 'uneven frames');
});

test('seeds: the same number gives the same run, another number another run', () => {
  const run = (seed: number): unknown => {
    const sim = mash(seed, () => {});
    return { snapshot: sim.snapshot, log: sim.log };
  };
  assert.deepEqual(run(8), run(8));
  assert.notDeepEqual(run(8), run(9));
});

test('numbers: never negative and never NaN, whatever the player does', () => {
  for (let seed = 1; seed <= 150; seed++) {
    mash(seed, (sim) => {
      for (const [path, n] of numbers(sim.snapshot)) {
        assert.ok(Number.isFinite(n), `seed ${seed}, sol ${sim.snapshot.sol}: ${path} is ${n}`);
        if (!MAY_BE_NEGATIVE.test(path)) assert.ok(n >= 0, `seed ${seed}, sol ${sim.snapshot.sol}: ${path} is ${n}`);
      }
      assert.ok(sim.snapshot.power.supplied <= 1 && sim.snapshot.crops.health <= 1);
    });
  }
});

test('power: machines never use more than the panels and the battery hold', () => {
  const sim = createSimulation(2);
  sim.setControls({ lamps: 1, electrolysis: 1, scrubber: 1 });
  let short = false;
  while (sim.snapshot.status === 'running') {
    const before = sim.snapshot.power.batteryKWh;
    sim.advance(STEP);
    const { flows, supplied, batteryKWh } = sim.snapshot.power;
    if (supplied < 1) short = true;
    if (before > 0 || supplied < 1) assert.ok(batteryKWh <= before + sum(flows) * STEP + 1e-6 && batteryKWh >= before + sum(flows) * STEP - 1e-6 || batteryKWh === 2600, `sol ${sim.snapshot.sol}`);
  }
  assert.ok(short, 'full power for everything should run the battery flat');
});

test('dials: clamps what is out of range, throws on what is wrong', () => {
  const sim = createSimulation(1);
  sim.setControls({ lamps: 7, ration: 10 });
  assert.deepEqual(sim.snapshot.controls, { ...DEFAULT_CONTROLS, lamps: 1, ration: 1000 });
  assert.throws(() => sim.setControls({ lamps: 0.2, scrubber: NaN }), /scrubber/);
  assert.equal(sim.snapshot.controls.lamps, 1, 'a bad call must change nothing');
  assert.throws(() => sim.setControls({ heater: 1 } as never), /heater/);
  assert.throws(() => sim.advance(NaN), /NaN/);
  assert.throws(() => sim.advance(-1), /-1/);
  assert.throws(() => sim.act('dance' as never), /dance/);
  assert.throws(() => createSimulation(NaN), /NaN/);
});

test('jobs: one at a time, and only when there is something to do', () => {
  const sim = createSimulation(1);
  assert.equal(sim.act('patchLeak'), false);
  assert.equal(sim.act('clearBlight'), false);
  assert.equal(sim.act('sealConcrete'), true);
  assert.equal(sim.act('releaseO2'), false);
  for (const a of sim.snapshot.actions) assert.equal(a.available, a.reason === null, a.id);
  sim.advance(40);
  assert.equal(sim.snapshot.concrete.sealed, true);
  assert.equal(sim.act('sealConcrete'), false, 'sealing works once');
  assert.equal(sim.act('releaseO2'), true);
  sim.advance(20);
  near(sim.snapshot.totals.o2.reserve, 20, 1e-6, 'one bank');
  assert.equal(sim.snapshot.actions.find((a) => a.id === 'releaseO2')?.usesLeft, 2);
});

test('play: a player who does nothing always loses, and a run that is over stays over', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { snapshot, sim } = play(seed, idle);
    assert.equal(snapshot.status, 'lost', `seed ${seed}`);
    assert.equal(snapshot.result?.survivors, 0);
    sim.advance(50);
    assert.equal(sim.snapshot.sol, snapshot.sol);
    assert.equal(sim.act('sealConcrete'), false);
  }
});

test('log: oldest first, in plain characters', () => {
  const { log } = mash(12, () => {});
  assert.ok(log.length > 5);
  log.forEach((entry, i) => {
    assert.ok(i === 0 || entry.sol >= (log[i - 1]?.sol ?? 0));
    assert.doesNotMatch(entry.text, /\u2014|NaN|undefined/);
  });
});
