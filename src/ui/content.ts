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

const low = { low: '낮음', veryLow: '위험', high: '높음', veryHigh: '매우 높음' };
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
    id: 'o2', label: '산소', short: 'O2', unit: 'kPa', digits: 1, range: [8, 32], level: (s) => o2Level(s.air),
    words: { ...low, high: '화재 주의', veryHigh: '화재 위험' }, still: 0.008, value: (s) => s.air.o2KPa,
  },
  {
    id: 'co2', label: '이산화탄소', short: 'CO2', unit: 'kPa', digits: 2, range: [0, 1.5], level: () => LEVELS.co2,
    words: { low: '작물 부족', veryLow: '너무 낮음', high: '두통', veryHigh: '유해' }, still: 0.0015, value: (s) => s.air.co2KPa,
  },
  {
    id: 'temperature', label: '온도', short: '온도', unit: '°C', digits: 0, range: [-5, 40], level: () => LEVELS.temperature,
    words: { low: '쌀쌀함', veryLow: '너무 추움', high: '더움', veryHigh: '너무 더움' }, still: 0.06, value: (s) => s.air.temperatureC,
  },
  {
    id: 'pressure', label: '기압', short: '기압', unit: 'kPa', digits: 0, range: [30, 120], level: () => LEVELS.pressure,
    words: low, still: 0.03, value: (s) => s.air.pressureKPa,
  },
  {
    id: 'food', label: '저장 식량', short: '식량', unit: '솔', digits: 0, range: [0, 250], level: foodLevel,
    words: low, still: 0.12, value: (s) => s.food.daysLeft,
  },
  {
    id: 'battery', label: '배터리', short: '전지', unit: '%', digits: 0, range: [0, 100], level: () => BATTERY,
    words: low, still: 0.25, value: (s) => (100 * s.power.batteryKWh) / s.power.capacityKWh,
  },
  {
    id: 'water', label: '물', short: '물', unit: '%', digits: 0, range: [0, 100], level: () => WATER,
    words: low, still: 0.04, value: (s) => (100 * s.water.litres) / s.water.startLitres,
  },
];

export const judge = ({ words }: Reading, { safe, limit }: Level, v: number): { tone: Tone; word: string } => {
  if (v < limit[0]) return { tone: 'bad', word: words.veryLow };
  if (v > limit[1]) return { tone: 'bad', word: words.veryHigh };
  if (v < safe[0]) return { tone: 'warn', word: words.low };
  if (v > safe[1]) return { tone: 'warn', word: words.high };
  return { tone: 'ok', word: '안전' };
};

export const O2_ROWS: [keyof O2Flows, string][] = [
  ['crops', '작물'],
  ['electrolysis', '물 전기분해'],
  ['reserve', '예비 탱크'],
  ['crew', '대원'],
  ['soil', '토양 미생물'],
  ['leak', '누출'],
];
/** A fire lasts about one sol, so while it burns it shares a bar with the crops. The report shows it apart. */
export const withFire = <T extends { crops: number; fire: number }>(flows: T): T => ({ ...flows, crops: flows.crops + flows.fire, fire: 0 });
export const CO2_ROWS: [keyof CO2Flows, string][] = [
  ['crew', '대원'],
  ['soil', '토양 미생물'],
  ['crops', '작물'],
  ['concrete', '콘크리트'],
  ['scrubber', 'CO₂ 제거기'],
  ['leak', '누출'],
];
export const POWER_ROWS: [keyof PowerFlows, string][] = [
  ['solar', '태양광 패널'],
  ['lamps', '재배등'],
  ['heating', '난방'],
  ['scrubber', 'CO₂ 제거기'],
  ['electrolysis', '물 전기분해'],
  ['base', '생명 유지'],
];
export const FOOD_ROWS: [keyof FoodFlows, string][] = [
  ['potatoes', '감자'],
  ['soybeans', '콩'],
  ['eaten', '섭취'],
  ['spoiled', '부패'],
];

const gross = (flows: Record<string, number>, sign: 1 | -1): number =>
  Object.values(flows).reduce((sum, v) => sum + (v * sign > 0 ? Math.abs(v) : 0), 0);

