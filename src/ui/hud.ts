// The panels around the dome during play. Built once; update() writes only what changed.
import { SOLS_TO_RESCUE, type ActionId, type Controls, type LogEntry, type Snapshot } from '../sim/types';
import {
  CAUSES, CO2_ROWS, DIALS, EVENTS, FOOD_ROWS, HINTS, JOBS, JOB_ORDER, O2_ROWS, POWER_ROWS, READINGS,
  co2Sentence, cropLimit, shortCropLimit, withFire, judge, neededJobs, o2Sentence, type Hint, type HintTarget,
} from './content';
import { button, h, number, setAttr, setStyle, setText, svg } from './dom';
import { FlowBlock } from './flows';
import type { History } from './history';

export type Speed = 0.5 | 1 | 2;
export type HudActions = {
  setControls: (next: Partial<Controls>) => void;
  act: (id: ActionId) => void;
  togglePause: () => void;
  setSpeed: (speed: Speed) => void;
  openHow: () => void;
  /** The player has read a hint. */
  hintRead: () => void;
};
export type HudState = { paused: boolean; pauseReason: string; speed: Speed };

const TABS = [['balance', 'Balance'], ['dials', 'Dials'], ['jobs', 'Jobs'], ['crew', 'Crew']] as const;
type Tab = (typeof TABS)[number][0];
const TAB_TARGETS: Record<Tab, HintTarget[]> = {
  balance: ['o2Flows', 'co2Flows', 'power'],
  dials: DIALS.map((d) => d.id),
  jobs: ['jobs'],
  crew: ['crew'],
};
const HINT_GAP = 3; // seconds of play between two hints
const LOG_SOLS = 30;
const HOLD_SOLS = 17; // about 4 seconds: bad news keeps its place on a small screen this long
const BUSY = 'The crew is busy';

const arrow = (): SVGSVGElement =>
  svg('svg', { viewBox: '0 0 12 12', class: 'arrow', 'aria-hidden': 'true' }, svg('path', { d: 'M1 6h9M6.5 2.5 10 6l-3.5 3.5' }));

export class Hud {
  readonly el: HTMLElement;
  /** The free space for the dome. */
  readonly stage = h('div', 'stage');
  private readonly paint: ((s: Snapshot, history: History) => void)[] = [];
  private readonly targets = new Map<HintTarget, HTMLElement[]>();
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>();
  private readonly pauseButton: HTMLButtonElement;
  private readonly speedButtons = new Map<Speed, HTMLButtonElement>();
  private readonly pausedNote = h('div', 'paused-note');
  private readonly hintBox = h('div', 'hint');
  private readonly hintText = h('p');
  private readonly logBox = h('ol', 'log');
  private readonly live = h('div', 'sr-only');
  private readonly seenHints = new Set<string>();
  private hint: Hint | null = null;
  private hintPause = 0;
  private logShown = 0;

  constructor(private readonly on: HudActions) {
    this.live.setAttribute('aria-live', 'polite');
    this.pauseButton = button('pause', 'Pause', on.togglePause);
    const bar = this.bar();
    const left = h('div', 'left', this.vitals(), this.crew());
    const right = this.flows();
    const dock = h('div', 'dock', this.dials(), this.jobs());
    const tabs = this.tabs();
    this.hintBox.append(this.hintText, button('primary', 'Got it', this.on.hintRead));
    this.hintBox.hidden = true;
    this.pausedNote.hidden = true;
    this.stage.append(this.eventBanners(), h('div', 'stage-foot', this.pausedNote, this.hintBox, this.logBox));
    this.el = h('div', 'hud', bar, left, this.stage, right, tabs, dock, this.live);
    this.showTab('balance');
  }

  update(s: Snapshot, history: History): void {
    for (const paint of this.paint) paint(s, history);
  }

  reset(): void {
    this.closeHint();
    this.hintPause = 0.8;
    this.seenHints.clear();
    this.logShown = 0;
    this.logBox.replaceChildren();
    this.live.textContent = '';
  }

