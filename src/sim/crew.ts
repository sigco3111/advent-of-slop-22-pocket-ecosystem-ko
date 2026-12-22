// The bodies of the crew: energy, weight and health.
import { clamp, lines } from './curves';
import { P } from './params';
import type { CrewMember, DeathCause } from './types';

type Person = { name: string; role: string; sex: 'f' | 'm'; age: number; heightM: number; massKg: number; /** Share of any harm this person feels. An estimate, so that not everybody falters at once. */ frailty: number };
const PEOPLE: readonly Person[] = [
  { name: 'Amara', role: 'Commander', sex: 'f', age: 44, heightM: 1.7, massKg: 68, frailty: 1 },
  { name: 'Mateo', role: 'Engineer', sex: 'm', age: 38, heightM: 1.78, massKg: 82, frailty: 1.1 },
  { name: 'Ingrid', role: 'Botanist', sex: 'f', age: 35, heightM: 1.66, massKg: 63, frailty: 0.85 },
  { name: 'Kenji', role: 'Medic', sex: 'm', age: 41, heightM: 1.73, massKg: 76, frailty: 1.2 },
];

const CAUSES: readonly DeathCause[] = ['hypoxia', 'co2', 'starvation', 'cold', 'thirst', 'decompression', 'fire'];

export type Body = CrewMember & Pick<Person, 'sex' | 'age' | 'heightM' | 'frailty'> & { /** Running means of the diet, over about 20 sols. */ proteinG: number; fatShare: number };

export const createCrew = (): Body[] =>
  PEOPLE.map((p) => ({ ...p, startMassKg: p.massKg, alive: true, health: 1, ailment: null, diedSol: null, proteinG: 90, fatShare: 0.3 }));

export const weightLoss = (b: Body): number => 1 - b.massKg / b.startMassKg;

/** kcal burned per sol. NASA-STD-3001 formulas, less for thin and hungry bodies, more in the cold. */
export const burn = (b: Body, temperatureC: number): number => {
  const loss = Math.max(0, weightLoss(b));
  const active = P.activeFactor - (P.activeFactor - 1) * Math.min(1, loss / P.activityDropLoss);
  const perDay =
    b.sex === 'm'
      ? 662 - 9.53 * b.age + active * (15.9 * b.massKg + 539.6 * b.heightM)
      : 354 - 6.91 * b.age + active * (9.36 * b.massKg + 726 * b.heightM);
  const slowed = 1 - P.metabolicSlowing * Math.min(1, loss / 0.14);
  const cold = 1 + clamp(0.02 * (17.5 - temperatureC), 0, 0.5);
  return P.daysPerSol * perDay * slowed * cold;
};

export type Air = { o2KPa: number; co2KPa: number; pressureKPa: number; temperatureC: number; fireDamage: number; waterOut: boolean };

/** Oxygen that reaches the lungs. */
export const inspired = (air: { o2KPa: number; pressureKPa: number }): number =>
  air.pressureKPa <= P.lungWaterKPa ? 0 : air.o2KPa * (1 - P.lungWaterKPa / air.pressureKPa);

/** Health lost per sol, by cause. The limits come from the sources; the speeds are slowed for play. */
export const damages = (b: Body, air: Air): Record<DeathCause, number> => {
  const pi = inspired(air);
  const loss = weightLoss(b);
  const protein = b.proteinG / b.startMassKg / P.daysPerSol;
  const diet =
    P.proteinDamage * clamp(1 - protein / P.proteinNeed, 0, 1) + P.fatDamage * clamp(1 - b.fatShare / P.fatShare, 0, 1);
  return {
    hypoxia: lines(pi, [[P.o2DeadlyKPa - 0.01, 0.3], [P.o2DeadlyKPa, 0.15], [P.o2SevereKPa, 0.025], [P.o2WearKPa, 0.005], [P.o2HarmKPa, 0]]),
    co2: lines(air.co2KPa, [[P.co2HarmKPa, 0], [2, 0.006], [P.co2SevereKPa, 0.025], [4, 0.05], [P.co2DeadlyKPa, 0.15], [10, 0.3]]),
    starvation: diet + (loss > 0.2 ? 0.0005 : 0),
    cold: lines(air.temperatureC, [[-20, 0.2], [0, 0.03], [P.coldHarmC, 0]]),
    thirst: air.waterOut ? 0.1 : 0,
    decompression: lines(air.pressureKPa, [[P.lungWaterKPa, 1], [P.decompressionKPa, 0.05], [P.decompressionKPa + 0.01, 0]]),
    fire: air.fireDamage,
  };
};

/** Advances one body. Returns the cause of death, if it died in this step. */
export const live = (b: Body, air: Air, eatenKcal: number, burnedKcal: number, proteinG: number, fatShare: number, sol: number, dt: number): DeathCause | null => {
  b.massKg = Math.max(1, b.massKg + (dt * (eatenKcal - burnedKcal)) / P.kcalPerKg);
  const mix = Math.min(1, dt / 20);
  b.proteinG += (proteinG - b.proteinG) * mix;
  b.fatShare += (fatShare - b.fatShare) * mix;
  const hurt = damages(b, air);
  const loss = weightLoss(b);
  let total = 0;
  let worst: DeathCause | null = null;
  for (const cause of CAUSES) {
    const rate = hurt[cause];
    total += rate;
    if (rate > (worst === null ? 0 : hurt[worst])) worst = cause;
  }
  if (loss > 0.2 && total < 0.01) worst = 'starvation';
  const proteinLow = b.proteinG / b.startMassKg / P.daysPerSol < P.proteinSafe;
  const heal = total === 0 && eatenKcal >= 0.9 * burnedKcal ? P.healing * (proteinLow ? 0.5 : 1) : 0;
  // A thin body cannot be fully well: health is capped, and the cap reaches 0 at the deadly weight loss.
  const cap = clamp(1 - (loss - 0.2) / (P.starvationLoss - 0.2), 0, 1);
  b.health = clamp(b.health + dt * (heal - total * b.frailty), 0, cap);
  b.ailment = worst;
  if (b.health > 0) return null;
  b.alive = false;
  b.diedSol = sol;
  b.ailment = worst ?? 'starvation';
  return b.ailment;
};

/** How fast the crew works, 0.4..1.2. Weak, breathless or few people take longer. */
export const workRate = (crew: readonly Body[], air: Air): number => {
  const alive = crew.filter((b) => b.alive);
  if (alive.length === 0) return 0;
  const health = alive.reduce((sum, b) => sum + b.health * (1 - clamp((weightLoss(b) - 0.1) * 2, 0, 0.2)), 0) / alive.length;
  const breath = lines(inspired(air), [[P.o2WearKPa, 0.66], [P.o2ComfortKPa, 1]]);
  const stuffy = lines(air.co2KPa, [[P.co2StuffyKPa, 1], [1, 0.9], [2, 0.75]]);
  return (0.5 + 0.5 * health) * breath * stuffy * (0.7 + 0.075 * alive.length);
};