/** One sentence that says what the oxygen bars mean right now. */
export const o2Sentence = (s: Snapshot): string => {
  const f = s.o2Flows;
  const crew = -f.crew;
  const soil = -f.soil;
  const leak = -f.leak;
  if (f.fire < 0) return '불이 산소를 소모하고 있습니다.';
  if (leak > soil && leak > crew) return '산소 손실의 가장 큰 원인은 누출입니다.';
  if (f.crops < 0) return '작물이 만드는 산소보다 쓰는 산소가 많습니다. 빛을 늘리세요.';
  if (crew <= 0) return '숨 쉴 대원이 남지 않았습니다. 토양은 여전히 숨을 쉽니다.';
  if (soil > crew * 1.05) return `토양은 대원의 ${number(soil / crew, 1)}배만큼 산소를 소모합니다.`;
  if (soil > crew * 0.95) return '토양이 대원과 같은 양의 산소를 소모합니다.';
  return `토양은 대원 산소 사용량의 ${number((100 * soil) / crew)}%를 소모합니다.`;
};

export const co2Sentence = (s: Snapshot): string => {
  const f = s.co2Flows;
  const out = gross(f, -1);
  const concrete = out > 0 ? (100 * Math.max(0, -f.concrete)) / out : 0;
  if (s.crops.limitedBy === 'co2') {
    return concrete > 15 ? `작물에 CO₂가 부족합니다. 대기에서 사라지는 CO₂의 ${number(concrete)}%를 콘크리트가 흡수합니다.` : '작물에 CO₂가 부족합니다.';
  }
  if (s.air.co2KPa > LEVELS.co2.safe[1]) return 'CO₂가 너무 많습니다. 제거기를 쓰거나 빛을 늘리세요.';
  const scrubbed = out > 0 ? (100 * -f.scrubber) / out : 0;
  if (scrubbed >= 50) return `대기에서 사라지는 CO₂의 ${number(scrubbed)}%를 제거기가 흡수합니다.`;
  if (s.concrete.sealed) return '콘크리트를 밀봉해 작물에 필요한 CO₂가 공기 중에 남습니다.';
  if (concrete >= 5) return `대기에서 사라지는 CO₂의 ${number(concrete)}%를 콘크리트가 흡수합니다.`;
  return '작물에 CO₂가 필요하지만 너무 많으면 대원에게 해롭습니다.';
};

const SHORT_LIMITS: Record<Snapshot['crops']['limitedBy'], string> = {
  light: '빛 부족', co2: 'CO₂ 부족', temperature: '온도', nutrients: '양분 부족', water: '물 부족', blight: '역병', none: '양호',
};
export const shortCropLimit = (limit: Snapshot['crops']['limitedBy']): string => SHORT_LIMITS[limit];

const LIMITS: Record<Snapshot['crops']['limitedBy'], string> = {
  light: '빛 부족',
  co2: 'CO₂ 부족',
  temperature: '부적절한 온도',
  nutrients: '양분 부족',
  water: '물 부족',
  blight: '역병',
  none: '성장 양호',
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
    id: 'lamps', label: '재배등', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: (s) => `식량과 산소 생산을 늘립니다. 1솔에 ${kwh(s.power.flows.lamps)} 소비.`,
  },
  {
    id: 'potatoShare', label: '감자', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: () => '감자는 열량을, 나머지 구역의 콩은 단백질과 지방을 제공합니다.',
  },
  {
    id: 'scrubber', label: 'CO₂ 제거기', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: (s) => `작물도 필요로 하는 CO₂를 제거합니다. ${kwh(s.power.flows.scrubber)} 소비.`,
  },
  {
    id: 'electrolysis', label: '물 전기분해', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: (s) => `물을 분해해 산소를 만듭니다. ${kwh(s.power.flows.electrolysis)} 소비.`,
  },
  {
    id: 'ration', label: '배급량', min: 1000, max: 3200, step: 100, scale: 1, value: (v) => `${number(v)} kcal`,
    effect: () => '1인당 1솔의 배급량. 줄이면 식량은 오래가지만 대원이 약해집니다.',
  },
  {
    id: 'compost', label: '퇴비', min: 0, max: 100, step: 5, scale: 0.01, value: percent,
    effect: () => '작물에 양분을 줍니다. 미생물은 산소를 쓰고 CO₂를 내놓습니다.',
  },
];

export const JOBS: Record<ActionId, { label: string; does: string }> = {
  dustPanels: { label: '패널 먼지 털기', does: '태양광 발전 증가' },
  patchLeak: { label: '누출 막기', does: '공기 누출 차단' },
  sealConcrete: { label: '콘크리트 밀봉', does: '공기 중 CO₂를 더 많이 보존' },
  releaseO2: { label: '산소 방출', does: '예비 탱크' },
  clearBlight: { label: '역병 제거', does: '감자 보호' },
};
export const JOB_ORDER: ActionId[] = ['dustPanels', 'patchLeak', 'sealConcrete', 'releaseO2', 'clearBlight'];

