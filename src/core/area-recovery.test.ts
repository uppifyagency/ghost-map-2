// An area search left alone: a failed save, a Google block across a worker restart, a network that is down.
import { IDBObjectStore } from 'fake-indexeddb';
import { afterEach, expect, it } from 'vitest';
import type { RunId, RunView } from '../contract';
import { primaryFor, runTruth } from '../ui/truth';
import { COOLDOWN_MS } from './gate';
import { Harness, area, boot, refusal, start } from './test-kit';

async function view(h: Harness, id: RunId): Promise<RunView> {
  const r = await h.live().commands.handle({ type: 'snapshot' });
  if (!r.ok) throw new Error(r.error.message);
  const rv = r.value.runs.find((x) => x.run.id === id);
  if (rv === undefined) throw new Error('no run');
  return rv;
}

/** Answers every open request with `answer`, then lets `ms` pass. */
async function serve(h: Harness, answer: Parameters<Harness['wire']['open'][number]['settle']>[0], ms: number): Promise<void> {
  for (const c of [...h.wire.open]) c.settle(answer);
  await h.settle();
  await h.time.advance(ms);
  await h.settle();
}

/** How long after `t` the next request leaves, given that `n` had left before. Null if none in ten minutes. */
async function nextRequestAfter(h: Harness, n: number, t: number): Promise<number | null> {
  while (h.wire.started.length === n && h.time.now() - t < 600_000) {
    await h.time.advance(500);
    await h.settle();
  }
  return h.wire.started.length === n ? null : h.time.now() - t;
}

const realPut = IDBObjectStore.prototype.put;
afterEach(() => {
  IDBObjectStore.prototype.put = realPut;
});

it('a save that fails puts the search back in the queue, and the run finishes on its own', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  let failures = 0;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    if (this.name === 'places' && failures === 0) {
      failures++;
      throw new DOMException('disk full', 'QuotaExceededError');
    }
    return realPut.apply(this, args);
  };
  const id = await start(h, area(['x'], 3));
  for (let i = 0; i < 600 && (await view(h, id)).run.status === 'running'; i++) await serve(h, { ok: true, next: null }, 1_000);
  const rv = await view(h, id);
  expect(failures).toBe(1);
  expect(rv.run.status).toBe('done');
  expect(rv.missingCells).toEqual([]);
});

it('a save that always fails stops asking Google after three tries and leaves the search to be retried', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    if (this.name === 'places') throw new DOMException('disk full', 'QuotaExceededError');
    return realPut.apply(this, args);
  };
  const id = await start(h, area(['x'], 1));
  for (let i = 0; i < 600 && (await view(h, id)).run.status === 'running'; i++) await serve(h, { ok: true, next: null }, 1_000);
  const rv = await view(h, id);
  expect(rv.run.status).toBe('done');
  expect(rv.missingCells.length).toBeGreaterThan(0);
  expect(h.wire.started.length).toBe(3 * rv.missingCells.length);
});

it('after a consent page and a worker restart, Resume still waits out the cooldown', async () => {
  const h = new Harness();
  await boot(h, 1500, 1);
  const id = await start(h, area(['x'], 40));
  await serve(h, refusal('consent'), 0);
  const blockedAt = h.time.now();
  expect((await view(h, id)).run.status).toBe('paused');
  await h.time.advance(5_000);
  h.kill();
  await h.wake();
  const n = h.wire.started.length;
  const r = await h.live().commands.handle({ type: 'resume-run', runId: id });
  expect(r.ok).toBe(true);
  const after = await nextRequestAfter(h, n, blockedAt);
  expect(after).not.toBeNull();
  expect(after).toBeGreaterThanOrEqual(COOLDOWN_MS);
});

it.each([0, 1_000, 10_000])('a worker killed %i ms after Google limits requests does not ask again before the cooldown ends', async (delay) => {
  const h = new Harness();
  await boot(h, 1500, 1);
  await start(h, area(['x'], 40));
  for (let i = 0; i < 2; i++) await serve(h, refusal('rate_limited', 1_000), 4_000);
  for (const c of [...h.wire.open]) c.settle(refusal('rate_limited', 1_000));
  await h.settle();
  const trippedAt = h.time.now();
  await h.time.advance(delay);
  await h.settle();
  const n = h.wire.started.length;
  h.kill();
  await h.wake();
  const after = await nextRequestAfter(h, n, trippedAt);
  expect(after).not.toBeNull();
  expect(after).toBeGreaterThanOrEqual(COOLDOWN_MS);
});

it('without network the panel says so while the run keeps trying, and stops saying it once Google answers', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const id = await start(h, area(['x'], 20));
  for (let i = 0; i < 40; i++) await serve(h, refusal('network'), 5_000);
  const offline = await view(h, id);
  expect(offline.run.status).toBe('running');
  expect(offline.held?.outcome).toBe('network');
  expect(offline.held?.until ?? 0).toBeGreaterThan(h.time.now());
  expect(runTruth(offline).tag).toBe('waiting');
  const snap = await h.live().commands.handle({ type: 'snapshot' });
  if (!snap.ok) throw new Error(snap.error.message);
  expect(primaryFor(snap.value, h.time.now()).label).toBe('Pause');

  for (let i = 0; i < 300 && h.wire.open.length === 0; i++) {
    await h.time.advance(1_000);
    await h.settle();
  }
  await serve(h, { ok: true, next: null }, 0);
  const back = await view(h, id);
  expect(back.held ?? null).toBeNull();
  expect(runTruth(back).tag === 'working' || runTruth(back).tag === 'finished').toBe(true);
});
