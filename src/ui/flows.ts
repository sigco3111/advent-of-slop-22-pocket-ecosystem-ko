// One live balance: what adds to a stock, what takes from it, and the net. Signed bars from a shared zero line.
import { h, setAttr, setStyle, setText, signed } from './dom';

const STEPS = [1, 2, 3, 5, 8, 12, 20, 30, 50, 80, 120, 200, 300, 500, 800, 1200, 2000, 3000, 5000, 8000, 12000, 20000, 30000, 50000, 100000];

const stepFor = (value: number): number => {
  const step = STEPS.find((s) => s >= value);
  return step ?? value;
};

export class FlowBlock {
  readonly el: HTMLElement;
  private readonly net = h('b', 'flow-value');
  private readonly netBar = h('i', 'flow-bar net');
  private readonly say = h('p', 'flow-say');
  private readonly rows = new Map<string, { row: HTMLElement; label: HTMLElement; bar: HTMLElement; value: HTMLElement }>();
  private scale = 1;

  constructor(
    title: string,
    private readonly unit: string,
    private readonly keys: readonly (readonly [string, string])[],
    private readonly signWords: [string, string],
    cls = '',
  ) {
    const list = h('div', 'flow-rows');
    list.setAttribute('role', 'list');
    for (const [key, label] of keys) {
      const bar = h('i', 'flow-bar');
      const value = h('span', 'flow-value');
      const name = h('span', 'flow-label', label);
      const row = h('div', 'flow-row', name, h('span', 'flow-track', bar), value);
      row.setAttribute('role', 'listitem');
      list.append(row);
      this.rows.set(key, { row, label: name, bar, value });
    }
    const netRow = h('div', 'flow-row flow-net', h('span', 'flow-label', 'Net'), h('span', 'flow-track', this.netBar), this.net);
    netRow.setAttribute('role', 'listitem');
    list.append(netRow);
    this.el = h(
      'section',
      `flow ${cls}`,
      h('div', 'flow-head', h('h2', '', title), h('span', 'flow-unit', unit), h('span', 'flow-key', `Right: ${signWords[1].toLowerCase()}`)),
      h('div', 'flow-axis', h('span', '', signWords[0]), h('span', '', signWords[1])),
      list,
      this.say,
    );
    if (title === 'Power' || title === 'Food') this.say.hidden = true;
  }

  update(flows: Record<string, number>, sentence = ''): void {
    const values = this.keys.map(([key]) => {
      const v = flows[key];
      if (v === undefined || !Number.isFinite(v)) throw new Error(`Bad flow "${key}" (${this.unit}): ${v}`);
      return v;
    });
    const net = values.reduce((a, b) => a + b, 0);
    const largest = Math.max(...values.map(Math.abs), Math.abs(net), 0.5);
    // The scale grows at once and shrinks late, so that bars stay comparable from one moment to the next.
    if (largest > this.scale || largest < this.scale * 0.35) this.scale = stepFor(largest * 1.02);
    const digits = this.unit.startsWith('kg') ? 2 : 0;
    const worst = Math.min(...values);
    this.keys.forEach(([key], i) => {
      const v = values[i] as number;
      const parts = this.rows.get(key);
      if (parts === undefined) throw new Error(`No row for flow "${key}"`);
      this.drawBar(parts.bar, v);
      setText(parts.value, signed(v, digits));
      setAttr(parts.row, 'data-mark', v === worst && v < 0 ? 'worst' : Math.abs(v) < 0.5 * 10 ** -digits ? 'none' : null);
    });
    this.drawBar(this.netBar, net);
    setText(this.net, signed(net, digits));
    setText(this.say, sentence);
  }

  rename(key: string, label: string): void {
    const parts = this.rows.get(key);
    if (parts === undefined) throw new Error(`No row for flow "${key}"`);
    setText(parts.label, label);
  }

  private drawBar(bar: HTMLElement, v: number): void {
    setStyle(bar, 'transform', `scaleX(${(v / this.scale).toFixed(3)})`);
    setAttr(bar, 'data-sign', v < 0 ? 'out' : 'in');
  }
}

/** The same picture for a whole run, for the end report. Rows are sorted by size, sources first. */
export const totalsTable = (caption: string, flows: Record<string, number>, keys: readonly (readonly [string, string])[]): HTMLElement => {
  const rows = keys
    .map(([key, label]) => {
      const v = flows[key];
      if (v === undefined || !Number.isFinite(v)) throw new Error(`Bad lifetime total "${key}": ${v}`);
      return { label, v };
    })
    .sort((a, b) => b.v - a.v);
  const scale = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
  const net = rows.reduce((sum, r) => sum + r.v, 0);
  const table = h('div', 'flow-rows');
  for (const { label, v } of [...rows, { label: 'Net', v: net }]) {
    const bar = h('i', label === 'Net' ? 'flow-bar net' : 'flow-bar');
    bar.dataset['sign'] = v < 0 ? 'out' : 'in';
    bar.style.transform = `scaleX(${(v / scale).toFixed(4)})`;
    const row = h('div', label === 'Net' ? 'flow-row flow-net' : 'flow-row', h('span', 'flow-label', label), h('span', 'flow-track', bar), h('span', 'flow-value', signed(v)));
    table.append(row);
  }
  return h(
    'section',
    'flow totals',
    h('div', 'flow-head', h('h3', '', caption), h('span', 'flow-unit', 'kg over the whole run')),
    h('div', 'flow-axis', h('span', '', 'Taken from the air'), h('span', '', 'Added to the air')),
    table,
  );
};
