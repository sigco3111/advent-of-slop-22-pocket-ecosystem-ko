// The model against the numbers in its sources, and the rules for the events and the parameter list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { burn, createCrew, damages, inspired, live, weightLoss, type Air } from '../src/sim/crew';
import { co2Factor, lightFactor, potatoHarvestIndex, potatoWarmth, sunFactor } from '../src/sim/curves';
import { planEvents } from '../src/sim/events';
import { createSimulation, STEP } from '../src/sim/index';
import { LEVELS, o2AtPercent } from '../src/sim/levels';
import { P, PARAMETERS } from '../src/sim/params';

const between = (x: number, low: number, high: number, what: string): void => assert.ok(x >= low && x <= high, `${what}: ${x} is outside ${low} to ${high}`);

test('parameters: each has a source or says that it is tuned, and why', () => {
  assert.ok(PARAMETERS.length > 50);
  assert.equal(new Set(PARAMETERS.map((p) => p.name)).size, PARAMETERS.length, 'names must differ');
  for (const p of PARAMETERS) {
    assert.ok(Number.isFinite(p.value), p.name);
    assert.ok(p.unit.length > 0, `${p.name} has no unit`);
    if (p.tuned) assert.ok(p.source === null && p.url === null && p.note.length > 0, `${p.name} is tuned and must say why`);
    else assert.ok(p.source !== null && p.source.length > 0, `${p.name} has no source`);
    if (p.url !== null) assert.match(p.url, /^https:\/\//, p.name);
    assert.doesNotMatch(JSON.stringify(p), /\u2014/, p.name);
  }
});

test('crops: 28 m2 of potatoes in NASA test conditions cover the oxygen of one person', () => {
  const made = 28 * P.potatoGrowth * P.potatoO2;
  between(made / 0.895, 0.85, 1.25, 'oxygen made over oxygen used');
});

test('crops: growth at 330 ppm is 71 to 81% of growth at 1000 ppm', () => {
  between(co2Factor(0.033) / co2Factor(0.1), 0.71, 0.81, 'ratio');
});

test('crops: warm potatoes still make oxygen but no food', () => {
  assert.ok(potatoWarmth(P.potatoHeatStop) > 0.5);
  assert.equal(potatoHarvestIndex(P.potatoHeatStop), 0);
});

test('crops: they give no oxygen in the dark', () => {
  assert.ok(lightFactor(0) < 0);
  assert.equal(co2Factor(0), 0);
});

test('orbit: sunlight averages to 1 over a year, strongest at the closest point', () => {
  let mean = 0;
  for (let i = 0; i < 1000; i++) mean += sunFactor((i * P.yearSols) / 1000) / 1000;
  between(mean, 0.99, 1.02, 'mean');
  between(sunFactor(0) / sunFactor(P.yearSols / 2), 1.4, 1.5, 'closest over farthest');
});

test('crew: 2,000 kcal costs 10 to 20% of the weight in six months, and nobody dies of it', () => {
  const air: Air = { o2KPa: 21, co2KPa: 0.1, pressureKPa: 100, temperatureC: 21, fireDamage: 0, waterOut: false };
  const crew = createCrew();
  for (let sol = 0; sol < 180; sol += STEP) {
    for (const b of crew) assert.equal(live(b, air, 2000, burn(b, 21), 60, 0.2, sol, STEP), null, b.name);
  }
  between(crew.reduce((s, b) => s + weightLoss(b), 0) / crew.length, 0.1, 0.2, 'mean loss');
});

test('storm: with the lamps off, crops nearly stop making oxygen', () => {
  let checked = 0;
  for (let seed = 1; checked < 10; seed++) {
    assert.ok(seed < 500, 'too few early storms to test');
    const storm = planEvents(seed)[0];
    if (storm?.id !== 'dustStorm' || storm.severity < 0.5) continue;
    const sim = createSimulation(seed);
    // Lit until the storm, then dark. Compare the same dome just before and in the middle.
    sim.advance(storm.startSol);
    if (sim.snapshot.status !== 'running') continue;
    const before = sim.snapshot.o2Flows.crops;
    sim.setControls({ lamps: 0 });
    sim.advance(15);
    if (sim.snapshot.status !== 'running') continue;
    assert.ok(sim.snapshot.o2Flows.crops < before * 0.35, `seed ${seed}: ${before} before, ${sim.snapshot.o2Flows.crops} in the storm`);
    checked++;
  }
});

test('events: spaced, forecast, fair and the same for the same seed', () => {
  const heavy = ['dustStorm', 'coldSnap', 'lampFailure'];
  for (let seed = 1; seed <= 1000; seed++) {
    const plan = planEvents(seed);
    assert.deepEqual(plan, planEvents(seed));
    assert.equal(new Set(plan.map((e) => e.id)).size, 5, 'all five kinds come');
    plan.forEach((e, i) => {
      assert.ok(e.startSol >= 48 && e.startSol < 500 && e.severity >= 0 && e.severity <= 1, `seed ${seed}`);
      assert.equal(e.warnSol < e.startSol, e.id !== 'meteorite', `seed ${seed}: ${e.id}`);
      const before = plan[i - 1];
      if (before === undefined) return;
      assert.ok(e.startSol - before.startSol >= 45, `seed ${seed}: ${before.id} and ${e.id} are too close`);
      const both = (before.id === 'dustStorm' && heavy.includes(e.id)) || (e.id === 'dustStorm' && heavy.includes(before.id));
      assert.ok(!both, `seed ${seed}: ${before.id} and ${e.id} follow each other`);
    });
  }
});

test('levels: what the gauges call safe does no harm, and harm starts at the limits', () => {
  const [body] = createCrew();
  assert.ok(body !== undefined);
  const { o2, co2, temperature, pressure } = LEVELS;
  const good: Air = { o2KPa: 21, co2KPa: 0.1, pressureKPa: 100, temperatureC: 20, fireDamage: 0, waterOut: false };
  // Oxygen levels must hold in the thinnest air that is not itself critical.
  for (const pressureKPa of [pressure.limit[0], 101]) {
    const air = { ...good, pressureKPa };
    assert.ok(inspired({ ...air, o2KPa: o2.safe[0] }) >= P.o2ComfortKPa, `work slows inside the safe zone at ${pressureKPa} kPa`);
    assert.equal(damages(body, { ...air, o2KPa: o2.limit[0] }).hypoxia, 0, `harm above the limit at ${pressureKPa} kPa`);
    assert.ok(damages(body, { ...air, o2KPa: o2.limit[0] - 1.5 }).hypoxia > 0, `no harm well below the limit at ${pressureKPa} kPa`);
  }
  assert.equal(damages(body, { ...good, co2KPa: co2.limit[1] }).co2, 0);
  assert.ok(damages(body, { ...good, co2KPa: co2.limit[1] + 0.1 }).co2 > 0);
  assert.equal(damages(body, { ...good, temperatureC: temperature.limit[0] }).cold, 0);
  assert.ok(damages(body, { ...good, temperatureC: temperature.limit[0] - 1 }).cold > 0);
  // The simulation calls crops short of CO2 when it holds them below 85% of full growth.
  between(co2Factor(co2.safe[0]), 0.85, 0.9, 'growth at the lowest safe CO2');
  between(o2AtPercent(24.5, { o2KPa: 21, pressureKPa: 101 }), 25.9, 26, 'oxygen at 24.5%');
});