  state({ paused, pauseReason, speed }: HudState): void {
    setText(this.pauseButton, paused ? 'Resume' : 'Pause');
    setAttr(this.pauseButton, 'aria-pressed', String(paused));
    this.pausedNote.hidden = !paused;
    setText(this.pausedNote, pauseReason);
    for (const [value, el] of this.speedButtons) setAttr(el, 'aria-pressed', String(value === speed));
  }

  log(entries: readonly LogEntry[], sol: number): void {
    for (const entry of entries.slice(this.logShown)) {
      if (this.joinDeaths(entry)) continue;
      const item = h('li', '', h('span', 'log-sol', `Sol ${number(Math.floor(entry.sol))}`), entry.text);
      item.dataset['tone'] = entry.tone;
      item.dataset['sol'] = String(entry.sol);
      if (entry.death !== undefined) {
        item.dataset['cause'] = entry.death.cause;
        item.dataset['names'] = entry.death.name;
      }
      this.logBox.append(item);
      while (this.logBox.childElementCount > 3) this.logBox.firstElementChild?.remove();
      if (entry.tone !== 'info') this.live.textContent = entry.text;
    }
    this.logShown = entries.length;
    // Old news leaves the glass.
    const oldest = this.logBox.firstElementChild;
    if (oldest instanceof HTMLElement && sol - Number(oldest.dataset['sol']) > LOG_SOLS) oldest.remove();
    // The small layout shows one line: the latest death, else the latest bad news, else the latest news.
    const items = ([...this.logBox.children] as HTMLElement[]).reverse();
    const recent = items.filter((x) => sol - Number(x.dataset['sol']) <= HOLD_SOLS);
    const lead = recent.find((x) => x.dataset['cause'] !== undefined) ?? recent.find((x) => x.dataset['tone'] === 'bad') ?? items[0];
    for (const x of items) x.toggleAttribute('data-lead', x === lead);
  }

  /** Deaths from the same cause that come close together share a line. True when this one joined another. */
  private joinDeaths({ sol, death }: LogEntry): boolean {
    if (death === undefined) return false;
    const item = ([...this.logBox.children] as HTMLElement[]).find((x) => x.dataset['cause'] === death.cause && sol - Number(x.dataset['sol']) <= HOLD_SOLS);
    if (item === undefined) return false;
    const names = [...(item.dataset['names'] ?? '').split('|'), death.name];
    item.dataset['names'] = names.join('|');
    item.dataset['sol'] = String(sol);
    const text = `${names.slice(0, -1).join(', ')} and ${death.name} have died: ${CAUSES[death.cause].past}.`;
    item.replaceChildren(h('span', 'log-sol', `Sol ${number(Math.floor(sol))}`), text);
    this.logBox.append(item);
    this.live.textContent = text;
    return true;
  }

  focus(): void {
    this.pauseButton.focus({ preventScroll: true });
  }

  /** Contextual help for a first run. dt in real seconds of play. True when a new hint came up: the game then waits. */
  hints(s: Snapshot, history: History, dt: number): boolean {
    this.hintPause -= dt;
    if (this.hint !== null || this.hintPause > 0) return false;
    const next = HINTS.find((hint) => !this.seenHints.has(hint.id) && hint.when(s, (key) => history.slope(key)));
    if (next === undefined) return false;
    this.seenHints.add(next.id);
    this.hint = next;
    setText(this.hintText, next.text);
    this.hintBox.hidden = false;
    this.mark(next, true);
    this.live.textContent = next.text;
    return true;
  }

  closeHint(): void {
    if (this.hint !== null) this.mark(this.hint, false);
    this.hint = null;
    this.hintPause = HINT_GAP;
    this.hintBox.hidden = true;
  }

  private mark(hint: Hint, on: boolean): void {
    for (const target of hint.targets) for (const el of this.targets.get(target) ?? []) el.toggleAttribute('data-hinted', on);
  }

