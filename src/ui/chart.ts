// O2 and CO2 over the run: two charts on one time axis, with the events marked across both.
import { LEVELS } from '../sim/levels';
import { EVENTS, o2Level } from './content';
import { h, number, svg } from './dom';
import type { History, Sample } from './history';

const PAD = { left: 40, right: 14 };
const PLOT = 120;
const LANE = 16;

const niceTicks = (lo: number, hi: number, count: number): number[] => {
  const raw = (hi - lo) / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * base).find((v) => v >= raw) ?? base * 10;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
};

const draw = (history: History, endSol: number, width: number): { el: SVGSVGElement; x: (sol: number) => number; cursor: SVGLineElement; dots: SVGCircleElement[]; ys: ((s: Sample) => number)[] } => {
  const data = history.samples;
  const last = Math.max(1, endSol);
  const inner = width - PAD.left - PAD.right;
  const x = (sol: number): number => PAD.left + (inner * sol) / last;

  // Event names go in the first lane where they do not touch the one before.
  const ends: number[] = [];
  const events = history.events.map((e) => {
    const from = x(e.hitSol);
    const size = EVENTS[e.id].short.length * 6.6 + 8;
    const at = Math.min(from, width - size);
    let lane = ends.findIndex((end) => end < at);
    if (lane === -1) lane = ends.length;
    ends[lane] = at + size;
    return { ...e, from, to: x(e.endSol ?? last), at, lane };
  });
  const top = ends.length * LANE + 6;
  const titled = 20;
  const y0 = [top + titled, top + titled * 2 + PLOT + 14];
  const height = (y0[1] as number) + PLOT + 24;
  const el = svg('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': 'Oxygen and CO2 over the run, with events' });

  for (const e of events) {
    el.append(
      svg('rect', { class: 'chart-event', x: e.from, y: top, width: Math.max(1.5, e.to - e.from), height: height - top - 22 }),
      svg('line', { class: 'chart-event-line', x1: e.from, x2: e.from, y1: e.lane * LANE + 4, y2: height - 22 }),
      svg('text', { class: 'chart-event-name', x: e.at + 4, y: e.lane * LANE + 12 }, EVENTS[e.id].short),
    );
  }

  const series = [
    { key: 'o2' as const, title: 'Oxygen in kPa. Blue band: safe.', floor: 10, safe: (s: Sample) => o2Level({ o2KPa: s.o2, pressureKPa: s.pressure }).safe },
    { key: 'co2' as const, title: 'CO2 in kPa. Blue band: safe.', floor: 0, safe: () => LEVELS.co2.safe },
  ];
  const ys: ((s: Sample) => number)[] = [];
  const dots: SVGCircleElement[] = [];
  series.forEach(({ key, title, floor, safe }, i) => {
    const y1 = y0[i] as number;
    const values = data.map((d) => d[key]);
    const lo = Math.min(floor, ...values);
    const hi = Math.max(key === 'o2' ? 24 : 1, ...values) * 1.04;
    const y = (v: number): number => y1 + PLOT - (PLOT * (v - lo)) / (hi - lo);
    ys.push((s) => y(s[key]));
    const edge = (d: Sample, end: 0 | 1): string => `${x(d.sol).toFixed(1)},${y(Math.min(hi, Math.max(lo, safe(d)[end]))).toFixed(1)}`;
    const band = [...data.map((d) => edge(d, 1)), ...data.toReversed().map((d) => edge(d, 0))].join(' ');
    el.append(
      svg('text', { class: 'chart-title', x: PAD.left, y: y1 - 7 }, title),
      svg('polygon', { class: 'chart-safe', points: band }),
    );
    const ticks = niceTicks(lo, hi, 4);
    const digits = ticks.some((t) => !Number.isInteger(t)) ? 1 : 0;
    for (const t of ticks) {
      el.append(
        svg('line', { class: 'chart-grid', x1: PAD.left, x2: width - PAD.right, y1: y(t), y2: y(t) }),
        svg('text', { class: 'chart-tick', x: PAD.left - 7, y: y(t) + 4, 'text-anchor': 'end' }, number(t, digits)),
      );
    }
    const points = data.map((d) => `${x(d.sol).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
    el.append(svg('polyline', { class: `chart-line ${key}`, points }));
    const dot = svg('circle', { class: `chart-dot ${key}`, r: 4.5, visibility: 'hidden' });
    dots.push(dot);
  });
  for (const t of niceTicks(0, last, width < 500 ? 4 : 8)) {
    el.append(svg('text', { class: 'chart-tick', x: x(t), y: height - 6, 'text-anchor': t === 0 ? 'start' : 'middle' }, t === 0 ? 'Sol 0' : number(t)));
  }
  const cursor = svg('line', { class: 'chart-cursor', y1: top, y2: height - 22, visibility: 'hidden' });
  el.append(cursor, ...dots);
  return { el, x, cursor, dots, ys };
};

export const airChart = (history: History, endSol: number): HTMLElement => {
  const tip = h('div', 'chart-tip');
  tip.hidden = true;
  const holder = h('div', 'chart', tip);
  holder.tabIndex = 0;
  holder.setAttribute('role', 'group');
  holder.setAttribute('aria-label', 'Chart of oxygen and CO2. Arrow keys read values.');
  let drawn: ReturnType<typeof draw> | null = null;
  let index = history.samples.length - 1;

  const point = (i: number): void => {
    const s = history.samples[i];
    if (drawn === null || s === undefined) return;
    index = i;
    const at = drawn.x(s.sol);
    drawn.cursor.setAttribute('x1', String(at));
    drawn.cursor.setAttribute('x2', String(at));
    drawn.cursor.setAttribute('visibility', 'visible');
    drawn.dots.forEach((dot, k) => {
      dot.setAttribute('cx', String(at));
      dot.setAttribute('cy', String(drawn?.ys[k]?.(s)));
      dot.setAttribute('visibility', 'visible');
    });
    const during = history.events.filter((e) => e.hitSol <= s.sol && (e.endSol ?? Infinity) >= s.sol).map((e) => EVENTS[e.id].label);
    tip.replaceChildren(h('b', '', `Sol ${number(Math.floor(s.sol))}`), h('span', '', `Oxygen ${number(s.o2, 1)} kPa`), h('span', '', `CO2 ${number(s.co2, 2)} kPa`), ...during.map((d) => h('span', 'chart-tip-event', d)));
    tip.hidden = false;
    const w = holder.clientWidth;
    tip.style.left = `${at > w - 160 ? at - 150 : at + 10}px`;
  };
  const leave = (): void => {
    tip.hidden = true;
    drawn?.cursor.setAttribute('visibility', 'hidden');
    drawn?.dots.forEach((d) => d.setAttribute('visibility', 'hidden'));
  };
  const follow = (event: PointerEvent): void => {
    if (drawn === null) return;
    const px = event.clientX - holder.getBoundingClientRect().left;
    let best = 0;
    history.samples.forEach((s, i) => {
      if (Math.abs((drawn?.x(s.sol) ?? 0) - px) < Math.abs((drawn?.x(history.samples[best]?.sol ?? 0) ?? 0) - px)) best = i;
    });
    point(best);
  };
  holder.addEventListener('pointermove', follow);
  holder.addEventListener('pointerdown', follow);
  holder.addEventListener('pointerleave', leave);
  holder.addEventListener('blur', leave);
  holder.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    point(Math.min(history.samples.length - 1, Math.max(0, index + (event.key === 'ArrowLeft' ? -5 : 5))));
  });
  let width = 0;
  new ResizeObserver(() => {
    const next = Math.floor(holder.clientWidth);
    if (next === width || next < 50) return;
    width = next;
    // Drawing changes the height, so it waits for the next frame.
    requestAnimationFrame(() => {
      drawn?.el.remove();
      drawn = draw(history, endSol, width);
      holder.prepend(drawn.el);
    });
  }).observe(holder);

  const every = Math.max(1, Math.round(history.samples.length / 12));
  const rows = history.samples.filter((_, i) => i % every === 0 || i === history.samples.length - 1);
  const table = h(
    'table',
    'params',
    h('thead', '', h('tr', '', h('th', '', 'Sol'), h('th', '', 'Oxygen, kPa'), h('th', '', 'CO2, kPa'), h('th', '', 'Food, sols'))),
    h('tbody', '', ...rows.map((s) => h('tr', '', h('td', '', number(Math.floor(s.sol))), h('td', '', number(s.o2, 1)), h('td', '', number(s.co2, 2)), h('td', '', number(s.food))))),
  );
  return h('div', '', holder, h('details', '', h('summary', '', 'The same as a table'), table));
};
