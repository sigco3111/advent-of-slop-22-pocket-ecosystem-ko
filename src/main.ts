import '@fontsource-variable/archivo/wdth.css';
import './ui/style.css';
import { createDomeScene } from './scene/index';
import { createSimulation } from './sim/index';
import { RUN_SECONDS, SOLS_TO_RESCUE, type DomeScene, type Simulation } from './sim/types';
import { h } from './ui/dom';
import { History } from './ui/history';
import { howSheet } from './ui/how';
import { Hud, type Speed } from './ui/hud';
import { messageCard, startCard } from './ui/overlays';
import { reportSheet } from './ui/report';

const SOLS_PER_SECOND = SOLS_TO_RESCUE / RUN_SECONDS;
const PANEL_SECONDS = 0.1; // the panels are redrawn ten times a second; the dome every frame
const REPORT_DELAY = { won: 7.5, lost: 2.5 }; // seconds to watch the dome before the report
const FIRST_RUN_KEY = 'pocket-ecosystem-played';

const app = document.querySelector<HTMLElement>('#app');
if (app === null) throw new Error('Missing #app in index.html');

// The seed is the number of the dome. It lives in the address, so that a dome can be shared.
const newSeed = (): number => (crypto.getRandomValues(new Uint32Array(1))[0] as number) % 1_000_000;
const readSeed = (): { seed: number; notice: string | null } => {
  const hash = location.hash.slice(1);
  if (hash === '') return { seed: newSeed(), notice: null };
  const match = /^dome=(\d{1,9})$/.exec(hash);
  if (match?.[1] !== undefined) return { seed: Number(match[1]), notice: null };
  const seed = newSeed();
  return { seed, notice: `The link names no dome: "${hash.slice(0, 40)}". This is a new one, number ${seed}.` };
};
const writeSeed = (seed: number): void => history.replaceState(null, '', `#dome=${seed}`);

// Hints are for the first run only. Without storage every visit counts as the first.
const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch (error) {
    console.warn('No local storage, so the hints will show again next time:', error);
    return null;
  }
};

let failed = false;
const fail = (title: string, text: string, error: unknown): void => {
  if (failed) return;
  failed = true;
  console.error(error);
  app.replaceChildren(messageCard(title, text, error instanceof Error ? error.message : String(error)));
};