  private target(name: HintTarget, el: HTMLElement): void {
    this.targets.set(name, [...(this.targets.get(name) ?? []), el]);
  }

  private bar(): HTMLElement {
    const sol = h('b', 'sol-number', '0');
    const rest = h('span', 'sol-rest');
    const fill = h('i', 'progress-fill');
    const marks = h('span', 'progress-marks');
    const track = h('div', 'progress', fill, marks);
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', 'Sols until the rescue ship');
    track.setAttribute('aria-valuemax', String(SOLS_TO_RESCUE));
    let shown = 0;
    this.paint.push((s, history) => {
      const now = Math.min(SOLS_TO_RESCUE, Math.floor(s.sol));
      setText(sol, `Sol ${now}`);
      setText(rest, `Rescue in ${SOLS_TO_RESCUE - now}`);
      setAttr(track, 'aria-valuenow', String(now));
      setStyle(fill, 'transform', `scaleX(${(now / SOLS_TO_RESCUE).toFixed(3)})`);
      if (history.events.length === shown) return;
      shown = history.events.length;
      marks.replaceChildren(
        ...history.events.map((e) => {
          const mark = h('i', '');
          mark.title = `${EVENTS[e.id].label}, sol ${Math.round(e.hitSol)}`;
          mark.style.left = `${(100 * e.hitSol) / SOLS_TO_RESCUE}%`;
          return mark;
        }),
      );
    });
    const speeds = h('div', 'speeds');
    speeds.setAttribute('role', 'group');
    speeds.setAttribute('aria-label', 'Speed');
    for (const speed of [0.5, 1, 2] as const) {
      const el = button('', `${speed}x`, () => this.on.setSpeed(speed));
      this.speedButtons.set(speed, el);
      speeds.append(el);
    }
    return h('header', 'bar', h('div', 'sol', sol, rest), track, h('div', 'time', this.pauseButton, speeds, button('quiet how-link', 'How it works', this.on.openHow)));
  }

  private vitals(): HTMLElement {
    const list = h('div', 'vitals');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Vital readings');
    for (const r of READINGS) {
      const value = h('b', 'vital-value');
      const word = h('span', 'vital-word');
      const trend = arrow();
      const trendWord = h('span', 'sr-only');
      const marker = h('i', 'gauge-marker');
      const zone = h('i', 'gauge-safe');
      const [a, b] = r.range;
      const at = (v: number): number => (100 * (Math.min(b, Math.max(a, v)) - a)) / (b - a);
      const short = h('span', 'vital-short', r.short);
      short.setAttribute('aria-hidden', 'true');
      const row = h(
        'div',
        'vital',
        h('span', 'vital-label', r.label),
        short,
        h('span', 'vital-reading', value, h('span', 'vital-unit', r.unit), trend, trendWord),
        word,
        h('span', 'gauge', zone, marker),
      );
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', r.label);
      list.append(row);
      this.paint.push((s, history) => {
        const v = r.value(s);
        const level = r.level(s);
        const { tone, word: text } = judge(r, level, v);
        setStyle(zone, 'left', `${at(level.safe[0]).toFixed(1)}%`);
        setStyle(zone, 'right', `${(100 - at(level.safe[1])).toFixed(1)}%`);
        const slope = history.slope(r.id);
        const way = Math.abs(slope) < r.still ? 'steady' : slope > 0 ? 'rising' : 'falling';
        // Crops live on a few hundredths of a kPa of CO2, so small values get one more digit.
        setText(value, number(v, r.id === 'co2' && v < 0.1 ? 3 : r.digits));
        setText(word, text);
        setText(trendWord, way);
        setAttr(trend, 'data-way', way);
        setAttr(row, 'data-level', tone);
        setStyle(marker, 'transform', `translateX(${at(v).toFixed(1)}%)`);
      });
    }
    // The small layout has room for an eighth reading; the large one shows the crops under the crew.
    const health = h('b', 'vital-value');
    const limit = h('span', 'vital-word');
    const fill = h('i', 'gauge-marker');
    const crops = h('div', 'vital vital-crops', h('span', 'vital-short', 'Crops'), h('span', 'vital-reading', health, h('span', 'vital-unit', '%')), limit, h('span', 'gauge', fill));
    list.append(crops);
    this.paint.push((s) => {
      setText(health, number(100 * s.crops.health));
      setText(limit, shortCropLimit(s.crops.limitedBy));
      setStyle(fill, 'transform', `translateX(${(100 * s.crops.health).toFixed(1)}%)`);
      setAttr(crops, 'data-level', s.crops.health < 0.35 ? 'bad' : s.crops.health < 0.7 ? 'warn' : 'ok');
    });
    return list;
  }

