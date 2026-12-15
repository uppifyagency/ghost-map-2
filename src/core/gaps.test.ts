// The gaps between the parts, as a caller of the core sees them: area stamps, export
// counters, the newest review, the reviews limit and the "working on" details.
import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, reviewId, type KindHandler, type PlaceKey, type PlacePatch, type ReviewDraft, type Snapshot } from '../contract';
import { exporter } from '../export';
import { reviewsHandler } from '../maps/handlers';
import { fromRows } from './snapshot';
import { Harness, area, boot, rectArea, start, testHandlers } from './test-kit';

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

async function restore(h: Harness, places: readonly object[], reviews: readonly object[]): Promise<void> {
  const r = await h.live().commands.handle({ type: 'restore-backup', fileName: 'x.json', text: JSON.stringify({ places, reviews }) });
  if (!r.ok) throw new Error(r.error.message);
  await h.settle();
  await h.time.advance(0);
  await h.settle();
}

const draft = (placeKey: PlaceKey, id: string, publishedAt: number | null, editedAt: number | null = null): ReviewDraft => ({
  placeKey, reviewId: reviewId(id), rating: 5, text: id, language: 'it', publishedAt, editedAt, ownerReply: null, author: null,
});

describe('area results carry the stamp of their run', () => {
  // A cell handler that knows nothing of the run: two places, one inside the 5 km circle, one 30 km away.
  const unstamped: KindHandler<'cell'> = {
    kind: 'cell',
    run: async (job) => ({
      outcome: 'ok',
      places: ([
        { key: key(1), source: 'maps', title: 'near', latitude: 45.651, longitude: 13.771, emails: ['a@near.example'], website: 'https://near.example' },
        { key: key(2), source: 'maps', title: 'far', latitude: 45.9, longitude: 13.77, emails: ['b@far.example'], website: 'https://far.example' },
      ] satisfies PlacePatch[]).filter(() => job.input.cell === '0'),
      reviews: [],
      spawn: [],
      events: [],
      next: { tag: 'done' },
    }),
  };

  it('stamps every place of a cell step with the run id, center and radius', async () => {
    const h = new Harness(testHandlers({ cell: unstamped }));
    await boot(h, 0, 3);
    const config = area(['pizza'], 5);
    const runId = await start(h, config);
    await h.time.advance(0);
    await h.settle();
    const near = await h.live().ledger.place(key(1));
    expect(near?.stamp).toEqual({ runId, shape: config.shape });
    const rows = await h.live().ledger.snapshotRows(10);
    const snap = fromRows(rows, exporter, { usedBytes: 0, quotaBytes: 0 });
    expect(snap.totals).toMatchObject({ places: 2, exportablePlaces: 1, outOfRadius: 1 });
    const csv = await exporter.run({ format: 'places-csv', source: { places: () => h.live().ledger.places(), reviews: () => h.live().ledger.reviews() }, now: 0 });
    expect(csv.rows).toBe(1);
    expect(csv.outOfRadius).toBe(1);
  });
});

describe('a rect area run', () => {
  const twoPlaces: KindHandler<'cell'> = {
    kind: 'cell',
    run: async (job) => ({
      outcome: 'ok',
      places: ([
        { key: key(1), source: 'maps', title: 'inside', latitude: 45.651, longitude: 13.771 },
        { key: key(2), source: 'maps', title: 'outside', latitude: 45.9, longitude: 13.77 },
      ] satisfies PlacePatch[]).filter(() => job.input.cell === '0'),
      reviews: [],
      spawn: [],
      events: [],
      next: { tag: 'done' },
    }),
  };

  it('a place found by a rect run is stamped with the rectangle; one outside it is counted in outOfRadius and left out of places-csv', async () => {
    const h = new Harness(testHandlers({ cell: twoPlaces }));
    await boot(h, 0, 3);
    const config = rectArea();
    const runId = await start(h, config);
    await h.time.advance(0);
    await h.settle();
    expect((await h.live().ledger.place(key(1)))?.stamp).toEqual({ runId, shape: config.shape });
    expect((await h.live().ledger.place(key(2)))?.stamp).toEqual({ runId, shape: config.shape });
    const snap = fromRows(await h.live().ledger.snapshotRows(10), exporter, { usedBytes: 0, quotaBytes: 0 });
    expect(snap.totals).toMatchObject({ places: 2, exportablePlaces: 1, outOfRadius: 1 });
    const csv = await exporter.run({ format: 'places-csv', source: { places: () => h.live().ledger.places(), reviews: () => h.live().ledger.reviews() }, now: 0 });
    expect(csv.rows).toBe(1);
    expect(csv.outOfRadius).toBe(1);
    expect(csv.text).toContain('inside');
    expect(csv.text).not.toContain('outside');
  });
});

