// "작동 원리": the model in plain words, the papers, and the main numbers it runs on.
import { PARAMETERS, type Parameter } from '../sim/params';
import { button, h, link } from './dom';
import { sheet } from './overlays';

const PAPERS: [string, string, string][] = [
  [
    'Severinghaus and others, 1994. Oxygen loss in Biosphere 2. Eos 75.',
    'https://doi.org/10.1029/94EO00285',
    '산소는 토양 미생물이 소비했고, 미생물이 내놓은 CO₂는 콘크리트에 흡수됐습니다.',
  ],
  [
    'Walford and others, 2002. Calorie restriction in Biosphere 2. Journals of Gerontology A 57.',
    'https://doi.org/10.1093/gerona/57.6.b211',
    '2년간 제한된 배급이 참가자의 몸에 미친 영향입니다.',
  ],
  [
    'Broecker, 1996. The Biosphere and Me. GSA Today 6(7).',
    'https://www.geosociety.org/gsatoday/archive/6/7/pdf/i1052-5173-6-7-sci.pdf',
    '토양의 산소 소비 속도와 콘크리트의 CO₂ 흡수 속도입니다. 게임은 이 값을 규모에 맞게 조정합니다.',
  ],
  [
    'NASA, 2022. Life Support Baseline Values and Assumptions Document.',
    'https://ntrs.nasa.gov/api/citations/20210024855/downloads/BVAD_2.15.22-final.pdf',
    '사람의 호흡과 에너지 소비, 조명 아래 작물의 수확량입니다.',
  ],
];

const show = (value: number): string => {
  if (!Number.isFinite(value)) throw new Error(`Bad value in PARAMETERS: ${value}`);
  return value.toLocaleString('en-US', { maximumFractionDigits: 8 }).replace('-', '\u2212');
};

const table = (rows: readonly Parameter[], sourced: boolean): HTMLElement => {
  const body = h('tbody');
  for (const p of rows) {
    const name = h('th', '', p.name);
    name.scope = 'row';
    if (p.note) name.append(h('span', 'param-note', p.note));
    const row = h('tr', '', name, h('td', 'param-value', `${show(p.value)} ${p.unit}`));
    if (sourced) {
      if (p.source === null) throw new Error(`Measured value without a source: "${p.name}"`);
      row.append(h('td', 'param-source', p.url === null ? p.source : link(p.source, p.url)));
    }
    body.append(row);
  }
  const heads = (sourced ? ['항목', '값', '출처'] : ['항목', '값']).map((text) => {
    const th = h('th', '', text);
    th.scope = 'col';
    return th;
  });
  return h('div', 'table-wrap', h('table', 'params', h('thead', '', h('tr', '', ...heads)), body));
};

export const howSheet = (onClose: () => void): HTMLElement => {
  const measured = PARAMETERS.filter((p) => !p.tuned);
  const tuned = PARAMETERS.filter((p) => p.tuned);
  const p = (text: string): HTMLElement => h('p', '', text);
  return sheet(
    '작동 원리',
    onClose,
    h('h1', '', '작동 원리'),
    h(
      'div',
      'prose',
      h('h2', '', '배경 이야기'),
      p('1991년 8명이 애리조나의 유리 건물 바이오스피어 2에 들어가 문을 밀폐했습니다. 16개월 동안 산소는 20.9%에서 14.5%로 떨어졌지만 원인을 알 수 없었습니다.'),
      p('퇴비가 풍부한 토양에서 미생물이 식물의 산소 생산보다 빠르게 산소를 썼습니다. 그만큼 CO₂가 남아야 했으나 콘크리트가 이를 흡수했습니다. 산소 감소의 원인이 가려졌고, 식물은 흡수된 탄소를 다시 광합성에 쓸 수 없었습니다.'),
      p('이 돔에도 비옥한 토양과 밀봉하지 않은 콘크리트가 있습니다. 규모가 더 작아 실제 실험과 달리 강한 제거기와 콘크리트가 작물의 CO₂까지 빼앗을 수 있습니다. 모든 흐름을 화면에서 볼 수 있다는 점도 다릅니다.'),
      h('h2', '', '공기'),
      p('돔은 질량수지를 계산합니다. 기체의 양을 kg으로 기록하고, 화면에 보이는 각 항목이 양을 늘리거나 줄입니다. 기압은 기체량, 부피, 온도에 따라 정해집니다.'),
      p('작물은 CO₂를 흡수하고 산소를 내놓으며, 사람과 토양 미생물은 반대로 작동합니다. 전기분해는 물에서 산소를 만들고 제거기는 CO₂를 빼냅니다. 콘크리트는 처음에는 CO₂를 빠르게 흡수하지만 표면에 탄산칼슘 층이 쌓이면 느려집니다. 밀봉 전에는 전력 없이 CO₂를 흡수하고, 밀봉하면 흡수가 거의 멈춥니다. 밀봉은 되돌릴 수 없습니다.'),
      h('h2', '', '작물과 식량'),
      p('작물 성장에는 빛, CO₂, 온기, 물, 토양 양분이 필요합니다. 부족한 항목이 많을수록 성장이 느려집니다. 새로 자란 작물을 먹기까지 약 45솔이 걸립니다. 감자는 열량을, 콩은 꼭 필요한 단백질과 지방을 제공합니다.'),
      p('대원은 정해진 배급량을 먹습니다. 섭취하는 열량이 쓰는 열량보다 적으면 몸무게가 먼저 줄고 건강이 뒤따라 악화됩니다.'),
      h('h2', '', '전력'),
      p('태양광 패널로 배터리를 충전합니다. 재배등, 난방, 제거기, 전기분해 장치가 전력을 씁니다. 패널에 쌓인 먼지는 발전량을 줄입니다. 배터리가 바닥나면 장비는 필요한 전력보다 적게 받습니다.'),
      h('h2', '', '이벤트'),
      p('돔 번호가 토양과 일조량, 이벤트의 시점과 강도를 정합니다. 번호가 같으면 같은 돔이므로 링크를 공유하거나 성적을 비교할 수 있습니다.'),
      h('h2', '', '참고 자료'),
      h('ul', 'papers', ...PAPERS.map(([title, url, why]) => h('li', '', link(title, url), h('span', '', why)))),
    ),
    h('h2', '', '문헌에서 가져온 값'),
    p(`공개된 문헌에서 가져온 값 ${measured.length}개입니다.`),
    table(measured, true),
    h('h2', '', '게임에 맞게 조정한 값'),
    p(`약 2분 동안 균형 있게 진행되도록 조정한 값 ${tuned.length}개입니다. 과학 자료로 인용하지 마세요. 피해 속도와 이벤트·작업 시간도 게임용 값으로, 소스 코드에서 확인할 수 있습니다. 아래 변수명과 세부 출처는 원문의 표기를 유지합니다.`),
    table(tuned, false),
    button('primary sheet-end', '닫기', onClose),
  );
};
