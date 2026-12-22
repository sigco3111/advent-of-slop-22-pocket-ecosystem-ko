// The contract between the simulation, the 3D scene and the interface.
// The simulation is pure: no DOM, no three.js, no wall clock, no Math.random (randomness comes from the seed).

export const SOLS_TO_RESCUE = 500;
export const RUN_SECONDS = 120; // real seconds for a full run at speed 1
export const CREW_SIZE = 4;

/** The dials. Every one is a continuous trade-off: no setting is right for the whole run. */
export type Controls = {
  /** Grow-lamp power, 0..1. More light: more food and O2, much more electricity. */
  lamps: number;
  /** Share of the beds planted with potatoes, 0..1. The rest is soybeans: fewer calories, but protein and fat. */
  potatoShare: number;
  /** CO2 scrubber, 0..1. Protects the crew, starves the crops of carbon if overused, costs power. */
  scrubber: number;
  /** Water electrolysis, 0..1. Makes O2 from water, costs a lot of power. */
  electrolysis: number;
  /** Food served, kcal per person per sol, 1000..3200. */
  ration: number;
  /** Compost worked into the soil, 0..1. Feeds the crops; the microbes breathe O2 and give off CO2. */
  compost: number;
};

/** One-off jobs. The crew does one at a time; each takes some sols. */
export type ActionId = 'dustPanels' | 'patchLeak' | 'sealConcrete' | 'releaseO2' | 'clearBlight';
export type ActionState = {
  id: ActionId;
  available: boolean;
  /** Why not, in a few words, when unavailable. */
  reason: string | null;
  /** 0..1 while the crew is on it, else null. */
  progress: number | null;
  /** Uses left, or null when unlimited. */
  usesLeft: number | null;
};

export type EventId = 'dustStorm' | 'meteorite' | 'blight' | 'coldSnap' | 'lampFailure';
export type ActiveEvent = {
  id: EventId;
  /** 'warning' is the forecast before it hits, so that the player can prepare. */
  phase: 'warning' | 'active';
  startSol: number;
  /** null: lasts until the crew fixes it. */
  endSol: number | null;
  severity: number; // 0..1
};

/** Signed flows in kg per sol; positive adds to the dome's air. Keys are fixed so that the interface can lay them out. */
export type O2Flows = { crops: number; electrolysis: number; reserve: number; crew: number; soil: number; fire: number; leak: number };
export type CO2Flows = { crew: number; soil: number; crops: number; scrubber: number; concrete: number; fire: number; leak: number };
/** Signed flows in kWh per sol. */
export type PowerFlows = { solar: number; lamps: number; heating: number; scrubber: number; electrolysis: number; base: number };
/** Signed flows in kcal per sol, whole crew. */
export type FoodFlows = { potatoes: number; soybeans: number; eaten: number; spoiled: number };

export type DeathCause = 'hypoxia' | 'co2' | 'starvation' | 'cold' | 'thirst' | 'decompression' | 'fire';
export type CrewMember = {
  name: string;
  role: string;
  alive: boolean;
  health: number; // 0..1
  massKg: number;
  startMassKg: number;
  /** What hurts most right now, or null when well. */
  ailment: DeathCause | null;
  diedSol: number | null;
};

export type Snapshot = {
  sol: number;
  status: 'running' | 'won' | 'lost';
  controls: Controls;
  air: {
    pressureKPa: number;
    o2KPa: number;
    co2KPa: number;
    n2KPa: number;
    o2Percent: number;
    co2Percent: number;
    temperatureC: number;
  };
  o2Flows: O2Flows;
  co2Flows: CO2Flows;
  power: { batteryKWh: number; capacityKWh: number; flows: PowerFlows; panelDust: number; /** 0..1: share of demand met */ supplied: number };
  water: { litres: number; startLitres: number };
  food: { stockKcal: number; daysLeft: number; flows: FoodFlows; /** g per person per sol, as eaten */ proteinG: number };
  crops: {
    areaM2: number;
    /** 0..1, how lush each stand is. The scene draws this. */
    potatoGrowth: number;
    soyGrowth: number;
    /** 0..1, 1 is healthy. */
    health: number;
    /** What limits growth most right now. */
    limitedBy: 'light' | 'co2' | 'temperature' | 'nutrients' | 'water' | 'blight' | 'none';
  };
  soil: { organicCarbonKg: number; startOrganicCarbonKg: number; nutrients: number /* 0..1 */ };
  concrete: { carbonatedFraction: number; sealed: boolean; absorbedKg: number };
  crew: CrewMember[];
  events: ActiveEvent[];
  actions: ActionState[];
  /** Lifetime totals, for the end report. Kilograms. */
  totals: { o2: O2Flows; co2: CO2Flows };
  /** null until the run ends. */
  result: { score: number; survivors: number; title: string; cause: DeathCause | null } | null;
};

export type LogEntry = { sol: number; tone: 'info' | 'warn' | 'bad' | 'good'; text: string; /** Set when this is the news of a death. */ death?: { name: string; cause: DeathCause } };

export interface Simulation {
  readonly snapshot: Snapshot;
  /** Everything that happened, oldest first. */
  readonly log: readonly LogEntry[];
  /** Merges and clamps. Throws on NaN or an unknown key. */
  setControls(next: Partial<Controls>): void;
  /** Returns false when the action is not available. */
  act(id: ActionId): boolean;
  /** Advances by this many sols; steps internally at a fixed size, so results do not depend on the frame rate. */
  advance(sols: number): void;
}
// src/sim/index.ts exports: createSimulation(seed: number): Simulation, and DEFAULT_CONTROLS: Controls.

export interface DomeScene {
  /** Call every frame. dt in real seconds; keeps animating (slowly) while the game is paused with running=false. */
  update(snapshot: Snapshot, dt: number, running: boolean): void;
  /** The part of the window not covered by panels, in CSS pixels, so that the dome is centred in it. */
  setViewport(rect: { x: number; y: number; width: number; height: number }): void;
  dispose(): void;
}
// src/scene/index.ts exports: createDomeScene(canvas: HTMLCanvasElement): DomeScene. Throws if WebGL is unavailable.
