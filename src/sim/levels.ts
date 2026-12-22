// The warning levels, once. The log of the simulation, the gauges, the hints, the end report and the bots all read them
// here. tests/science.test.ts checks them against the damage in crew.ts and the growth in curves.ts.
import { P } from './params';
import { SOLS_TO_RESCUE } from './types';

/** Inside `safe`: nothing is wrong. Outside `limit`: harm has begun or is about to. Between the two: a warning. */
export type Level = { safe: readonly [number, number]; limit: readonly [number, number] };

export const LEVELS = {
  /** kPa. Work slows from 18 and harm starts from 15.1 in full air, a little earlier in thin air. The upper end is o2Percent. */
  o2: { safe: [19, Infinity], limit: [16, Infinity] },
  /** % of the air. Fire follows the share of oxygen, not its pressure. */
  o2Percent: { safe: [0, 24.5], limit: [0, 27] },
  /** kPa. Too little slows the crops, too much harms the crew. */
  co2: { safe: [0.05, 0.8], limit: [0.02, P.co2HarmKPa] },
  /** °C */
  temperature: { safe: [14, 27], limit: [P.coldHarmC, 33] },
  /** kPa */
  pressure: { safe: [70, Infinity], limit: [60, Infinity] },
  /** Share of capacity. */
  battery: { safe: [0.35, Infinity], limit: [0.12, Infinity] },
  /** Share of the water at the start. */
  water: { safe: [0.2, Infinity], limit: [0.07, Infinity] },
  /** Share of solar power lost. */
  dust: { safe: [0, 0.3], limit: [0, 1] },
} as const satisfies Record<string, Level>;

/** Sols of food in store. New growth takes 45 sols to reach the plate, so a store that is running out needs an earlier warning. */
const FOOD = { short: 45, early: 90, danger: 10 };
export const foodLevel = (s: { sol: number; food: { stockKcal: number; flows: { potatoes: number; soybeans: number; eaten: number; spoiled: number } } }): Level => {
  const left = Math.max(0, SOLS_TO_RESCUE - s.sol);
  const { potatoes, soybeans, eaten, spoiled } = s.food.flows;
  const net = potatoes + soybeans + eaten + spoiled;
  const lasts = net >= 0 || s.food.stockKcal / -net >= left;
  // Nobody needs more than what lasts until the ship.
  return { safe: [Math.min(left, lasts ? FOOD.short : FOOD.early), Infinity], limit: [Math.min(left, FOOD.danger), Infinity] };
};

/** The oxygen pressure at which it makes up this share of the air, when the other gases stay as they are. */
export const o2AtPercent = (percent: number, air: { o2KPa: number; pressureKPa: number }): number =>
  ((air.pressureKPa - air.o2KPa) * percent) / (100 - percent);
