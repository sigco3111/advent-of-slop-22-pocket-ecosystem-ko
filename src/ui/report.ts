// The end report: what happened, why, and what to try next.
import { LEVELS } from '../sim/levels';
import { SOLS_TO_RESCUE, type Simulation, type Snapshot } from '../sim/types';
import { CAUSES, CO2_ROWS, O2_ROWS } from './content';
import { airChart } from './chart';
import { button, h, link, number } from './dom';
import { totalsTable } from './flows';
import type { History } from './history';
import { sheet } from './overlays';

const lowest = (history: History, key: 'o2' | 'o2Percent'): number => Math.min(...history.samples.map((s) => s[key]));

/** One concrete thing to do differently, from what happened in this run. */
export const tipFor = (s: Snapshot, history: History): string => {
  const o2 = s.totals.o2;
  const soil = -o2.soil;
  const crew = -o2.crew;
  const sols = Math.max(1, s.sol);
  const starvedOfCO2 = history.limits.co2 ?? 0;
  const sealed = history.jobs.find((j) => j.id === 'sealConcrete');
  const reserve = s.actions.find((a) => a.id === 'releaseO2')?.usesLeft ?? 0;
  const dead = s.crew.filter((c) => !c.alive);
  const cause = s.result?.cause ?? dead[0]?.ailment ?? null;
  const compost = history.average('compost');
  const pct = (v: number): string => `${number(100 * v)}%`;
  const carbon = `작물에 ${number(starvedOfCO2)}솔 동안 CO₂가 부족했고, 콘크리트가 ${number(s.concrete.absorbedKg)} kg을 흡수했습니다. `;
  const carbonFix = history.average('scrubber') > 0.2 ? '제거기를 낮추면 작물에 필요한 CO₂가 더 남습니다.' : sealed === undefined ? '이럴 때 콘크리트를 밀봉하세요.' : '산소에 여유가 있다면 퇴비를 더해 CO₂를 늘리세요.';

  if (cause === 'hypoxia') {
    const unused = reserve > 0 ? ` 예비 산소 방출이 ${reserve}회 남았습니다. ${LEVELS.o2.limit[0]} kPa 아래에서 쓰세요.` : '';
    const used = soil > crew ? `토양은 산소 ${number(soil)} kg, 대원은 ${number(crew)} kg을 소비했습니다. ` : '';
    if (used !== '' && compost > 0.1) return `${used}평균 퇴비 설정은 ${pct(compost)}였습니다. 낮게 시작해 작물에 양분이 부족할 때만 올리세요.${unused}`;
    return `${used}평균 전기분해 설정은 ${pct(history.average('electrolysis'))}였습니다. 산소가 떨어지면 곧바로 높이고, 배터리가 모자라면 재배등을 낮추세요.${unused}`;
  }
  if (cause === 'starvation') {
    if (history.average('potatoShare') > 0.85) return `평균 ${pct(history.average('potatoShare'))}의 구역에 감자를 심었습니다. 감자에는 지방이 거의 없습니다. 3분의 1은 콩에 내어 주세요.`;
    if (starvedOfCO2 > sols * 0.15) return carbon + carbonFix;
    return `평균 재배등 설정은 ${pct(history.average('lamps'))}, 배급량은 ${number(history.average('ration'), 0)} kcal였습니다. 첫 100솔 동안 빛을 늘려 폭풍에 대비하세요.`;
  }
  if (cause === 'co2') {
    if (history.flat !== null && history.flat.sols > 10) return `${number(history.flat.since)}솔부터 장비 전력이 부족했고, 부족한 기간은 총 ${number(history.flat.sols)}솔이었습니다. 전력이 없으면 제거기를 높여도 CO₂를 거의 제거하지 못합니다. 배터리가 바닥나기 전에 재배등을 낮추세요.`;
    const high = history.samples.find((x) => x.co2 > LEVELS.co2.safe[1]);
    if (sealed !== undefined && high !== undefined && high.sol > sealed.sol && high.sol < sealed.sol + 60) return `${number(sealed.sol)}솔에 콘크리트 밀봉을 시작했고, ${number(high.sol)}솔에 CO₂가 ${LEVELS.co2.safe[1]} kPa를 넘었습니다. 콘크리트는 전력 없이 CO₂를 없앱니다. 작물에 CO₂가 부족할 때만 밀봉하세요.`;
  }
  if (cause === 'co2') return `평균 제거기 설정은 ${pct(history.average('scrubber'))}였습니다. CO₂가 ${LEVELS.co2.safe[1]} kPa를 넘으면 바로 높이고 내려가면 다시 낮추세요.`;
  if (cause === 'cold') return '난방에 필요한 전력이 끊겼습니다. 한파나 폭풍 예보가 나오면 재배등을 낮춰 배터리를 채우세요.';
  if (cause === 'thirst') return `평균 전기분해 설정은 ${pct(history.average('electrolysis'))}였고 물을 소비했습니다. 작물이 산소를 더 만들게 하세요.`;
  if (cause === 'decompression') return '공기가 새어 나갔습니다. 운석은 예고 없이 떨어집니다. 다른 작업보다 먼저 구멍을 막으세요.';
  if (cause === 'fire') return `산소가 최고 ${number(Math.max(...history.samples.map((x) => x.o2Percent)), 1)}%에 달했습니다. 산소가 많을수록 불이 나기 쉽습니다. ${LEVELS.o2Percent.safe[1]}%를 넘기 전에 전기분해를 낮추세요.`;
  if (starvedOfCO2 > sols * 0.15) return carbon + carbonFix;
  if (dead.length > 0) return `대원 ${number(dead.length)}명을 잃었습니다. 산소가 ${number(lowest(history, 'o2'), 1)} kPa까지 떨어졌습니다. ${LEVELS.o2.safe[0]} kPa 이상으로 유지하세요.`;
  const thinner = (100 * s.crew.reduce((sum, c) => sum + 1 - c.massKg / c.startMassKg, 0)) / s.crew.length;
  if (thinner > 10) return `모두 생존했지만 1솔당 ${number(history.average('ration'))} kcal를 먹어 체중이 ${number(thinner)}% 줄었습니다. 배터리가 충분할 때 재배등을 높여 식량을 늘리세요.`;
  if (soil > crew && compost > 0.1) return `토양은 대원의 ${number(soil / Math.max(1, crew), 1)}배에 달하는 산소를 썼습니다. 퇴비는 평균 ${pct(compost)}였습니다. 퇴비를 줄이면 전기분해를 낮추고 재배등에 전력을 더 쓸 수 있습니다.`;
  return `산소는 최저 ${number(lowest(history, 'o2'), 1)} kPa였습니다. ${LEVELS.o2.safe[0]} kPa보다 높았다면 남는 전력을 식량 생산에 돌릴 수 있었습니다.`;
};

