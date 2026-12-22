// Measures the balance of the game with four kinds of player. Prints one table.
// pnpm simulate [seeds] [--quick]   --quick skips the search for the best fixed dials
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { constant, DEFAULT_CONTROLS, expert, firstTimer, idle, play, randomControls, type Bot } from './bots';
import { createRandom } from '../src/sim/rng';
import type { Controls } from '../src/sim/types';

type Player = { kind: 'idle' | 'first' | 'expert' } | { kind: 'fixed'; controls: Controls; jobs: boolean; seal: boolean };
type Task = { id: number; player: Player; from: number; count: number };
type Ending = { won: boolean; cause: string | null; survivors: number; sol: number; score: number };

const make = (player: Player, seed: number): Bot => {
  if (player.kind === 'fixed') return constant(player.controls, player.jobs, player.seal);
  if (player.kind === 'idle') return idle;
  return player.kind === 'first' ? firstTimer(seed) : expert();
};

const run = ({ player, from, count }: Task): Ending[] =>
  Array.from({ length: count }, (_, i) => {
    const { snapshot } = play(from + i, make(player, from + i));
    if (snapshot.result === null) throw new Error(`Seed ${from + i} ended without a result`);
    return { won: snapshot.status === 'won', cause: snapshot.result.cause, survivors: snapshot.result.survivors, sol: snapshot.sol, score: snapshot.result.score };
  });

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const quick = args.includes('--quick');
  const seeds = Number(args.find((a) => a !== '--quick') ?? 1000);
  if (!Number.isInteger(seeds) || seeds < 1) throw new Error(`Number of seeds must be a whole number above 0, got "${args.join(' ')}"`);
  const started = Date.now();

  const workers = Array.from({ length: Math.max(1, availableParallelism() - 1) }, () => new Worker(new URL(import.meta.url)));
  const waiting = new Map<number, (endings: Ending[]) => void>();
  let nextId = 0;
  for (const worker of workers) {
    worker.on('message', ({ id, endings }: { id: number; endings: Ending[] }) => {
      waiting.get(id)?.(endings);
      waiting.delete(id);
    });
    worker.on('error', (error) => {
      throw error;
    });
  }
  const send = (player: Player, from: number, count: number): Promise<Ending[]> =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      workers[id % workers.length]?.postMessage({ id, player, from, count } satisfies Task);
    });
  const measure = async (player: Player, from: number, count: number): Promise<Ending[]> => {
    const parts: Promise<Ending[]>[] = [];
    for (let done = 0; done < count; done += 10) parts.push(send(player, from + done, Math.min(10, count - done)));
    return (await Promise.all(parts)).flat();
  };

  // The best dials that never move: random tries, then small changes to the best ones. Its seeds are not the scored ones.
  const search = async (seal: boolean): Promise<Controls> => {
    const random = createRandom(7);
    const rate = async (controls: Controls, count: number): Promise<{ controls: Controls; value: number }> => {
      const endings = await measure({ kind: 'fixed', controls, jobs: true, seal }, 100_000, count);
      return { controls, value: endings.reduce((sum, e) => sum + Number(e.won) + e.score / 1e4 + e.sol / 1e4, 0) / count };
    };
    const top = <T extends { value: number }>(list: T[]): T[] => list.sort((a, b) => b.value - a.value).slice(0, 20);
    const first = await Promise.all([DEFAULT_CONTROLS, ...Array.from({ length: 1000 }, () => randomControls(random))].map((c) => rate(c, 6)));
    let best = top(await Promise.all(top(first).map((b) => rate(b.controls, 60))));
    for (let round = 0; round < 30; round++) {
      const size = round < 15 ? 0.3 : 0.1;
      const tries = best.slice(0, 5).flatMap(({ controls }) =>
        [1, 2].map(() => {
          const next = { ...controls };
          for (const key of Object.keys(next) as (keyof Controls)[]) {
            if (random() < 0.5) continue;
            const by = (random() * 2 - 1) * size;
            next[key] = key === 'ration' ? Math.min(3200, Math.max(1000, next[key] + by * 2200)) : Math.min(1, Math.max(0, next[key] + by));
          }
          return next;
        }),
      );
      best = top([...best, ...(await Promise.all(tries.map((c) => rate(c, 60))))]);
    }
    const winner = best[0];
    if (winner === undefined) throw new Error('The search has no candidates');
    return winner.controls;
  };

  const show = (c: Controls): string =>
    `lamps ${c.lamps.toFixed(2)}, potatoes ${c.potatoShare.toFixed(2)}, scrubber ${c.scrubber.toFixed(2)}, electrolysis ${c.electrolysis.toFixed(2)}, ration ${c.ration.toFixed(0)}, compost ${c.compost.toFixed(2)}`;

  const rows: { name: string; target: string; ok: (rate: number) => boolean; player: Player }[] = [
    { name: 'Idle', target: '0%', ok: (r) => r === 0, player: { kind: 'idle' } },
  ];
  if (!quick) {
    for (const seal of [true, false]) {
      const controls = await search(seal);
      const name = `Fixed dials, concrete ${seal ? 'sealed' : 'bare'}`;
      console.log(`${name}, best found: ${show(controls)}`);
      rows.push({ name, target: 'under 15%', ok: (r) => r < 0.15, player: { kind: 'fixed', controls, jobs: true, seal } });
    }
  }
  rows.push({ name: 'Careful first-timer', target: '40 to 60%', ok: (r) => r >= 0.4 && r <= 0.6, player: { kind: 'first' } });
  rows.push({ name: 'Expert', target: 'above 90%', ok: (r) => r > 0.9, player: { kind: 'expert' } });

  console.log(`\n${seeds} domes each, seeds 1 to ${seeds}\n`);
  console.log(`${'Player'.padEnd(30)}${'Wins'.padStart(7)}  ${'Target'.padEnd(11)}${''.padEnd(6)}${'Alive'.padStart(5)}${'Sols'.padStart(6)}${'Score'.padStart(7)}  Causes of the losses`);
  for (const row of rows) {
    const endings = await measure(row.player, 1, seeds);
    const mean = (of: (e: Ending) => number): number => endings.reduce((sum, e) => sum + of(e), 0) / endings.length;
    const rate = mean((e) => Number(e.won));
    const causes = new Map<string, number>();
    for (const e of endings) if (!e.won) causes.set(e.cause ?? 'unknown', (causes.get(e.cause ?? 'unknown') ?? 0) + 1);
    const list = [...causes].sort((a, b) => b[1] - a[1]).map(([cause, n]) => `${cause} ${n}`).join(', ') || 'none';
    console.log(
      `${row.name.padEnd(30)}${`${(100 * rate).toFixed(1)}%`.padStart(7)}  ${row.target.padEnd(11)}${(row.ok(rate) ? 'met' : 'MISS').padEnd(6)}${mean((e) => e.survivors).toFixed(1).padStart(5)}${mean((e) => e.sol).toFixed(0).padStart(6)}${mean((e) => e.score).toFixed(0).padStart(7)}  ${list}`,
    );
  }
  console.log(`\n${((Date.now() - started) / 1000).toFixed(0)} s`);
  await Promise.all(workers.map((w) => w.terminate()));
};

if (isMainThread) await main();
else {
  const port = parentPort;
  if (port === null) throw new Error('A worker needs a parent');
  port.on('message', (task: Task) => port.postMessage({ id: task.id, endings: run(task) }));
}
