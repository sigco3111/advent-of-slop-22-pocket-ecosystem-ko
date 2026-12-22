// What the interface remembers of a run: one sample per sol, and every event it saw. Feeds trends and the end report.
import type { ActionId, ActiveEvent, Controls, EventId, Snapshot } from '../sim/types';

export type Sample = {
  sol: number;
  o2: number;
  o2Percent: number;
  co2: number;
  pressure: number;
  temperature: number;
  food: number;
  battery: number;
  water: number;
  mass: number;
};

export type PastEvent = { id: EventId; hitSol: number; endSol: number | null };

export class History {
  readonly samples: Sample[] = [];
  readonly events: PastEvent[] = [];
  /** Jobs the player started, in order. */
  readonly jobs: { id: ActionId; sol: number }[] = [];
  /** Sols spent short of each thing the crops need. */
  readonly limits: Partial<Record<Snapshot['crops']['limitedBy'], number>> = {};
  /** Sol on which the battery first ran flat, and for how many sols it was flat. */
  flat: { since: number; sols: number } | null = null;
  /** Sum of each dial over the sols, for averages. */
  private readonly dialSums: Controls = { lamps: 0, potatoShare: 0, scrubber: 0, electrolysis: 0, ration: 0, compost: 0 };

  record(s: Snapshot): void {
    const previous = this.samples.at(-1);
    if (previous !== undefined && s.sol < previous.sol + 1 && s.status === 'running') return;
    if (previous !== undefined && s.sol <= previous.sol) return;
    const alive = s.crew.filter((c) => c.alive);
    const mean = alive.length === 0 ? (previous?.mass ?? 1) : alive.reduce((sum, c) => sum + c.massKg / c.startMassKg, 0) / alive.length;
    this.samples.push({
      sol: s.sol,
      o2: s.air.o2KPa,
      o2Percent: s.air.o2Percent,
      co2: s.air.co2KPa,
      pressure: s.air.pressureKPa,
      temperature: s.air.temperatureC,
      food: s.food.daysLeft,
      battery: (100 * s.power.batteryKWh) / s.power.capacityKWh,
      water: (100 * s.water.litres) / s.water.startLitres,
      mass: mean,
    });
    const span = s.sol - (previous?.sol ?? 0);
    if (s.power.supplied < 0.95) this.flat = { since: this.flat?.since ?? s.sol, sols: (this.flat?.sols ?? 0) + span };
    this.limits[s.crops.limitedBy] = (this.limits[s.crops.limitedBy] ?? 0) + span;
    for (const key of Object.keys(this.dialSums) as (keyof Controls)[]) this.dialSums[key] += s.controls[key] * span;
    this.trackEvents(s.events, s.sol);
  }

  private trackEvents(now: readonly ActiveEvent[], sol: number): void {
    const active = now.filter((e) => e.phase === 'active');
    for (const e of active) {
      if (!this.events.some((p) => p.id === e.id && p.hitSol === e.startSol)) {
        this.events.push({ id: e.id, hitSol: e.startSol, endSol: null });
      }
    }
    for (const p of this.events) {
      if (p.endSol === null && !active.some((e) => e.id === p.id && e.startSol === p.hitSol)) p.endSol = sol;
    }
  }

  average(key: keyof Controls): number {
    const sols = this.samples.at(-1)?.sol ?? 0;
    return sols > 0 ? this.dialSums[key] / sols : 0;
  }

  /** Change per sol over the last few sols. */
  slope(key: Exclude<keyof Sample, 'sol'>): number {
    const end = this.samples.at(-1);
    if (end === undefined) return 0;
    const start = this.samples.at(-9) ?? this.samples[0];
    if (start === undefined || end.sol - start.sol < 2) return 0;
    return (end[key] - start[key]) / (end.sol - start.sol);
  }
}
