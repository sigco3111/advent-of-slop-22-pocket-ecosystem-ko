// Response curves. Pure functions, so that the tests can check them against the sources.
import { P } from './params';

export const clamp = (x: number, low: number, high: number): number => Math.min(high, Math.max(low, x));

/** Straight lines between points, flat outside. */
export const lines = (x: number, points: readonly (readonly [number, number])[]): number => {
  let previous = points[0];
  if (previous === undefined) throw new Error('lines() needs at least one point');
  if (x <= previous[0]) return previous[1];
  for (const point of points) {
    if (x <= point[0]) {
      const span = point[0] - previous[0];
      return span <= 0 ? point[1] : previous[1] + ((x - previous[0]) / span) * (point[1] - previous[1]);
    }
    previous = point;
  }
  return previous[1];
};

/** 1 at the nominal light, 0 where crops just break even, slightly negative in the dark. */
export const lightFactor = (mol: number): number =>
  clamp((Math.min(mol, P.lightMax) - P.lightNeutral) / (P.lightNominal - P.lightNeutral), -0.14, 1.2);

/** 1 near 1000 ppm at sea level, 0 at the compensation point, a mild penalty when far too high. */
export const co2Factor = (kPa: number): number => {
  const pa = kPa * 1000;
  if (pa <= P.co2CompensationPa) return 0;
  const above = pa - P.co2CompensationPa;
  return Math.min(1.05, (1.16 * above) / (above + P.co2HalfPa)) * lines(pa, [[500, 1], [2000, 0.8]]);
};

/** Growth against air temperature. Measured points: Tibbitts 1994, Corey 1990. The cold ends are estimates. */
export const potatoWarmth = (c: number): number => lines(c, [[2, 0], [12, 0.7], [18, 1], [21, 1], [28, 0.7], [38, 0]]);
export const soyWarmth = (c: number): number => lines(c, [[9, 0], [16, 0.7], [22, 1], [26, 1], [30, 0.9], [40, 0]]);

/** Eatable part of new potato growth: falls with heat (Tibbitts 1994, scaled to 0.70 at 20 °C). */
export const potatoHarvestIndex = (c: number): number =>
  P.potatoHarvest * lines(c, [[20, 1], [24, 0.63], [P.potatoHeatStop, 0]]);

export const nutrientFactor = (store: number): number => 0.3 + 0.7 * Math.min(1, store / 0.5);

/** Sunlight against its yearly mean, from the shape of the orbit. Counted from the closest point to the Sun. */
export const sunFactor = (solsAfterPerihelion: number): number => {
  const e = P.orbitEccentricity;
  const mean = (2 * Math.PI * solsAfterPerihelion) / P.yearSols;
  const angle = mean + 2 * e * Math.sin(mean) + 1.25 * e * e * Math.sin(2 * mean);
  return ((1 + e * Math.cos(angle)) / (1 - e * e)) ** 2;
};