  private crew(): HTMLElement {
    const list = h('div', 'crew-list');
    const box = h('section', 'crew', h('h2', '', 'Crew'), list);
    this.target('crew', box);
    const rows: { row: HTMLElement; name: HTMLElement; note: HTMLElement; mass: HTMLElement; fill: HTMLElement }[] = [];
    const crops = h('p', 'crops-line');
    box.append(crops);
    this.paint.push((s) => {
      s.crew.forEach((c, i) => {
        let parts = rows[i];
        if (parts === undefined) {
          parts = { row: h('div', 'member'), name: h('b'), note: h('span', 'member-note'), mass: h('span', 'member-mass'), fill: h('i') };
          parts.row.append(parts.name, parts.note, parts.mass, h('span', 'health', parts.fill));
          rows[i] = parts;
          list.append(parts.row);
        }
        const change = (100 * (c.massKg - c.startMassKg)) / c.startMassKg;
        setText(parts.name, c.name);
        setText(
          parts.note,
          !c.alive ? `Died, sol ${number(Math.floor(c.diedSol ?? s.sol))}${c.ailment === null ? '' : `: ${CAUSES[c.ailment].short}`}` : c.ailment !== null ? CAUSES[c.ailment].now : c.role,
        );
        setText(parts.mass, c.alive ? `${number(c.massKg)} kg${Math.round(change) === 0 ? '' : `, ${change > 0 ? '+' : ''}${number(change)}%`}` : '');
        setStyle(parts.fill, 'transform', `scaleX(${Math.max(0, c.health).toFixed(2)})`);
        const level = !c.alive ? 'dead' : c.health < 0.35 ? 'bad' : c.health < 0.7 || c.ailment !== null ? 'warn' : 'ok';
        setAttr(parts.row, 'data-level', level);
        setAttr(parts.row, 'aria-label', c.alive ? `${c.name}, ${c.role}, health ${number(100 * c.health)}%` : `${c.name}, dead`);
      });
      setText(crops, `Crops ${number(100 * s.crops.health)}% healthy, ${cropLimit(s.crops.limitedBy)}.`);
    });
    return box;
  }

  private flows(): HTMLElement {
    const air: [string, string] = ['Taken from the air', 'Added to the air'];
    const o2 = new FlowBlock('Oxygen', 'kg per sol', O2_ROWS, air, 'air');
    const co2 = new FlowBlock('Carbon dioxide', 'kg per sol', CO2_ROWS, air, 'air');
    const power = new FlowBlock('Power', 'kWh per sol', POWER_ROWS, ['Used', 'Made'], 'supply');
    const food = new FlowBlock('Food', 'kcal per sol', FOOD_ROWS, ['Gone', 'Grown'], 'supply');
    this.target('o2Flows', o2.el);
    this.target('co2Flows', co2.el);
    this.target('power', power.el);
    this.paint.push((s) => {
      const crops = s.o2Flows.fire < 0 ? 'Crops and fire' : 'Crops';
      o2.rename('crops', crops);
      co2.rename('crops', crops);
      o2.update(withFire(s.o2Flows), o2Sentence(s));
      co2.update(withFire(s.co2Flows), co2Sentence(s));
      power.update(s.power.flows);
      food.update(s.food.flows);
    });
    const box = h('div', 'flows');
    const pick = (view: 'air' | 'supply'): void => {
      box.dataset['view'] = view;
      airButton.setAttribute('aria-pressed', String(view === 'air'));
      supplyButton.setAttribute('aria-pressed', String(view === 'supply'));
    };
    const airButton = button('', 'Oxygen and CO2', () => pick('air'));
    const supplyButton = button('', 'Power and food', () => pick('supply'));
    box.append(h('div', 'flow-switch', airButton, supplyButton), o2.el, co2.el, power.el, food.el);
    pick('air');
    return box;
  }

