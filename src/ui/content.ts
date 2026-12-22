// The words and the safe zones of the interface, in one place.
import { foodLevel, LEVELS, o2AtPercent, type Level } from '../sim/levels';
import { type ActionId, type CO2Flows, type Controls, type DeathCause, type EventId, type FoodFlows, type O2Flows, type PowerFlows, type Snapshot } from '../sim/types';
import { number } from './dom';

export type Tone = 'ok' | 'warn' | 'bad';

export type Reading = {
  id: 'o2' | 'co2' | 'temperature' | 'pressure' | 'food' | 'battery' | 'water';
  label: string;
  short: string;
  unit: string;
  digits: number;
  /** Ends of the gauge. */
  range: [number, number];
  /** The levels at which the simulation warns, in the unit shown. */
  level: (s: Snapshot) => Level;
  words: { low: string; veryLow: string; high: string; veryHigh: string };
  /** Smallest change per sol worth calling a trend. */
  still: number;
  value: (s: Snapshot) => number;
};

const low = { low: 'Low', veryLow: 'Danger', high: 'High', veryHigh: 'Very high' };
const inPercent = ({ safe, limit }: Level): Level => ({ safe: [100 * safe[0], 100 * safe[1]], limit: [100 * limit[0], 100 * limit[1]] });
const BATTERY = inPercent(LEVELS.battery);
const WATER = inPercent(LEVELS.water);

/** Too little oxygen is a matter of pressure, fire a matter of its share of the air. This gives both ends in kPa. */
export const o2Level = (air: { o2KPa: number; pressureKPa: number }): Level => ({
  // In air that has lost much nitrogen the two ends cross: then no level is safe, and the zone is empty.
  safe: [LEVELS.o2.safe[0], Math.max(LEVELS.o2.safe[0], o2AtPercent(LEVELS.o2Percent.safe[1], air))],
  limit: [LEVELS.o2.limit[0], Math.max(LEVELS.o2.safe[0], o2AtPercent(LEVELS.o2Percent.limit[1], air))],
});

export const READINGS: Reading[] = [
  {
    id: 'o2', label: 'Oxygen', short: 'O2', unit: 'kPa', digits: 1, range: [8, 32], level: (s) => o2Level(s.air),
    words: { ...low, high: 'Fire risk', veryHigh: 'Fire danger' }, still: 0.008, value: (s) => s.air.o2KPa,
  },
  {
    id: 'co2', label: 'Carbon dioxide', short: 'CO2', unit: 'kPa', digits: 2, range: [0, 1.5], level: () => LEVELS.co2,
    words: { low: 'Crops short', veryLow: 'Too low', high: 'Headaches', veryHigh: 'Harmful' }, still: 0.0015, value: (s) => s.air.co2KPa,
  },
  {
    id: 'temperature', label: 'Temperature', short: 'Temp', unit: '°C', digits: 0, range: [-5, 40], level: () => LEVELS.temperature,
    words: { low: 'Chilly', veryLow: 'Too cold', high: 'Hot', veryHigh: 'Too hot' }, still: 0.06, value: (s) => s.air.temperatureC,
  },
  {
    id: 'pressure', label: 'Pressure', short: 'Press.', unit: 'kPa', digits: 0, range: [30, 120], level: () => LEVELS.pressure,
    words: low, still: 0.03, value: (s) => s.air.pressureKPa,
  },
  {
    id: 'food', label: 'Food in store', short: 'Food', unit: 'sols', digits: 0, range: [0, 250], level: foodLevel,
    words: low, still: 0.12, value: (s) => s.food.daysLeft,
  },
  {
    id: 'battery', label: 'Battery', short: 'Batt.', unit: '%', digits: 0, range: [0, 100], level: () => BATTERY,
    words: low, still: 0.25, value: (s) => (100 * s.power.batteryKWh) / s.power.capacityKWh,
  },
  {
    id: 'water', label: 'Water', short: 'Water', unit: '%', digits: 0, range: [0, 100], level: () => WATER,
    words: low, still: 0.04, value: (s) => (100 * s.water.litres) / s.water.startLitres,
  },
];

