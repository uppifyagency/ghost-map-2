// retry-missing-cells, open-maps-tab, watch-state, RunView.cells and etaMs, the
// `forbidden` outcome and the restore times, as a caller of the core sees them.
import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, reviewId, type KindHandler, type PlaceKey, type RunView, type Snapshot } from '../contract';
import { Harness, area, boot, refusal, start, testHandlers } from './test-kit';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

async function snapshot(h: Harness): Promise<Snapshot> {
  const r = await h.live().commands.handle({ type: 'snapshot' });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

async function view(h: Harness, runId: string): Promise<RunView> {
  const v = (await snapshot(h)).runs.find((r) => r.run.id === runId);
  if (v === undefined) throw new Error(`no run ${runId}`);
  return v;
}

/** Answers every open request with `answer` until nothing is open. */
async function drain(h: Harness, answer: Parameters<Harness['wire']['open'][number]['settle']>[0]): Promise<void> {
  for (let i = 0; i < 100 && h.wire.open.length > 0; i++) {
    for (const call of [...h.wire.open]) call.settle(answer);
    await h.settle();
    await h.time.advance(0);
    await h.settle();
  }
}

describe('retry-missing-cells', () => {
  it('requeues the failed and unvisited cells of a stopped area run and finishes them', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h, area(['pizza', 'bar']));
    const total = (await view(h, runId)).cells.length;
    expect(total).toBeGreaterThanOrEqual(2);
    h.wire.open[0]?.settle(refusal('parse_error'));
    await h.settle();
    expect(await h.live().commands.handle({ type: 'stop-run', runId })).toEqual({ ok: true, value: { status: 'stopped' } });
    const before = await view(h, runId);
    expect(before.cells.filter((c) => c.state === 'failed').map((c) => c.outcome)).toEqual(['parse_error']);
    expect(before.missingCells.length).toBe(total);

    const r = await h.live().commands.handle({ type: 'retry-missing-cells', runId });
    expect(r).toEqual({ ok: true, value: { requeued: total } });
    expect((await view(h, runId)).run.status).toBe('running');
    await h.time.advance(0);
    await h.settle();
    await drain(h, { ok: true, next: null });

    const after = await view(h, runId);
    expect(after.run.status).toBe('done');
    expect(after.missingCells).toEqual([]);
    expect(after.cells.every((c) => c.state === 'done')).toBe(true);
    expect(after.coveragePct).toBeGreaterThan(0);
  });

  it('refuses a run that is not an area run, and requeues nothing on a finished one', async () => {
    const h = new Harness();
    await boot(h);
    const manual = await start(h, { kind: 'manual' });
    expect(await h.live().commands.handle({ type: 'retry-missing-cells', runId: manual })).toMatchObject({ ok: false, error: { code: 'invalid' } });
    const runId = await start(h, area());
    await drain(h, { ok: true, next: null });
    expect((await view(h, runId)).run.status).toBe('done');
    expect(await h.live().commands.handle({ type: 'retry-missing-cells', runId })).toEqual({ ok: true, value: { requeued: 0 } });
    expect((await view(h, runId)).run.status).toBe('done');
  });

  it('refuses while another area run is active', async () => {
    const h = new Harness();
    await boot(h);
    const first = await start(h, area());
    await h.live().commands.handle({ type: 'stop-run', runId: first });
    await start(h, area(['bar']));
    expect(await h.live().commands.handle({ type: 'retry-missing-cells', runId: first })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});

describe('open-maps-tab and watch-state', () => {
  it('open-maps-tab calls the injected function', async () => {
    const h = new Harness();
    await boot(h);
    expect(await h.live().commands.handle({ type: 'open-maps-tab' })).toEqual({ ok: true, value: { opened: true } });
    expect(h.mapsTabOpened).toBe(1);
  });

  it('watch-state answers the epoch and the running manual run, or null', async () => {
    const h = new Harness();
    await boot(h);
    expect(await h.live().commands.handle({ type: 'watch-state' })).toEqual({ ok: true, value: { epoch: 0, runId: null } });
    await start(h, area());
    const runId = await start(h, { kind: 'manual' });
    expect(await h.live().commands.handle({ type: 'watch-state' })).toEqual({ ok: true, value: { epoch: 0, runId } });
    await h.live().commands.handle({ type: 'pause-run', runId });
    expect(await h.live().commands.handle({ type: 'watch-state' })).toEqual({ ok: true, value: { epoch: 0, runId: null } });
    await h.live().commands.handle({ type: 'delete-all' });
    expect(await h.live().commands.handle({ type: 'watch-state' })).toEqual({ ok: true, value: { epoch: 1, runId: null } });
  });
});

describe('RunView.cells and etaMs', () => {
  it('lists every cell with its state, and estimates only after three finished jobs', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h, area(['a', 'b', 'c', 'd']));
    const first = await view(h, runId);
    expect(first.cells.filter((c) => c.state === 'working').length).toBe(1);
    expect(first.cells.filter((c) => c.state === 'waiting').length).toBe(first.cells.length - 1);
    expect(first.etaMs).toBeNull();

    const finishOne = async (ms: number): Promise<void> => {
      await h.time.advance(ms);
      h.wire.open[0]?.settle({ ok: true, next: null });
      await h.settle();
      await h.time.advance(0);
      await h.settle();
    };
    await finishOne(1_000);
    await finishOne(1_000);
    expect((await view(h, runId)).etaMs).toBeNull();
    await finishOne(1_000);
    const v = await view(h, runId);
    const remaining = v.cells.length - 3;
    expect(v.etaMs).toBe(1_000 * remaining);
    expect(v.cells.filter((c) => c.state === 'done').every((c) => c.yielded === 1 && c.outcome === 'ok')).toBe(true);
  });

  it('shows a blocked cell as retrying with its outcome, listed as missing, not done', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h, area());
    h.wire.open[0]?.settle(refusal('consent'));
    await h.settle();
    const v = await view(h, runId);
    expect(v.run.status).toBe('paused');
    const blocked = v.cells.filter((c) => c.outcome === 'consent');
    expect(blocked.map((c) => c.state)).toEqual(['retrying']);
    expect(v.missingCells.filter((c) => c.outcome === 'consent').length).toBe(1);
    expect(v.cells.some((c) => c.state === 'done')).toBe(false);
  });

  it('is empty for runs that are not area runs', async () => {
    const h = new Harness();
    await boot(h);
    const runId = await start(h, { kind: 'manual' });
    expect((await view(h, runId)).cells).toEqual([]);
  });
});