export const EVENTS: Record<EventId, { label: string; short: string; /** null: it comes without a forecast */ warning: string | null; active: string; job: ActionId | null }> = {
  dustStorm: {
    label: '모래폭풍', short: '폭풍', job: null,
    warning: '태양광 발전량이 줄어듭니다. 배터리를 아끼세요.',
    active: '발전량이 적습니다. 배터리를 확인하고 폭풍이 걷히면 패널 먼지를 터세요.',
  },
  meteorite: {
    label: '운석', short: '운석', job: 'patchLeak',
    warning: null,
    active: '돔에서 공기가 새고 있습니다. 누출을 막으세요.',
  },
  blight: {
    label: '감자 역병', short: '역병', job: 'clearBlight',
    warning: '감자 잎에 반점이 생겼습니다. 퍼지기 전에 제거하세요.',
    active: '감자가 죽어 갑니다. 역병을 제거하세요.',
  },
  coldSnap: {
    label: '한파', short: '한파', job: null,
    warning: '난방에 더 많은 전력이 듭니다. 배터리를 충전하세요.',
    active: '난방 전력이 더 필요합니다. 배터리가 줄면 다른 장비를 낮추세요.',
  },
  lampFailure: {
    label: '재배등 고장', short: '재배등', job: null,
    warning: '일부 재배등이 꺼질 예정입니다. 산소와 식량을 비축하세요.',
    active: '빛이 줄어 식량과 산소 생산이 감소했습니다. 전기분해로 산소를 보충할 수 있습니다.',
  },
};

export const CAUSES: Record<DeathCause, { short: string; now: string; past: string }> = {
  hypoxia: { short: '산소 없음', now: '산소 부족', past: '산소 부족' },
  co2: { short: 'CO2', now: 'CO₂ 중독', past: '과도한 CO₂' },
  starvation: { short: '기아', now: '영양 부족', past: '식량 또는 영양 부족' },
  cold: { short: 'cold', now: '동상 위험', past: 'cold' },
  thirst: { short: '갈증', now: '탈수 위험', past: '탈수' },
  decompression: { short: '희박한 공기', now: '기압 저하', past: '기압 손실' },
  fire: { short: 'fire', now: '화재', past: 'fire' },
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
    text: '오른쪽 막대는 대기에 더해지는 양, 왼쪽 막대는 빠져나가는 양입니다. 토양 미생물이 쓰는 산소량을 확인하세요.',
  },
  {
    id: 'o2low', targets: ['electrolysis', 'compost'], when: (s, slope) => s.air.o2KPa < LEVELS.o2.safe[0] && slope('o2') < 0,
    text: '산소가 줄고 있습니다. 배터리가 충분하면 전기분해가 가장 빨리 산소를 만듭니다. 퇴비를 줄이면 미생물의 산소 소비가 줄어듭니다.',
  },
  {
    id: 'o2high', targets: ['electrolysis'], when: (s) => s.air.o2Percent > LEVELS.o2Percent.safe[1],
    text: `산소 비율이 ${LEVELS.o2Percent.safe[1]}%를 넘었습니다. 화재가 나기 쉬우니 전기분해를 낮추세요.`,
  },
  {
    id: 'nutrients', targets: ['compost'], when: (s) => s.crops.limitedBy === 'nutrients',
    text: '작물에 양분이 부족합니다. 퇴비를 더하되 산소에 주의하세요. 미생물도 숨을 쉽니다.',
  },
  {
    id: 'carbon', targets: ['co2Flows', 'jobs'], when: (s) => s.crops.limitedBy === 'co2' && !s.concrete.sealed,
    text: '콘크리트가 CO₂를 흡수해 작물에 부족합니다. 먼저 제거기를 낮추세요. 콘크리트를 밀봉해도 되지만 CO₂가 쌓일 수 있습니다.',
  },
  {
    id: 'co2high', targets: ['scrubber'], when: (s) => s.air.co2KPa > LEVELS.co2.safe[1],
    text: 'CO₂가 쌓여 대원이 아파집니다. 제거기를 높이거나 작물에 빛을 더 주세요.',
  },
  {
    id: 'battery', targets: ['lamps'], when: (s, slope) => s.power.batteryKWh / s.power.capacityKWh < LEVELS.battery.safe[0] && slope('battery') < 0,
    text: '배터리가 줄고 있습니다. 전력을 가장 많이 쓰는 재배등을 낮추세요. 배터리가 바닥나면 모든 장비가 느려집니다.',
  },
  {
    id: 'food', targets: ['ration', 'lamps'], when: (s, slope) => s.food.daysLeft < foodLevel(s).safe[0] && slope('food') < 0,
    text: '식량이 줄고 있습니다. 지금 빛을 늘리면 45솔 뒤 수확이 늘어납니다. 그때까지 배급량을 줄이세요.',
  },
];