export const judge = ({ words }: Reading, { safe, limit }: Level, v: number): { tone: Tone; word: string } => {
  if (v < limit[0]) return { tone: 'bad', word: words.veryLow };
  if (v > limit[1]) return { tone: 'bad', word: words.veryHigh };
  if (v < safe[0]) return { tone: 'warn', word: words.low };
  if (v > safe[1]) return { tone: 'warn', word: words.high };
  return { tone: 'ok', word: 'Safe' };
};

export const O2_ROWS: [keyof O2Flows, string][] = [
  ['crops', 'Crops'],
  ['electrolysis', 'Electrolysis'],
  ['reserve', 'Reserve tank'],
  ['crew', 'Crew'],
  ['soil', 'Soil microbes'],
  ['leak', 'Leak'],
];
/** A fire lasts about one sol, so while it burns it shares a bar with the crops. The report shows it apart. */
export const withFire = <T extends { crops: number; fire: number }>(flows: T): T => ({ ...flows, crops: flows.crops + flows.fire, fire: 0 });
export const CO2_ROWS: [keyof CO2Flows, string][] = [
  ['crew', 'Crew'],
  ['soil', 'Soil microbes'],
  ['crops', 'Crops'],
  ['concrete', 'Concrete'],
  ['scrubber', 'Scrubber'],
  ['leak', 'Leak'],
];
export const POWER_ROWS: [keyof PowerFlows, string][] = [
  ['solar', 'Solar panels'],
  ['lamps', 'Lamps'],
  ['heating', 'Heating'],
  ['scrubber', 'Scrubber'],
  ['electrolysis', 'Electrolysis'],
  ['base', 'Life support'],
];
export const FOOD_ROWS: [keyof FoodFlows, string][] = [
  ['potatoes', 'Potatoes'],
  ['soybeans', 'Soybeans'],
  ['eaten', 'Eaten'],
  ['spoiled', 'Spoiled'],
];

const gross = (flows: Record<string, number>, sign: 1 | -1): number =>
  Object.values(flows).reduce((sum, v) => sum + (v * sign > 0 ? Math.abs(v) : 0), 0);

/** One sentence that says what the oxygen bars mean right now. */
export const o2Sentence = (s: Snapshot): string => {
  const f = s.o2Flows;
  const crew = -f.crew;
  const soil = -f.soil;
  const leak = -f.leak;
  if (f.fire < 0) return 'Fire is using up oxygen.';
  if (leak > soil && leak > crew) return 'The leak is the largest loss of oxygen.';
  if (f.crops < 0) return 'The crops use more oxygen than they make. They need more light.';
  if (crew <= 0) return 'Nobody is left to breathe. The soil still does.';
  if (soil > crew * 1.05) return `The soil eats ${number(soil / crew, 1)} times as much oxygen as the crew.`;
  if (soil > crew * 0.95) return 'The soil eats as much oxygen as the crew.';
  return `The soil eats ${number((100 * soil) / crew)}% as much oxygen as the crew.`;
};

export const co2Sentence = (s: Snapshot): string => {
  const f = s.co2Flows;
  const out = gross(f, -1);
  const concrete = out > 0 ? (100 * Math.max(0, -f.concrete)) / out : 0;
  if (s.crops.limitedBy === 'co2') {
    return concrete > 15 ? `Crops are short of CO2. Concrete takes ${number(concrete)}% of it.` : 'Crops are short of CO2.';
  }
  if (s.air.co2KPa > LEVELS.co2.safe[1]) return 'Too much CO2. Use the scrubber or more light.';
  const scrubbed = out > 0 ? (100 * -f.scrubber) / out : 0;
  if (scrubbed >= 50) return `The scrubber takes ${number(scrubbed)}% of the CO2 leaving the air.`;
  if (s.concrete.sealed) return 'The concrete is sealed, so the CO2 stays for the crops.';
  if (concrete >= 5) return `Concrete swallows ${number(concrete)}% of the CO2 leaving the air.`;
  return 'The crops need some CO2. Too much harms the crew.';
};