  private dials(): HTMLElement {
    const box = h('div', 'dials');
    for (const dial of DIALS) {
      const input = h('input');
      input.type = 'range';
      input.min = String(dial.min);
      input.max = String(dial.max);
      input.step = String(dial.step);
      input.id = `dial-${dial.id}`;
      const label = h('label', '', dial.label);
      label.htmlFor = input.id;
      const value = h('b', 'dial-value');
      const effect = h('p', 'dial-effect');
      effect.id = `${input.id}-effect`;
      input.setAttribute('aria-describedby', effect.id);
      const show = (raw: number): void => {
        setText(value, dial.value(raw));
        setAttr(input, 'aria-valuetext', dial.value(raw));
        setStyle(input, '--fill', `${((100 * (raw - dial.min)) / (dial.max - dial.min)).toFixed(1)}%`);
      };
      let held = false;
      input.addEventListener('pointerdown', () => (held = true));
      for (const name of ['pointerup', 'pointercancel', 'blur'] as const) input.addEventListener(name, () => (held = false));
      input.addEventListener('input', () => {
        const raw = Number(input.value);
        this.on.setControls({ [dial.id]: raw * dial.scale });
        show(raw);
      });
      const el = h('div', 'dial', h('div', 'dial-head', label, value), input, effect);
      this.target(dial.id, el);
      box.append(el);
      let wrote = Number.NaN;
      this.paint.push((s) => {
        setText(effect, dial.effect(s));
        const raw = s.controls[dial.id] / dial.scale;
        if (held || raw === wrote) return;
        wrote = raw;
        input.value = String(raw);
        show(raw);
      });
    }
    return box;
  }

  private jobs(): HTMLElement {
    const list = h('div', 'job-list');
    const box = h('section', 'jobs', h('h2', '', 'Jobs, one at a time'), list);
    this.target('jobs', box);
    for (const id of JOB_ORDER) {
      const note = h('span', 'job-note');
      const fill = h('i', 'job-fill');
      const el = button('job', '', () => this.on.act(id));
      el.append(fill, h('b', '', JOBS[id].label), note);
      list.append(el);
      this.paint.push((s) => {
        const a = s.actions.find((x) => x.id === id);
        if (a === undefined) throw new Error(`The simulation has no job "${id}"`);
        const needed = neededJobs(s).has(id);
        const uses = id !== 'releaseO2' || a.usesLeft === null ? '' : ` ${a.usesLeft} left.`;
        const text = a.progress !== null ? `Working, ${number(100 * a.progress)}%` : a.available ? `${JOBS[id].does}.${uses}` : (a.reason ?? BUSY);
        setText(note, text);
        // aria-disabled rather than disabled: the button keeps its focus and the reason stays readable.
        setAttr(el, 'aria-disabled', String(!a.available));
        setAttr(el, 'data-state', a.progress !== null ? 'busy' : a.available ? (needed ? 'needed' : 'ready') : 'off');
        setStyle(fill, 'transform', `scaleX(${(a.progress ?? 0).toFixed(2)})`);
      });
    }
    return box;
  }