describe('forbidden', () => {
  it('fails the job as not retryable on the first answer', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h, area());
    h.wire.open[0]?.settle(refusal('forbidden'));
    await h.settle();
    const v = await view(h, runId);
    expect(v.cells.filter((c) => c.state === 'failed').map((c) => c.outcome)).toEqual(['forbidden']);
    expect(v.jobs.cell).toMatchObject({ failed: 1, retryable: 0 });
  });
});

describe('restore keeps the original times', () => {
  it('uses firstSeenAt, emailCheckedAt and fetchedAt from the backup when present', async () => {
    const h = new Harness();
    await boot(h);
    const text = JSON.stringify({
      places: [
        { key: key(1), source: 'maps', title: 'old', emailStatus: 'found', emails: ['a@b.it'], firstSeenAt: 111, emailCheckedAt: 222 },
        { key: key(2), source: 'maps', title: 'no times' },
      ],
      reviews: [
        { placeKey: key(1), reviewId: reviewId('r1'), rating: 5, text: 't', language: null, publishedAt: 50, editedAt: null, ownerReply: null, author: null, fetchedAt: 333 },
        { placeKey: key(1), reviewId: reviewId('r2'), rating: 4, text: 't', language: null, publishedAt: 40, editedAt: null, ownerReply: null, author: null },
      ],
    });
    const r = await h.live().commands.handle({ type: 'restore-backup', fileName: 'b.jsonl', text });
    expect(r.ok).toBe(true);
    await h.settle();
    const rows = await h.live().ledger.snapshotRows(0);
    const now = h.time.now();
    expect(rows.places.find((p) => p.key === key(1))).toMatchObject({ firstSeenAt: 111, emailCheckedAt: 222, emailStatus: 'found' });
    expect(rows.places.find((p) => p.key === key(2))).toMatchObject({ firstSeenAt: now, emailCheckedAt: null });
    const reviews = [];
    for await (const rv of h.live().ledger.reviews()) reviews.push(rv);
    expect(reviews.map((rv) => [rv.reviewId, rv.fetchedAt])).toEqual([
      ['r1', 333],
      ['r2', now],
    ]);
  });
});

describe('a wall on a business site', () => {
  /** Asks the site once and passes the gate's answer through, as the email handler does with a challenge. */
  const siteHandler: KindHandler<'site-email'> = {
    kind: 'site-email',
    run: async (job, ctx) => {
      const r = await ctx.gate.site({ url: job.input.website, signal: ctx.signal, deadlineAt: ctx.now() + 10_000 });
      const outcome = r.ok ? 'ok' : r.outcome;
      return { outcome, places: [], reviews: [], spawn: [], events: [], next: r.ok ? { tag: 'done' } : { tag: 'fail', retryable: true } };
    },
  };

  it('fails that site and lets the email run finish, instead of pausing it', async () => {
    const h = new Harness(testHandlers({ 'site-email': siteHandler }));
    await boot(h);
    const manual = await start(h, { kind: 'manual' });
    const places = Array.from({ length: 6 }, (_, i) => ({ key: key(100 + i), source: 'maps' as const, title: `s${i}`, website: `https://s${i}.it` }));
    expect(await h.live().commands.handle({ type: 'sightings', epoch: await h.epoch(), runId: manual, places })).toMatchObject({ ok: true });
    await h.live().commands.handle({ type: 'stop-run', runId: manual });
    const runId = await start(h, { kind: 'email', scope: 'pending' });
    for (let i = 0; i < 20 && h.wire.open.length + (await view(h, runId)).jobs['site-email']!.pending > 0; i++) {
      for (const call of [...h.wire.open]) call.settle(refusal('captcha'));
      await h.settle();
      await h.time.advance(0);
      await h.settle();
    }
    const v = await view(h, runId);
    expect(v.run.status).toBe('done');
    expect(v.jobs['site-email']).toMatchObject({ failed: 6, retryable: 6 });
  });
});