describe('export counters equal the files', () => {
  it('exportableEmails counts the addresses of emails-md, and exportRows every format', async () => {
    const h = new Harness();
    await boot(h);
    await restore(
      h,
      [
        { key: key(1), source: 'import', website: 'https://a.example', emails: ['info@a.example', 'sales@a.example'], emailStatus: 'found' },
        { key: key(2), source: 'import', website: 'https://b.example', emailStatus: 'no_email' },
      ],
      [draft(key(1), 'r1', 1), draft(key(1), 'r2', 2)],
    );
    const rows = await h.live().ledger.snapshotRows(10);
    const snap = fromRows(rows, exporter, { usedBytes: 0, quotaBytes: 0 });
    const source = { places: () => h.live().ledger.places(), reviews: () => h.live().ledger.reviews() };
    for (const format of ['places-csv', 'emails-md', 'places-json', 'reviews-csv', 'reviews-jsonl', 'failed-csv', 'backup-jsonl'] as const) {
      const file = await exporter.run({ format, source, now: 0 });
      expect(snap.totals.exportRows?.[format], format).toBe(file.rows);
    }
    expect(snap.totals.exportableEmails).toBe(2);
    expect(snap.totals.withEmail).toBe(1);
  });
});

describe('newest review', () => {
  it('is picked by the later of publication and edit date', async () => {
    const h = new Harness();
    await boot(h);
    await restore(h, [{ key: key(1), source: 'maps', title: 'P' }], [draft(key(1), 'old', 1_000), draft(key(1), 'edited', null, 5_000)]);
    expect((await h.live().ledger.place(key(1)))?.newestReviewId).toBe('edited');
  });
});

describe('reviews job limit', () => {
  it('stops at its limit even when the reviews it reads are already stored', async () => {
    const h = new Harness(testHandlers({ reviews: reviewsHandler }));
    await boot(h);
    const p = key(7);
    // The newest stored review is gone from the source, so the pass never meets it and must stop at the limit.
    const stored = [draft(p, 'gone', 9_000_000), ...Array.from({ length: 20 }, (_, i) => draft(p, `r${i + 1}`, 1_000 - i))];
    await restore(h, [{ key: p, source: 'maps', title: 'Bar Centrale', featureId: '0x1:0x7' }], stored);
    const page = (cursor: string | null): number => (cursor === null ? 0 : Number(cursor.slice(1)));
    h.wire.reviewsFor = (k, cursor) => Array.from({ length: 10 }, (_, i) => draft(k, `r${page(cursor) * 10 + i + 1}`, 1_000 - page(cursor) * 10 - i));

    const run = await h.live().commands.handle({ type: 'start-run', config: { kind: 'reviews', perPlace: 15, scope: 'all' } });
    if (!run.ok) throw new Error(run.error.message);
    await h.settle();
    const working = (await snapshot(h)).runs.find((r) => r.run.id === run.value.runId);
    expect(working?.active.map((a) => a.detail)).toEqual([{ kind: 'reviews', placeKey: p, title: 'Bar Centrale' }]);

    let calls = 0;
    for (let i = 0; i < 20 && h.wire.open.length > 0; i++) {
      const call = h.wire.open[0];
      calls++;
      call?.settle({ ok: true, next: `t${page(call.cursor) + 1}` });
      await h.settle();
      await h.time.advance(0);
      await h.settle();
    }
    const done = (await snapshot(h)).runs.find((r) => r.run.id === run.value.runId);
    expect(done?.run.status).toBe('done');
    expect(calls).toBe(2);
    expect((await snapshot(h)).totals.reviews).toBe(21);
  });
});

describe('working on', () => {
  it('gives the keyword and the cell of a cell job in flight', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h, area(['idraulico']));
    const view = (await snapshot(h)).runs.find((r) => r.run.id === runId);
    expect(view?.active).toEqual([{ kind: 'cell', subject: 'idraulico @ cell 0', detail: { kind: 'cell', keyword: 'idraulico', cell: '0' } }]);
  });
});