const SHORT_LIMITS: Record<Snapshot['crops']['limitedBy'], string> = {
  light: 'Dim', co2: 'Low CO2', temperature: 'Temp', nutrients: 'Hungry', water: 'Dry', blight: 'Blight', none: 'Well',
};
export const shortCropLimit = (limit: Snapshot['crops']['limitedBy']): string => SHORT_LIMITS[limit];

const LIMITS: Record<Snapshot['crops']['limitedBy'], string> = {
  light: 'short of light',
  co2: 'short of CO2',
  temperature: 'wrong temperature',
  nutrients: 'short of nutrients',
  water: 'short of water',
  blight: 'blight',
  none: 'growing well',
};
export const cropLimit = (limit: Snapshot['crops']['limitedBy']): string => LIMITS[limit];

export type Dial = {
  id: keyof Controls;
  label: string;
  min: number;
  max: number;
  step: number;
  /** From the slider to the controls. */
  scale: number;
  value: (v: number) => string;
  /** One plain line on what it does, with the present cost where there is one. */
  effect: (s: Snapshot) => string;
};

const percent = (v: number): string => `${number(v)}%`;
const kwh = (v: number): string => `${number(Math.abs(v))} kWh`;

export const DIALS: Dial[] = [
  {
    id: 'lamps', label: 'Lamps', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: (s) => `More food and oxygen. Uses ${kwh(s.power.flows.lamps)} per sol.`,
  },
  {
    id: 'potatoShare', label: 'Potatoes', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: () => 'Potatoes give calories. The rest is soybeans: protein and fat.',
  },
  {
    id: 'scrubber', label: 'Scrubber', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: (s) => `Removes CO2, which crops also need. Uses ${kwh(s.power.flows.scrubber)}.`,
  },
  {
    id: 'electrolysis', label: 'Electrolysis', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: (s) => `Splits water into oxygen. Uses ${kwh(s.power.flows.electrolysis)}.`,
  },
  {
    id: 'ration', label: 'Rations', min: 1000, max: 3200, step: 100, scale: 1, value: (v) => `${number(v)} kcal`,
    effect: () => 'Per person per sol. Less lasts longer, but weakens the crew.',
  },
  {
    id: 'compost', label: 'Compost', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: () => 'Feeds the crops. Its microbes use oxygen and give off CO2.',
  },
];

export const JOBS: Record<ActionId, { label: string; does: string }> = {
  dustPanels: { label: 'Dust the panels', does: 'More solar power' },
  patchLeak: { label: 'Patch the leak', does: 'Stops the air loss' },
  sealConcrete: { label: 'Seal the concrete', does: 'More CO2 stays in the air' },
  releaseO2: { label: 'Release oxygen', does: 'Reserve tank' },
  clearBlight: { label: 'Clear the blight', does: 'Saves the potatoes' },
};
export const JOB_ORDER: ActionId[] = ['dustPanels', 'patchLeak', 'sealConcrete', 'releaseO2', 'clearBlight'];

export const EVENTS: Record<EventId, { label: string; short: string; /** null: it comes without a forecast */ warning: string | null; active: string; job: ActionId | null }> = {
  dustStorm: {
    label: 'Dust storm', short: 'Storm', job: null,
    warning: 'Solar power will drop. Save the battery now.',
    active: 'Little solar power. Watch the battery. Dust the panels when it clears.',
  },
  meteorite: {
    label: 'Meteorite', short: 'Meteorite', job: 'patchLeak',
    warning: null,
    active: 'The dome is leaking air. Patch it.',
  },
  blight: {
    label: 'Potato blight', short: 'Blight', job: 'clearBlight',
    warning: 'Spots on the potato leaves. Clear it before it spreads.',
    active: 'It is killing the potatoes. Clear it.',
  },
  coldSnap: {
    label: 'Cold snap', short: 'Cold', job: null,
    warning: 'Heating will need more power. Charge the battery.',
    active: 'Heating needs more power. Cut other loads if the battery falls.',
  },
  lampFailure: {
    label: 'Lamp failure', short: 'Lamps', job: null,
    warning: 'Some lamps will go out. Build up oxygen and food.',
    active: 'Less light, so less food and oxygen. Electrolysis can fill the gap.',
  },
};

