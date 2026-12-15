import { expect, it } from 'vitest';
import type { RunView } from '../contract';
import { exporter } from '../export';
import { cellHandler } from '../maps/handlers';
import { CELL_ZOOM } from './geo';
import { fromRows } from './snapshot';
import { Harness, area, boot, finalKey, refusal, rng, start, testHandlers } from './test-kit';

async function view(h: Harness): Promise<RunView> {
  const snapshot = await h.live().commands.handle({ type: 'snapshot' });
  if (!snapshot.ok) throw new Error(snapshot.error.message);
  const run = snapshot.value.runs[0];
  if (!run) throw new Error('Missing run');
  return run;
}

async function answer(h: Harness, fail = false): Promise<void> {
  const call = h.wire.open[0];
  if (!call) throw new Error(`Missing request after ${h.wire.started.length}`);
  await h.time.advance(100);
  call.settle(fail ? refusal('parse_error') : { ok: true, next: null });
  await h.settle();
  await h.time.advance(0);
  await h.settle();
}

it('does not claim full coverage when an overlapping outer search is pending or failed', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  await start(h, area(['x'], 3));
  for (let i = 0; i < 6; i++) await answer(h);
  expect((await view(h)).missingCells).toHaveLength(1);
  expect.soft((await view(h)).coveragePct).toBeLessThan(100);
  await answer(h, true);
  expect((await view(h)).run.status).toBe('done');
  expect((await view(h)).coveragePct).toBeLessThan(100);
});

it.each<'pause-run' | 'stop-run'>(['pause-run', 'stop-run'])('drops ETA on %s and stays idle across a restart', async (type) => {
  const h = new Harness();
  await boot(h, 0, 1);
  const runId = await start(h);
  for (let i = 0; i < 3; i++) await answer(h);
  expect((await view(h)).etaMs).toBeGreaterThan(0);
  expect((await h.live().commands.handle({ type, runId })).ok).toBe(true);
  h.kill();
  await h.wake();
  await h.time.advance(60_000);
  await h.settle();
  expect(h.wire.started).toHaveLength(4);
  expect(await view(h)).toMatchObject({ active: [], etaMs: null, run: { status: type === 'pause-run' ? 'paused' : 'stopped' } });
});

it('resumes the saved page of a stopped search without replaying the first page', async () => {
  const h = new Harness(testHandlers({ cell: cellHandler }), rng(7));
  await boot(h, 0, 1);
  const runId = await start(h, area(['x'], 1));
  h.wire.open[0]?.settle({ ok: true, next: '20' });
  await h.settle();
  await h.time.advance(0);
  await h.settle();
  expect(h.wire.open[0]?.cursor).toBe('20');
  expect((await h.live().commands.handle({ type: 'stop-run', runId })).ok).toBe(true);
  h.kill();
  await h.wake();
  expect((await view(h)).missingCells).toMatchObject([{ outcome: 'ok' }]);
  expect(await h.live().commands.handle({ type: 'retry-missing-cells', runId })).toEqual({ ok: true, value: { requeued: 1 } });
  await h.time.advance(0);
  await h.settle();
  expect(h.wire.started.map(call => call.cursor)).toEqual(['0', '20', '20']);
  await answer(h);
  expect(await view(h)).toMatchObject({ run: { status: 'done' }, missingCells: [], coveragePct: 100 });
});

it('offline load: persists two split levels and deduplicates results across worker lives', async () => {
  const h = new Harness(testHandlers({ cell: cellHandler }), rng(42));
  const search = h.wire.maps.search;
  const shared = finalKey('shared');
  h.wire.maps.search = async (q, signal) => {
    const result = await search(q, signal);
    if (!result.ok) return result;
    const key = finalKey(JSON.stringify(q));
    return { ok: true, value: {
      next: null, saturated: q.zoom < CELL_ZOOM + 2,
      places: [
        { key, source: 'maps', title: q.keyword, latitude: 45.65, longitude: 13.77 },
        { key: shared, source: 'maps', title: 'Outside', latitude: 46, longitude: 13.77, emails: ['a@outside.example'] },
        { key, source: 'maps', title: 'Duplicate', phone: '123' },
      ],
    } };
  };
  await boot(h, 0, 1);
  const begin = performance.now();
  const runId = await start(h, area(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'], 1));
  for (let i = 0; i < 252; i++) {
    if (i === 100) {
      const late = h.wire.open[0];
      h.kill();
      await h.wake();
      await h.time.advance(0);
      if (!late) throw new Error('Expected an in-flight request');
      late.settle({ ok: true, next: null });
      await h.settle();
      const resumed = await view(h);
      expect(resumed.coveragePct).toBeLessThan(100);
      expect(resumed.jobs.cell?.done).toBe(100);
      expect(h.wire.open[0]?.subject).toBe(late.subject);
    }
    await answer(h);
  }
  expect(h.wire.started).toHaveLength(253);
  expect(h.wire.open).toHaveLength(0);
  h.kill();
  await h.wake();
  await h.settle();
  const ledger = h.live().ledger;
  const rows = await ledger.snapshotRows(300);
  const snapshot = fromRows(rows, exporter, { usedBytes: 0, quotaBytes: 0 });
  const csv = await exporter.run({ format: 'places-csv', source: { places: () => ledger.places(), reviews: () => ledger.reviews() }, now: 0 });
  const results = await ledger.areaResults(runId);
  const elapsed = Math.round(performance.now() - begin);
  const rv = snapshot.runs[0];
  expect(rv).toMatchObject({ run: { status: 'done' }, coveragePct: 100, missingCells: [], outcomes: { saturated: 60, ok: 192 } });
  expect(new Set(rv?.cells.map(c => c.keyword + ':' + c.cell)).size).toBe(252);
  expect(results.places).toHaveLength(253);
  const found = rows.activity.filter(a => a.type === 'place-found');
  expect(found.reduce((total, a) => total + a.count, 0)).toBe(253);
  expect(h.wire.started).toHaveLength(253);
  expect(rows.places.every(p => p.key === shared || (p.phone === '123' && p.title !== 'Duplicate'))).toBe(true);
  expect(snapshot.totals).toMatchObject({ places: 253, exportablePlaces: 252, outOfRadius: 1, exportableEmails: 0 });
  expect(csv).toMatchObject({ rows: 252, outOfRadius: 1 });
  expect(rv).toMatchObject({ etaMs: null, yielded: 253 });
  console.info(`Offline: ${h.wire.started.length} requests, ${rows.places.length} places, ${elapsed} ms`);
}, 30_000);
