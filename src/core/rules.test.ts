// The six rules of docs/formal/Ledger/Ledger.tla, each with the worker killed at
// the worst moment and the dead instance's answer arriving late.
import { describe, expect, it } from 'vitest';
import type { JobInput, KindHandler } from '../contract';
import type { JobRow } from './ledger';
import { Harness, area, boot, cellHandler, finalKey, refusal, start, testHandlers } from './test-kit';

async function jobs(h: Harness): Promise<readonly JobRow[]> {
  return (await h.live().ledger.snapshotRows(0)).jobs;
}

async function places(h: Harness) {
  return (await h.live().ledger.snapshotRows(0)).places;
}

describe('NoComeback: after Delete all no row from before returns', () => {
  it('refuses a late answer of a dead life that started before Delete all', async () => {
    const h = new Harness();
    await boot(h);
    await start(h);
    const inFlight = [...h.wire.open];
    expect(inFlight.length).toBe(2);
    const del = await h.live().commands.handle({ type: 'delete-all' });
    expect(del.ok).toBe(true);
    h.kill();
    await h.wake();
    for (const call of inFlight) call.settle({ ok: true, next: null });
    await h.settle();
    const rows = await h.live().ledger.snapshotRows(10);
    expect(rows.places).toEqual([]);
    expect(rows.jobs).toEqual([]);
    expect(rows.runs).toEqual([]);
    expect(rows.meta.epoch).toBe(1);
  });

  it('refuses sightings stamped with the epoch before Delete all', async () => {
    const h = new Harness();
    await boot(h);
    const runId = await start(h, { kind: 'manual' });
    const before = await h.epoch();
    await h.live().commands.handle({ type: 'delete-all' });
    h.kill();
    await h.wake();
    const stale = await h.live().commands.handle({ type: 'sightings', epoch: before, runId, places: [{ key: finalKey('x'), source: 'maps' }] });
    expect(stale).toEqual({ ok: false, error: { code: 'stale_epoch', message: expect.any(String) } });
    expect(await places(h)).toEqual([]);
  });
});

describe('NoStartAfterStop: after Stop or Pause is confirmed no request starts', () => {
  for (const action of ['pause-run', 'stop-run'] as const) {
    it(`${action}: none after a kill and a wake`, async () => {
      const h = new Harness();
      await boot(h);
      const runId = await start(h, area(['pizza', 'bar']));
      expect(h.wire.started.length).toBe(2);
      const r = await h.live().commands.handle({ type: action, runId });
      expect(r.ok).toBe(true);
      const ackedAt = h.wire.started.length;
      h.kill();
      await h.wake();
      await h.live().engine.tick();
      await h.time.advance(600_000);
      await h.settle();
      expect(h.wire.started.length).toBe(ackedAt);
    });
  }

  it('a request waiting for its pace slot does not start after Pause', async () => {
    const h = new Harness();
    await boot(h, 5_000, 2);
    const runId = await start(h);
    // The first request is on the wire; the second waits 5 s for its slot.
    expect(h.wire.started.length).toBe(1);
    await h.live().commands.handle({ type: 'pause-run', runId });
    await h.time.advance(60_000);
    await h.settle();
    expect(h.wire.started.length).toBe(1);
  });

  it('resume lets the run start requests again', async () => {
    const h = new Harness();
    await boot(h);
    const runId = await start(h);
    await h.live().commands.handle({ type: 'pause-run', runId });
    const n = h.wire.started.length;
    await h.live().commands.handle({ type: 'resume-run', runId });
    await h.time.advance(0);
    await h.settle();
    expect(h.wire.started.length).toBeGreaterThan(n);
  });
});

describe('QuietAfterStop: after Stop or Pause is confirmed the ledger does not change because of the run', () => {
  for (const action of ['pause-run', 'stop-run'] as const) {
    it(`${action}: late answers from the live and the dead instance write nothing`, async () => {
      const h = new Harness();
      h.wire.ignoresAbort = () => true;
      await boot(h);
      const runId = await start(h, area(['pizza', 'bar']));
      const inFlight = [...h.wire.open];
      expect(inFlight.length).toBe(2);
      const r = await h.live().commands.handle({ type: action, runId });
      expect(r.ok).toBe(true);
      const before = await h.live().ledger.snapshotRows(100);
      inFlight[0]?.settle({ ok: true, next: null });
      await h.settle();
      h.kill();
      await h.wake();
      inFlight[1]?.settle({ ok: true, next: null });
      await h.settle();
      const after = await h.live().ledger.snapshotRows(100);
      expect(after.places).toEqual(before.places);
      expect(after.reviewCount).toBe(before.reviewCount);
      expect(after.activity).toEqual(before.activity);
      expect(after.jobs.filter((j) => j.state.tag === 'done')).toEqual([]);
    });
  }
});

/** A cell handler whose Step cannot be stored: its spawned job holds a function, which IndexedDB refuses to clone. */
function poisonedOnce(): { handler: KindHandler<'cell'>; armed: { on: boolean } } {
  const armed = { on: true };
  const handler: KindHandler<'cell'> = {
    kind: 'cell',
    run: async (job, ctx) => {
      const step = await cellHandler.run(job, ctx);
      if (!armed.on) return step;
      const center = { lat: 1, lon: 1, poison: () => 1 };
      const child: JobInput = { kind: 'cell', keyword: 'x', center, zoom: 14, cell: `${job.input.cell}.0` };
      return { ...step, spawn: [child] };
    },
  };
  return { handler, armed };
}

