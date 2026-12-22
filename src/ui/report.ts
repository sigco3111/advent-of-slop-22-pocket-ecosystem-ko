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
  const carbon = `The crops were short of CO2 for ${number(starvedOfCO2)} sols while the concrete took ${number(s.concrete.absorbedKg)} kg of it. `;
  const carbonFix = history.average('scrubber') > 0.2 ? 'Run the scrubber lower, so that more CO2 stays for them.' : sealed === undefined ? 'Seal the concrete when this happens.' : 'More compost gives off more CO2, if the oxygen allows it.';

  if (cause === 'hypoxia') {
    const unused = reserve > 0 ? ` The reserve tank still had ${reserve === 1 ? 'one release' : `${reserve} releases`}: use them below ${LEVELS.o2.limit[0]} kPa.` : '';
    const used = soil > crew ? `The soil used ${number(soil)} kg of oxygen and the crew only ${number(crew)} kg. ` : '';
    if (used !== '' && compost > 0.1) return `${used}Compost averaged ${pct(compost)}. Start lower, and raise it only when the crops lack nutrients.${unused}`;
    return `${used}Electrolysis averaged ${pct(history.average('electrolysis'))}. Turn it up as soon as oxygen falls, and cut the lamps if the battery cannot carry both.${unused}`;
  }
  if (cause === 'starvation') {
    if (history.average('potatoShare') > 0.85) return `Potatoes filled ${pct(history.average('potatoShare'))} of the beds on average. They have almost no fat. Give soybeans a third of the beds.`;
    if (starvedOfCO2 > sols * 0.15) return carbon + carbonFix;
    return `Lamps averaged ${pct(history.average('lamps'))} and rations ${number(history.average('ration'), 0)} kcal. More light in the first 100 sols gives a larger store for the storms.`;
  }
  if (cause === 'co2') {
    if (history.flat !== null && history.flat.sols > 10) return `The machines were short of power for ${number(history.flat.sols)} sols, first on sol ${number(history.flat.since)}. A scrubber without power removes little CO2, whatever its dial says. Cut the lamps before the battery is flat.`;
    const high = history.samples.find((x) => x.co2 > LEVELS.co2.safe[1]);
    if (sealed !== undefined && high !== undefined && high.sol > sealed.sol && high.sol < sealed.sol + 60) return `CO2 passed ${LEVELS.co2.safe[1]} kPa on sol ${number(high.sol)}, after you began to seal the concrete on sol ${number(sealed.sol)}. Bare concrete removes CO2 for free. Seal it only when the crops run short.`;
  }
  if (cause === 'co2') return `The scrubber averaged ${pct(history.average('scrubber'))}. Turn it up as soon as CO2 passes ${LEVELS.co2.safe[1]} kPa, and down again once it falls.`;
  if (cause === 'cold') return 'The heating ran out of power. Cut the lamps when a cold snap or a storm is forecast, so that the battery is full when it hits.';
  if (cause === 'thirst') return `Electrolysis averaged ${pct(history.average('electrolysis'))} and it uses up water. Let the crops make more of the oxygen.`;
  if (cause === 'decompression') return 'The air leaked out. A meteorite comes without warning. Patch the hole at once, before any other job.';
  if (cause === 'fire') return `Oxygen reached ${number(Math.max(...history.samples.map((x) => x.o2Percent)), 1)}% of the air. The more there is, the likelier a fire. Turn electrolysis down before it passes ${LEVELS.o2Percent.safe[1]}%.`;
  if (starvedOfCO2 > sols * 0.15) return carbon + carbonFix;
  if (dead.length > 0) return `You lost ${number(dead.length)} of the crew. Oxygen fell as low as ${number(lowest(history, 'o2'), 1)} kPa; keep it above ${LEVELS.o2.safe[0]}.`;
  const thinner = (100 * s.crew.reduce((sum, c) => sum + 1 - c.massKg / c.startMassKg, 0)) / s.crew.length;
  if (thinner > 10) return `Everyone lived, but the crew lost ${number(thinner)}% of its weight on ${number(history.average('ration'))} kcal per sol. More lamp light while the battery is full would let you serve more.`;
  if (soil > crew && compost > 0.1) return `The soil used ${number(soil / Math.max(1, crew), 1)} times as much oxygen as the crew. Compost averaged ${pct(compost)}. With less of it, you need less electrolysis and have more power for the lamps.`;
  return `The lowest oxygen was ${number(lowest(history, 'o2'), 1)} kPa. Any margin above ${LEVELS.o2.safe[0]} is power you could have spent on food.`;
};

const deaths = (s: Snapshot, sim: Simulation): HTMLElement => {
  const list = h('ul', 'fates');
  for (const c of s.crew) {
    const change = (100 * (c.massKg - c.startMassKg)) / c.startMassKg;
    const fate = c.alive
      ? `Alive. ${Math.round(change) === 0 ? 'Same weight as at the start.' : `${number(Math.abs(change))}% ${change < 0 ? 'lighter' : 'heavier'} than at the start.`}`
      : `Died on sol ${number(Math.floor(c.diedSol ?? s.sol))}${c.ailment === null ? '.' : `: ${CAUSES[c.ailment].past}.`}`;
    const item = h('li', '', h('b', '', c.name), h('span', '', fate));
    item.dataset['alive'] = String(c.alive);
    list.append(item);
  }
  const key = sim.log.filter((e) => e.tone !== 'info').slice(-40);
  const log = h('ol', 'full-log', ...key.map((e) => h('li', '', h('span', 'log-sol', `Sol ${number(Math.floor(e.sol))}`), e.text)));
  return h('div', '', list, h('details', '', h('summary', '', 'What happened, sol by sol'), log));
};