const run = (scene: DomeScene, canvas: HTMLCanvasElement): void => {
  const first = readSeed();
  const store = storage();
  let seed = first.seed;
  let sim: Simulation = createSimulation(seed);
  let past = new History();
  let phase: 'start' | 'play' | 'ending' | 'report' = 'start';
  let paused = false;
  let pauseReason = '';
  let speed: Speed = 1;
  let hints = store?.getItem(FIRST_RUN_KEY) !== 'yes';
  let overlay: HTMLElement | null = null;
  let how: { el: HTMLElement; back: Element | null } | null = null;
  let sincePanels = 0;
  let ending = 0;

  const showState = (): void => hud.state({ paused, pauseReason, speed });
  const pause = (on: boolean, reason = ''): void => {
    if (phase !== 'play') return;
    paused = on;
    pauseReason = reason;
    if (!on) hud.closeHint();
    showState();
  };
  const togglePause = (): void => pause(!paused, 'Paused. You can still set the dials.');

  const hud = new Hud({
    setControls: (next) => {
      if (phase === 'play') sim.setControls(next);
    },
    act: (id) => {
      if (phase !== 'play') return;
      if (sim.act(id)) past.jobs.push({ id, sol: sim.snapshot.sol });
      hud.update(sim.snapshot, past);
    },
    togglePause,
    setSpeed: (next) => {
      speed = next;
      showState();
    },
    openHow: () => openHow(),
    hintRead: () => pause(false),
  });

  // Tells the scene which part of the window is free.
  const measure = (): void => {
    let { x, y, width, height } = hud.stage.getBoundingClientRect();
    if (phase === 'start' && overlay !== null) {
      const card = overlay.getBoundingClientRect();
      const beside = innerWidth - card.right > innerWidth * 0.45;
      x = beside ? card.right : 0;
      y = 30;
      width = beside ? innerWidth - card.right : innerWidth;
      height = beside ? innerHeight - 30 : card.top - 30;
    }
    if (width > 0 && height > 0) scene.setViewport({ x, y, width, height });
  };

  const setOverlay = (next: HTMLElement | null): void => {
    overlay?.remove();
    overlay = next;
    if (next !== null) app.append(next);
    app.dataset['phase'] = phase;
    hud.el.inert = phase !== 'play';
    measure();
  };

  const closeHow = (): void => {
    if (how === null) return;
    const { el, back } = how;
    how = null;
    el.remove();
    delete app.dataset['how'];
    hud.el.inert = phase !== 'play';
    if (overlay !== null) overlay.inert = false;
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  };
  const openHow = (): void => {
    if (how !== null) return;
    pause(true, 'Paused. You can still set the dials.');
    const back = document.activeElement;
    how = { el: howSheet(closeHow), back };
    app.append(how.el);
    app.dataset['how'] = 'open';
    hud.el.inert = true;
    if (overlay !== null) overlay.inert = true;
    how.el.focus({ preventScroll: true });
  };

  const load = (next: number): void => {
    seed = next;
    writeSeed(seed);
    sim = createSimulation(seed);
    past = new History();
    past.record(sim.snapshot);
    hud.reset();
    hud.update(sim.snapshot, past);
  };
  const play = (): void => {
    phase = 'play';
    paused = false;
    showState();
    setOverlay(null);
    hud.focus();
  };
  const showStart = (notice: string | null): void => {
    phase = 'start';
    setOverlay(startCard(seed, notice, play, openHow));
  };
  const showReport = (): void => {
    phase = 'report';
    store?.setItem(FIRST_RUN_KEY, 'yes');
    hints = false;
    const again = (next: number): void => {
      load(next);
      play();
    };
    const el = reportSheet(sim, past, seed, () => again(newSeed()), () => again(seed), openHow);
    setOverlay(el);
    el.focus({ preventScroll: true });
  };

  app.replaceChildren(canvas, hud.el);
  load(seed);
  showState();
  showStart(first.notice);

  new ResizeObserver(measure).observe(hud.stage);
  addEventListener('resize', measure);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !paused) pause(true, 'Paused while the tab was hidden.');
  });
  addEventListener('hashchange', () => {
    const next = readSeed();
    closeHow();
    load(next.seed);
    showStart(next.notice);
  });
  addEventListener('keydown', (event) => {
    if (event.code !== 'Space' || event.repeat || phase !== 'play' || how !== null) return;
    // A button that has the keyboard focus keeps its own Space.
    if (event.composedPath()[0] instanceof HTMLButtonElement || event.composedPath()[0] instanceof HTMLAnchorElement) return;
    event.preventDefault();
    togglePause();
  });

  let before = performance.now();
  const frame = (now: number): void => {
    if (failed) return;
    // After a long gap (a slow frame, a sleeping laptop) the game goes on from where it was; it does not jump ahead.
    const dt = Math.min(0.1, Math.max(0, (now - before) / 1000));
    before = now;
    const running = phase === 'play' && !paused;
    try {
      if (running) {
        sim.advance(dt * speed * SOLS_PER_SECOND);
        past.record(sim.snapshot);
        if (hints && sim.snapshot.status === 'running' && hud.hints(sim.snapshot, past, dt)) pause(true, 'Paused while you read. You can still set the dials.');
      }
      sincePanels += dt;
      if (sincePanels >= PANEL_SECONDS && phase !== 'start' && phase !== 'report') {
        sincePanels = 0;
        hud.update(sim.snapshot, past);
        hud.log(sim.log, sim.snapshot.sol);
      }
      if (running && sim.snapshot.status !== 'running') {
        phase = 'ending';
        ending = sim.snapshot.status === 'won' ? REPORT_DELAY.won : REPORT_DELAY.lost;
        hud.update(sim.snapshot, past);
        hud.el.inert = true;
      } else if (phase === 'ending' && (ending -= dt) <= 0) showReport();
      scene.update(sim.snapshot, dt, running);
    } catch (error) {
      fail('The dome stopped', 'Something in the page broke. Reload to start again. The error was:', error);
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

const canvas = h('canvas', 'dome');
canvas.setAttribute('role', 'img');
canvas.setAttribute('aria-label', 'The dome on Mars, with its crops and crew');
app.append(canvas);
let scene: DomeScene | null = null;
try {
  scene = createDomeScene(canvas);
} catch (error) {
  fail('This browser cannot draw the dome', 'The game needs WebGL. Turn on hardware acceleration, or try another browser. The error was:', error);
}
if (scene !== null) {
  try {
    run(scene, canvas);
  } catch (error) {
    fail('The dome could not be built', 'Something in the page broke. Reload to try again. The error was:', error);
  }
}
