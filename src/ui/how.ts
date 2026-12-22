// "How it works": the model in plain words, the papers, and the main numbers it runs on.
import { PARAMETERS, type Parameter } from '../sim/params';
import { button, h, link } from './dom';
import { sheet } from './overlays';

const PAPERS: [string, string, string][] = [
  [
    'Severinghaus and others, 1994. Oxygen loss in Biosphere 2. Eos 75.',
    'https://doi.org/10.1029/94EO00285',
    'Found where the oxygen went: soil microbes used it, and concrete hid the CO2 they gave off.',
  ],
  [
    'Walford and others, 2002. Calorie restriction in Biosphere 2. Journals of Gerontology A 57.',
    'https://doi.org/10.1093/gerona/57.6.b211',
    'What two years on short rations did to the bodies of the crew.',
  ],
  [
    'Broecker, 1996. The Biosphere and Me. GSA Today 6(7).',
    'https://www.geosociety.org/gsatoday/archive/6/7/pdf/i1052-5173-6-7-sci.pdf',
    'How fast the soil used oxygen and the concrete took CO2. The game starts from these rates and scales them.',
  ],
  [
    'NASA, 2022. Life Support Baseline Values and Assumptions Document.',
    'https://ntrs.nasa.gov/api/citations/20210024855/downloads/BVAD_2.15.22-final.pdf',
    'What a person breathes and burns, and what crops yield under lamps.',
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
  const heads = (sourced ? ['What', 'Value', 'Source'] : ['What', 'Value']).map((text) => {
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
    'How it works',
    onClose,
    h('h1', '', 'How it works'),
    h(
      'div',
      'prose',
      h('h2', '', 'The story behind it'),
      p('In 1991 eight people sealed themselves into Biosphere 2, a glass building in Arizona. Over 16 months the oxygen fell from 20.9% to 14.5%. Nobody could say why.'),
      p('The soil was rich in compost. Its microbes used oxygen faster than the plants made it. They should have left as much CO2 behind, but it was missing. Bare concrete had absorbed it. That hid the cause, and the plants could not turn that carbon back into oxygen.'),
      p('Your dome also has rich soil and bare concrete, but it is far smaller. Here a strong scrubber and the concrete can even leave the crops short of CO2, which did not happen in Biosphere 2. The other difference is that you can see every flow.'),
      h('h2', '', 'Air'),
      p('The dome keeps a mass balance. Each gas has a stock in kilograms. Every source and sink on screen adds to it or takes from it. Pressure follows from the amount of gas, the volume and the temperature.'),
      p('Crops take in CO2 and give off oxygen. People and soil microbes do the opposite. Electrolysis makes oxygen from water. The scrubber removes CO2. Concrete absorbs CO2 fast while it is fresh, and more slowly as a skin of limestone grows on it. Bare concrete is a free scrubber you cannot turn off. Sealing nearly stops it, and there is no way back.'),
      h('h2', '', 'Crops and food'),
      p('Growth depends on light, CO2, warmth, water and soil nutrients. Each one that falls short slows them further. New growth reaches the plate about 45 sols later. Potatoes yield more calories. Soybeans yield the protein and fat that nobody can go without.'),
      p('The crew eats what you serve. Eat less than the body burns, and weight goes first, then health.'),
      h('h2', '', 'Power'),
      p('Solar panels fill the battery. Lamps, heating, the scrubber and electrolysis drain it. Dust on the panels cuts the supply. When the battery is flat, every machine gets less than it asks for.'),
      h('h2', '', 'Events'),
      p('The number of the dome fixes its soil, its sunlight, when events come and how hard they hit. The same number is always the same dome, so you can share one and compare.'),
      h('h2', '', 'Papers'),
      h('ul', 'papers', ...PAPERS.map(([title, url, why]) => h('li', '', link(title, url), h('span', '', why)))),
    ),
    h('h2', '', 'Measured values'),
    p(`${measured.length} numbers taken from published sources.`),
    table(measured, true),
    h('h2', '', 'Values tuned for play'),
    p(`${tuned.length} numbers chosen so that a run is fair and fits in two minutes. Do not cite them. How fast harm builds up, how long events last and how long jobs take are also our own choices; they are in the source code.`),
    table(tuned, false),
    button('primary sheet-end', 'Close', onClose),
  );
};