describe('SavedIsDone and DoneIsSaved: a saved job is done, and a done job has its row', () => {
  it('a commit that fails half way writes neither the row nor the done state', async () => {
    const { handler, armed } = poisonedOnce();
    const h = new Harness(testHandlers({ cell: handler }));
    await boot(h, 0, 1);
    await start(h, area(['pizza'], 1));
    const [call] = h.wire.open;
    call?.settle({ ok: true, next: null });
    await h.settle();
    expect(await places(h)).toEqual([]);
    // Nothing was written, and the job is back in the queue instead of held by a lease nobody will commit.
    expect((await jobs(h)).map((j) => j.state.tag)).toEqual(['pending']);

    armed.on = false;
    h.kill();
    await h.wake();
    await h.time.advance(5_000);
    await h.live().engine.tick();
    await h.settle();
    h.wire.open[0]?.settle({ ok: true, next: null });
    await h.settle();
    const [job] = await jobs(h);
    expect(job?.state.tag).toBe('done');
    expect((await places(h)).map((p) => p.key)).toEqual([finalKey(job?.id ?? '')]);
  });

  it('every done job has its row and every row has its job done, after kills between pages', async () => {
    const h = new Harness();
    await boot(h);
    await start(h, area(['pizza', 'bar']));
    for (let round = 0; round < 40 && h.wire.open.length + (await jobs(h)).filter((j) => j.state.tag === 'pending').length > 0; round++) {
      const call = h.wire.open[0];
      call?.settle({ ok: true, next: call.cursor === null && round % 2 === 0 ? 'p2' : null });
      await h.settle();
      if (round % 3 === 0) {
        h.kill();
        await h.wake();
      }
      await h.live().engine.tick();
      await h.time.advance(1_000);
      await h.settle();
    }
    const rows = await h.live().ledger.snapshotRows(0);
    const keys = new Set(rows.places.map((p) => p.key));
    expect(rows.jobs.every((j) => j.state.tag === 'done')).toBe(true);
    for (const j of rows.jobs) expect(keys.has(finalKey(j.id))).toBe(true);
    expect(rows.runs[0]?.status).toBe('done');
  });
});

describe('NoOrphanTab, as leases: a lease of a dead life is reclaimed and its late commit is refused', () => {
  it('reclaims on wake and refuses the old answer while the new lease is out', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    await start(h, area(['pizza'], 1));
    const old = h.wire.open[0];
    expect((await jobs(h))[0]?.state).toMatchObject({ tag: 'leased', life: 1 });
    h.kill();
    const core = await h.wake();
    expect((await jobs(h))[0]?.state.tag).toBe('pending');
    await core.engine.tick();
    await h.settle();
    expect((await jobs(h))[0]?.state).toMatchObject({ tag: 'leased', life: 2 });

    old?.settle({ ok: true, next: null });
    await h.settle();
    expect(await places(h)).toEqual([]);
    expect((await jobs(h))[0]?.state).toMatchObject({ tag: 'leased', life: 2 });

    h.wire.open[0]?.settle({ ok: true, next: null });
    await h.settle();
    const [job] = await jobs(h);
    expect(job?.state.tag).toBe('done');
    expect(job?.yielded).toBe(1);
  });
});

describe('policy', () => {
  it('consent pauses the run instead of hammering', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h);
    h.wire.open[0]?.settle(refusal('consent'));
    await h.settle();
    const rows = await h.live().ledger.snapshotRows(10);
    expect(rows.runs.find((r) => r.id === runId)?.status).toBe('paused');
    await h.time.advance(600_000);
    await h.settle();
    expect(h.wire.started.length).toBe(1);
    expect(rows.activity.some((a) => a.type === 'blocked')).toBe(true);
  });

  it('network failures retry up to 3 attempts, then fail as retryable', async () => {
    const h = new Harness(testHandlers(), () => 0);
    await boot(h, 0, 1);
    await start(h, area(['pizza'], 1));
    for (let i = 0; i < 3; i++) {
      await h.live().engine.tick();
      await h.settle();
      h.wire.open[0]?.settle(refusal('network'));
      await h.settle();
      await h.time.advance(10 * 60_000);
      await h.settle();
    }
    const [job] = await jobs(h);
    expect(job?.state).toEqual({ tag: 'failed', outcome: 'network', retryable: true });
    expect(job?.attempt).toBe(3);
  });

  it('rate_limited waits for retryAfterMs', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    await start(h, area(['pizza'], 1));
    h.wire.open[0]?.settle(refusal('rate_limited', 30_000));
    await h.settle();
    const [job] = await jobs(h);
    expect(job?.state).toEqual({ tag: 'pending', notBefore: h.time.now() + 30_000 });
  });

  it('parse_error fails without retry', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    await start(h, area(['pizza'], 1));
    h.wire.open[0]?.settle(refusal('parse_error'));
    await h.settle();
    expect((await jobs(h))[0]?.state).toEqual({ tag: 'failed', outcome: 'parse_error', retryable: false });
  });

  it('a run whose first 5 finished jobs were all rate limited is paused', async () => {
    const h = new Harness(testHandlers(), () => 0);
    await boot(h, 0, 5);
    const runId = await start(h, area(['a', 'b']));
    for (const call of [...h.wire.open]) call.settle(refusal('rate_limited', 1));
    await h.settle();
    const run = (await h.live().ledger.snapshotRows(0)).runs.find((r) => r.id === runId);
    expect(run?.status).toBe('paused');
  });
});