  private tabs(): HTMLElement {
    const nav = h('nav', 'tabs');
    nav.setAttribute('aria-label', 'Panels');
    for (const [id, label] of TABS) {
      const el = button('', label, () => this.showTab(id));
      this.tabButtons.set(id, el);
      nav.append(el);
      // In the small layout the target of a hint may be on another tab, so its button is marked too.
      for (const target of TAB_TARGETS[id]) this.target(target, el);
    }
    this.paint.push((s) => {
      const jobs = this.tabButtons.get('jobs');
      const crew = this.tabButtons.get('crew');
      if (jobs === undefined || crew === undefined) throw new Error('Missing tab');
      const needed = [...neededJobs(s)].filter((id) => s.actions.find((a) => a.id === id)?.available === true).length;
      setText(jobs, needed > 0 ? `Jobs (${needed})` : 'Jobs');
      setAttr(jobs, 'data-alert', needed > 0 ? '' : null);
      const alive = s.crew.filter((c) => c.alive).length;
      setText(crew, `Crew ${alive}/${s.crew.length}`);
      setAttr(crew, 'data-alert', s.crew.some((c) => c.alive && c.ailment !== null) || alive < s.crew.length ? '' : null);
    });
    return nav;
  }

  private showTab(tab: Tab): void {
    // The attribute drives the small layout only; the large one shows every panel.
    queueMicrotask(() => (this.el.dataset['tab'] = tab));
    for (const [id, el] of this.tabButtons) el.setAttribute('aria-pressed', String(id === tab));
  }

  private eventBanners(): HTMLElement {
    const box = h('div', 'events');
    const shown = new Map<string, { el: HTMLElement; title: HTMLElement; text: HTMLElement; count: HTMLElement; fill: HTMLElement; job: HTMLButtonElement | null; from: number }>();
    this.paint.push((s) => {
      const keys = new Set<string>();
      for (const e of s.events) {
        // One banner for two holes: the same job mends both.
        if (e.endSol === null && s.events.find((x) => x.id === e.id) !== e) continue;
        const info = EVENTS[e.id];
        const text = e.phase === 'warning' ? info.warning : info.active;
        if (text === null) throw new Error(`No forecast text for "${e.id}"`);
        const key = `${e.id}@${e.startSol}`;
        keys.add(key);
        let b = shown.get(key);
        if (b === undefined) {
          const jobId = info.job;
          const job = jobId === null ? null : button('event-job', JOBS[jobId].label, () => this.on.act(jobId));
          b = { el: h('div', 'event'), title: h('b'), text: h('p'), count: h('span', 'event-count'), fill: h('i', 'event-fill'), job, from: s.sol };
          b.el.append(h('div', 'event-head', b.title, b.count), b.text, ...(job === null ? [] : [job]), b.fill);
          shown.set(key, b);
          box.append(b.el);
        }
        const warning = e.phase === 'warning';
        const left = warning ? e.startSol - s.sol : e.endSol === null ? null : e.endSol - s.sol;
        const start = warning ? b.from : e.startSol;
        const whole = warning ? e.startSol - start : e.endSol === null ? 1 : e.endSol - start;
        setAttr(b.el, 'data-phase', e.phase);
        setText(b.title, info.label);
        setText(b.text, text);
        const sols = left === null ? 0 : Math.max(0, Math.ceil(left));
        const unit = sols === 1 ? 'sol' : 'sols';
        setText(b.count, left === null ? 'Until fixed' : warning ? `In ${sols} ${unit}` : `${sols} ${unit} left`);
        setStyle(b.fill, 'transform', `scaleX(${left === null || whole <= 0 ? 1 : Math.min(1, Math.max(0, left / whole)).toFixed(2)})`);
        if (b.job !== null) {
          const a = s.actions.find((x) => x.id === info.job);
          if (a === undefined || info.job === null) throw new Error(`The simulation has no job for "${e.id}"`);
          setAttr(b.job, 'aria-disabled', String(!a.available));
          setText(b.job, a.progress !== null ? `Working, ${number(100 * a.progress)}%` : a.available ? JOBS[info.job].label : (a.reason ?? BUSY));
        }
      }
      for (const [key, b] of shown) {
        if (keys.has(key)) continue;
        b.el.remove();
        shown.delete(key);
      }
    });
    return box;
  }
}
