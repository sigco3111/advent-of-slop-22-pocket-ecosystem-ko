// The forecast: which events come, when, and how hard. Fixed by the seed alone, so nothing the player does moves them.
import { createRandom } from './rng';
import type { EventId } from './types';

export type PlannedEvent = { id: EventId; warnSol: number; startSol: number; /** null: until fixed */ endSol: number | null; severity: number };

const WARNING: Record<EventId, number> = { dustStorm: 25, meteorite: 0, blight: 14, coldSnap: 18, lampFailure: 12 };
// Sols. These lengths are estimates; NASA says real storms last weeks to months.
const LENGTH: Record<EventId, readonly [number, number] | null> = {
  dustStorm: [28, 42],
  meteorite: null,
  blight: null,
  coldSnap: [28, 42],
  lampFailure: [32, 50],
};
const FIRST = 48;
const LAST = 470;
const COUNT = 7;

/** Pairs that must not follow each other: both drain the battery, or both darken the beds. */
const clash = (a: EventId | undefined, b: EventId | undefined): boolean => {
  const power: (EventId | undefined)[] = ['dustStorm', 'coldSnap', 'lampFailure'];
  return a === b || (a === 'dustStorm' && power.includes(b)) || (b === 'dustStorm' && power.includes(a));
};

export const planEvents = (seed: number): PlannedEvent[] => {
  const random = createRandom(seed ^ 0x5eed);
  // Always all five kinds, plus a second storm and one more of the kinds a crew can fix.
  const bag: EventId[] = ['dustStorm', 'dustStorm', 'meteorite', 'blight', 'coldSnap', 'lampFailure', random() < 0.5 ? 'meteorite' : 'blight'];
  let order: EventId[] = [];
  for (let attempt = 0; attempt === 0 || order.some((id, i) => clash(id, order[i + 1])); attempt++) {
    if (attempt > 5000) throw new Error(`No fair order of events for seed ${seed}`);
    const pool = [...bag];
    order = [];
    while (pool.length > 0) order.push(...pool.splice(Math.floor(random() * pool.length), 1));
  }
  const slot = (LAST - FIRST) / COUNT;
  return order.map((id, i) => {
    const startSol = Math.round(FIRST + slot * i + random() * 12);
    const length = LENGTH[id];
    const severity = random();
    return {
      id,
      warnSol: startSol - WARNING[id],
      startSol,
      endSol: length === null ? null : Math.round(startSol + length[0] + severity * (length[1] - length[0])),
      severity,
    };
  });
};