const deaths = (s: Snapshot, sim: Simulation): HTMLElement => {
  const list = h('ul', 'fates');
  for (const c of s.crew) {
    const change = (100 * (c.massKg - c.startMassKg)) / c.startMassKg;
    const fate = c.alive
      ? `생존. ${Math.round(change) === 0 ? '시작할 때와 몸무게가 같습니다.' : `시작할 때보다 체중 ${number(Math.abs(change))}% ${change < 0 ? '감소' : '증가'}.`}`
      : `${number(Math.floor(c.diedSol ?? s.sol))}솔에 사망${c.ailment === null ? '.' : `: ${CAUSES[c.ailment].past}.`}`;
    const item = h('li', '', h('b', '', c.name), h('span', '', fate));
    item.dataset['alive'] = String(c.alive);
    list.append(item);
  }
  const key = sim.log.filter((e) => e.tone !== 'info').slice(-40);
  const log = h('ol', 'full-log', ...key.map((e) => h('li', '', h('span', 'log-sol', `${number(Math.floor(e.sol))}솔`), e.text)));
  return h('div', '', list, h('details', '', h('summary', '', '솔별 주요 기록'), log));
};

const comparison = (s: Snapshot, history: History): HTMLElement => {
  const mass = s.crew.reduce((sum, c) => sum + (100 * (c.startMassKg - c.massKg)) / c.startMassKg, 0) / s.crew.length;
  const share = (sinks: Record<string, number>, key: string): number => {
    const out = Object.values(sinks).reduce((sum, v) => sum + Math.max(0, -v), 0);
    return out > 0 ? (100 * Math.max(0, -(sinks[key] ?? 0))) / out : 0;
  };
  const releases = history.jobs.filter((j) => j.id === 'releaseO2').length;
  const rows: [string, string, string][] = [
    ['밀폐 기간', `${number(Math.floor(s.sol))}솔`, '1991년 9월부터 2년'],
    ['참가 인원', `${s.crew.length}명 중 ${s.crew.filter((c) => c.alive).length}명 생존`, '8명 모두 생존'],
    ['최저 산소 비율', `${number(lowest(history, 'o2Percent'), 1)}%`, '16개월 뒤 14.5%'],
    ['체중 감소', mass < 0 ? '평균 감소 없음' : `평균 ${number(mass)}%`, '평균 약 15%'],
    ['추가 공급한 산소', releases === 0 ? '예비 산소 사용 없음' : `예비 산소 ${releases}회 방출`, '1993년 1월과 8월에 주입'],
    ['콘크리트에 흡수된 CO₂', `${number(share(s.totals.co2, 'concrete'))}% (대기에서 빠져나간 CO₂ 기준)`, '산소 감소 원인을 가릴 정도'],
  ];
  const head = h('tr', '', h('th', '', ''), h('th', '', '당신의 돔'), h('th', '', '바이오스피어 2'));
  const body = h('tbody', '', ...rows.map(([a, b, c]) => h('tr', '', h('th', '', a), h('td', '', b), h('td', '', c))));
  return h(
    'div',
    '',
    h('table', 'compare', h('thead', '', head), body),
    h('p', 'fine', '출처: ', link('Severinghaus 1994', 'https://doi.org/10.1029/94EO00285'), ', ', link('Weyer 2000', 'https://simoc.space/wp-content/uploads/2018/09/BIOSPHERE2_Energy_metabolism.pdf'), ', ', link('위키백과의 바이오스피어 2', 'https://en.wikipedia.org/wiki/Biosphere_2'), '.'),
  );
};