export const CAUSES: Record<DeathCause, { short: string; now: string; past: string }> = {
  hypoxia: { short: 'no oxygen', now: 'Short of oxygen', past: 'too little oxygen' },
  co2: { short: 'CO2', now: 'CO2 poisoning', past: 'too much CO2' },
  starvation: { short: 'hunger', now: 'Underfed', past: 'too little food, or the wrong food' },
  cold: { short: 'cold', now: 'Freezing', past: 'cold' },
  thirst: { short: 'thirst', now: 'Thirsty', past: 'thirst' },
  decompression: { short: 'thin air', now: 'Losing pressure', past: 'loss of pressure' },
  fire: { short: 'fire', now: 'Fire', past: 'fire' },
};

/** Jobs that matter right now. */
export const neededJobs = (s: Snapshot): Set<ActionId> => {
  const needed = new Set<ActionId>();
  for (const e of s.events) {
    const { job } = EVENTS[e.id];
    if (job !== null) needed.add(job);
  }
  if (s.power.panelDust > LEVELS.dust.safe[1]) needed.add('dustPanels');
  if (s.air.o2KPa < LEVELS.o2.limit[0]) needed.add('releaseO2');
  if (!s.concrete.sealed && s.crops.limitedBy === 'co2') needed.add('sealConcrete');
  return needed;
};

export type HintTarget = keyof Controls | 'o2Flows' | 'co2Flows' | 'power' | 'jobs' | 'crew';
export type Hint = { id: string; targets: HintTarget[]; when: (s: Snapshot, slope: (key: Reading['id']) => number) => boolean; text: string };

/** Shown once each, during a first run, when the thing they explain is happening. They start at the warning levels. */
export const HINTS: Hint[] = [
  {
    id: 'soil', targets: ['o2Flows'], when: (s) => s.sol > 2,
    text: 'Bars to the right add to the air. Bars to the left take from it. See how much oxygen the soil microbes use.',
  },
  {
    id: 'o2low', targets: ['electrolysis', 'compost'], when: (s, slope) => s.air.o2KPa < LEVELS.o2.safe[0] && slope('o2') < 0,
    text: 'Oxygen is falling. Electrolysis makes it fastest, if the battery holds. Less compost slows the soil microbes.',
  },
  {
    id: 'o2high', targets: ['electrolysis'], when: (s) => s.air.o2Percent > LEVELS.o2Percent.safe[1],
    text: `Oxygen is above ${LEVELS.o2Percent.safe[1]}% of the air. Fires start more easily. Turn electrolysis down.`,
  },
  {
    id: 'nutrients', targets: ['compost'], when: (s) => s.crops.limitedBy === 'nutrients',
    text: 'The crops are short of nutrients. Add compost, but watch the oxygen: its microbes breathe too.',
  },
  {
    id: 'carbon', targets: ['co2Flows', 'jobs'], when: (s) => s.crops.limitedBy === 'co2' && !s.concrete.sealed,
    text: 'The crops are short of CO2, and bare concrete is taking it. Turn the scrubber down first. Sealing the concrete helps too, but then CO2 can build up.',
  },
  {
    id: 'co2high', targets: ['scrubber'], when: (s) => s.air.co2KPa > LEVELS.co2.safe[1],
    text: 'CO2 is building up. It makes the crew ill. Turn up the scrubber, or give the crops more light.',
  },
  {
    id: 'battery', targets: ['lamps'], when: (s, slope) => s.power.batteryKWh / s.power.capacityKWh < LEVELS.battery.safe[0] && slope('battery') < 0,
    text: 'The battery is running down. Lamps use the most power. Turn them down: a flat battery slows every machine.',
  },
  {
    id: 'food', targets: ['ration', 'lamps'], when: (s, slope) => s.food.daysLeft < foodLevel(s).safe[0] && slope('food') < 0,
    text: 'Food is running down. More light now means more food in 45 sols. Smaller rations make the store last until then.',
  },
];