const comparison = (s: Snapshot, history: History): HTMLElement => {
  const mass = s.crew.reduce((sum, c) => sum + (100 * (c.startMassKg - c.massKg)) / c.startMassKg, 0) / s.crew.length;
  const share = (sinks: Record<string, number>, key: string): number => {
    const out = Object.values(sinks).reduce((sum, v) => sum + Math.max(0, -v), 0);
    return out > 0 ? (100 * Math.max(0, -(sinks[key] ?? 0))) / out : 0;
  };
  const releases = history.jobs.filter((j) => j.id === 'releaseO2').length;
  const rows: [string, string, string][] = [
    ['Sealed for', `${number(Math.floor(s.sol))} sols`, 'Two years, from September 1991'],
    ['People inside', `${s.crew.length}, ${s.crew.filter((c) => c.alive).length} alive at the end`, '8, all alive at the end'],
    ['Lowest oxygen', `${number(lowest(history, 'o2Percent'), 1)}%`, '14.5%, after 16 months'],
    ['Weight lost', mass < 0 ? 'None on average' : `${number(mass)}% on average`, 'About 15% on average'],
    ['Oxygen brought in', releases === 0 ? 'None from the reserve' : `${releases} from the reserve`, 'Injected in January and August 1993'],
    ['CO2 lost to concrete', `${number(share(s.totals.co2, 'concrete'))}% of all CO2 that left the air`, 'Enough to hide the cause of the oxygen loss'],
  ];
  const head = h('tr', '', h('th', '', ''), h('th', '', 'Your dome'), h('th', '', 'Biosphere 2'));
  const body = h('tbody', '', ...rows.map(([a, b, c]) => h('tr', '', h('th', '', a), h('td', '', b), h('td', '', c))));
  return h(
    'div',
    '',
    h('table', 'compare', h('thead', '', head), body),
    h('p', 'fine', 'Sources: ', link('Severinghaus 1994', 'https://doi.org/10.1029/94EO00285'), ', ', link('Weyer 2000', 'https://simoc.space/wp-content/uploads/2018/09/BIOSPHERE2_Energy_metabolism.pdf'), ', ', link('Biosphere 2 on Wikipedia', 'https://en.wikipedia.org/wiki/Biosphere_2'), '.'),
  );
};

const lostTo = (s: Snapshot): string => {
  const alive = s.crew.filter((c) => c.alive).length;
  if (s.status === 'won') return alive === s.crew.length ? 'The ship landed. All four walked out.' : `The ship landed. ${alive} of ${s.crew.length} walked out.`;
  const cause = s.result?.cause ?? null;
  return `Nobody was left on sol ${number(Math.floor(s.sol))}, ${SOLS_TO_RESCUE - Math.floor(s.sol)} sols before the ship.${cause === null ? '' : ` Main cause: ${CAUSES[cause].past}.`}`;
};

export const reportSheet = (sim: Simulation, history: History, seed: number, onNew: () => void, onSame: () => void, onHow: () => void): HTMLElement => {
  const s = sim.snapshot;
  if (s.result === null) throw new Error(`The run ended as "${s.status}" but the simulation gave no result`);
  const copy = button('quiet', 'Copy link to this dome', () => {
    navigator.clipboard.writeText(location.href).then(
      () => (copy.textContent = 'Link copied'),
      () => (copy.textContent = 'Copying is blocked. Copy the address bar.'),
    );
  });
  const actions = (): HTMLElement => h('div', 'report-actions', button('primary', 'Try again', onNew), button('second', 'Same dome again', onSame));
  const el = sheet(
    'End of the run',
    null,
    h(
      'div',
      'report-top',
      h('div', '', h('h1', '', s.result.title), h('p', 'verdict', lostTo(s)), h('p', 'tip', h('b', '', 'Next time: '), tipFor(s, history))),
      h('div', 'report-side', h('p', 'score', h('b', '', number(s.result.score)), ' of 1,000 points'), actions(), copy, h('p', 'fine', `Dome ${seed}. "Try again" brings new events.`)),
    ),
    h('h2', '', 'The crew'),
    deaths(s, sim),
    h('h2', '', 'The air over time'),
    airChart(history, s.sol),
    h('h2', '', 'Where every kilogram went'),
    h('div', 'totals-pair', totalsTable('Oxygen', s.totals.o2, s.totals.o2.fire === 0 ? O2_ROWS : [...O2_ROWS, ['fire', 'Fire']]), totalsTable('Carbon dioxide', s.totals.co2, s.totals.co2.fire === 0 ? CO2_ROWS : [...CO2_ROWS, ['fire', 'Fire']])),
    h('h2', '', 'Your dome and the real one'),
    comparison(s, history),
    h('div', 'report-end', actions(), button('quiet', 'How it works', onHow)),
  );
  el.classList.add('report');
  el.dataset['outcome'] = s.status;
  return el;
};