const lostTo = (s: Snapshot): string => {
  const alive = s.crew.filter((c) => c.alive).length;
  if (s.status === 'won') return alive === s.crew.length ? '구조선이 착륙했습니다. 네 명 모두 돔에서 나왔습니다.' : `구조선이 착륙했습니다. ${s.crew.length}명 중 ${alive}명이 돔을 나왔습니다.`;
  const cause = s.result?.cause ?? null;
  return `${number(Math.floor(s.sol))}솔에 모두 사망했습니다. 구조까지 ${SOLS_TO_RESCUE - Math.floor(s.sol)}솔이 남았습니다.${cause === null ? '' : ` 주된 원인: ${CAUSES[cause].past}.`}`;
};

export const reportSheet = (sim: Simulation, history: History, seed: number, onNew: () => void, onSame: () => void, onHow: () => void): HTMLElement => {
  const s = sim.snapshot;
  if (s.result === null) throw new Error(`The run ended as "${s.status}" but the simulation gave no result`);
  const copy = button('quiet', '이 돔의 링크 복사', () => {
    navigator.clipboard.writeText(location.href).then(
      () => (copy.textContent = '링크를 복사했습니다'),
      () => (copy.textContent = '자동 복사가 차단됐습니다. 주소창에서 복사하세요.'),
    );
  });
  const actions = (): HTMLElement => h('div', 'report-actions', button('primary', '다시 도전', onNew), button('second', '같은 돔 다시 하기', onSame));
  const el = sheet(
    '임무 결과',
    null,
    h(
      'div',
      'report-top',
      h('div', '', h('h1', '', s.result.title), h('p', 'verdict', lostTo(s)), h('p', 'tip', h('b', '', '다음 도전: '), tipFor(s, history))),
      h('div', 'report-side', h('p', 'score', h('b', '', number(s.result.score)), ' / 1,000점'), actions(), copy, h('p', 'fine', `돔 ${seed} · 다시 도전하면 다른 이벤트가 일어납니다.`)),
    ),
    h('h2', '', '대원'),
    deaths(s, sim),
    h('h2', '', '시간에 따른 공기 변화'),
    airChart(history, s.sol),
    h('h2', '', '물질 흐름 합계'),
    h('div', 'totals-pair', totalsTable('산소', s.totals.o2, s.totals.o2.fire === 0 ? O2_ROWS : [...O2_ROWS, ['fire', '화재']]), totalsTable('이산화탄소', s.totals.co2, s.totals.co2.fire === 0 ? CO2_ROWS : [...CO2_ROWS, ['fire', '화재']])),
    h('h2', '', '게임과 실제 실험 비교'),
    comparison(s, history),
    h('div', 'report-end', actions(), button('quiet', '작동 원리', onHow)),
  );
  el.classList.add('report');
  el.dataset['outcome'] = s.status;
  return el;
};
