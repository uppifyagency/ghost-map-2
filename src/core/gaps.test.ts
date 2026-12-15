// The gaps between the parts, as a caller of the core sees them: area stamps, export
// counters, the newest review, the reviews limit and the "working on" details.
import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, reviewId, type KindHandler, type PlaceKey, type PlacePatch, type ReviewDraft, type Snapshot } from '../contract';
import { exporter } from '../export';
import { placeHandler, reviewsHandler } from '../maps/handlers';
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

describe('explicit updates', () => {
  it('resumes history across overlapping pages, counts distinct IDs and reports only inserts', async () => {
    const h = new Harness(testHandlers({ reviews: reviewsHandler }));
    await boot(h);
    const p = key(7);
    await restore(h, [{ key: p, source: 'maps', featureId: '0x1:0x7' }], [draft(p, 'known', 8)]);
    h.wire.reviewsFor = (k, cursor) => cursor === null
      ? [draft(k, 'known', 8), draft(k, 'known', 8), draft(k, 'older', 7)]
      : [draft(k, 'older', 7), draft(k, 'last', 6), draft(k, 'outside', 5)];
    const runId = await start(h, { kind: 'reviews', scope: 'history', perPlace: 3 });
    h.wire.open[0]?.settle({ ok: true, next: 'page2' });
    await h.settle();
    await h.time.advance(0);
    await h.settle();
    expect(h.wire.open[0]?.cursor).toBe('page2');
    await h.live().commands.handle({ type: 'pause-run', runId });
    h.kill();
    await h.wake();
    await h.settle();
    expect(h.wire.open).toHaveLength(0);
    await h.live().commands.handle({ type: 'resume-run', runId });
    await h.settle();
    await h.time.advance(0);
    await h.settle();
    expect(h.wire.open[0]?.cursor).toBe('page2');
    h.wire.open[0]?.settle({ ok: true, next: 'page3' });
    await h.settle();
    const snap = await snapshot(h);
    expect(snap.runs.find((r) => r.run.id === runId)).toMatchObject({ run: { status: 'done' }, yielded: 2 });
    expect(snap.activity.filter((a) => a.type === 'reviews-saved').map((a) => a.count)).toEqual([1, 1]);
    expect(await h.live().ledger.place(p)).toMatchObject({ reviewsFetched: 3, newestReviewId: 'known' });
    const ids = [];
    for await (const review of h.live().ledger.reviews()) ids.push(review.reviewId);
    expect(ids.sort()).toEqual(['known', 'last', 'older']);
    await start(h, { kind: 'reviews', scope: 'all', perPlace: 5 });
    h.wire.open[0]?.settle({ ok: true, next: 'page2' });
    await h.settle();
    expect(h.wire.open).toHaveLength(0);
    expect((await snapshot(h)).totals.reviews).toBe(3);
  });

  it('discards a history page that arrives after Stop', async () => {
    const h = new Harness(testHandlers({ reviews: reviewsHandler }));
    await boot(h);
    await restore(h, [{ key: key(7), source: 'maps', featureId: '0x1:0x7' }], []);
    h.wire.ignoresAbort = () => true;
    h.wire.reviewsFor = (k) => [draft(k, 'late', 7)];
    const runId = await start(h, { kind: 'reviews', scope: 'history', perPlace: 5 });
    const call = h.wire.open[0];
    await h.live().commands.handle({ type: 'stop-run', runId });
    expect(call?.signal.aborted).toBe(true);
    call?.settle({ ok: true, next: 'page2' });
    await h.settle();
    await h.time.advance(0);
    expect(h.wire.started).toHaveLength(1);
    expect((await snapshot(h)).totals.reviews).toBe(0);
  });

  it('fails a repeated history cursor without requesting the same page again', async () => {
    const h = new Harness(testHandlers({ reviews: reviewsHandler }));
    await boot(h);
    await restore(h, [{ key: key(7), source: 'maps', featureId: '0x1:0x7' }], []);
    h.wire.reviewsFor = (k) => [draft(k, 'a', 7)];
    const runId = await start(h, { kind: 'reviews', scope: 'history', perPlace: 5 });
    for (let n = 0; n < 2; n++) {
      h.wire.open[0]?.settle({ ok: true, next: 'repeat' });
      await h.settle();
      await h.time.advance(0);
      await h.settle();
    }
    expect(h.wire.started).toHaveLength(2);
    expect((await snapshot(h)).runs.find((r) => r.run.id === runId)).toMatchObject({
      run: { status: 'done' }, yielded: 1, outcomes: { parse_error: 1 },
    });
  });

  it('refreshes complete Maps rows, keeps missing values and clears only changed-site facts', async () => {
    const h = new Harness(testHandlers({ place: placeHandler }));
    await boot(h);
    const original = {
      key: key(1), source: 'maps', title: 'A', phone: '123', city: 'Roma', address: 'Via A', rating: 4, reviewCount: 9,
      website: 'https://www.old.example', emails: ['a@old.example'], pec: ['pec@old.example'], emailStatus: 'found',
      emailContacts: [{ address: 'a@old.example', kind: 'uncertain', sourceUrl: 'https://old.example/info' }],
      emailCheckedAt: 123, partitaIva: '123', codiceFiscale: '456', social: { facebook: 'old' },
    };
    await restore(h, [original, { key: 'import:other.example/a', source: 'import', website: 'https://other.example' }], [draft(key(1), 'known', 1)]);
    const before = await h.live().ledger.place(key(1));
    let website: string | null = 'http://old.example/team';
    const calls: PlaceKey[] = [];
    h.wire.maps.place = async ({ placeKey }) => {
      calls.push(placeKey);
      return { ok: true, value: { key: placeKey, source: 'maps', website, title: 'B', phone: null, city: ' ', rating: 5, reviewCount: 0 } };
    };
    await start(h, { kind: 'enrich', scope: 'missing-phone-or-website' });
    expect(calls).toEqual([]);
    await start(h, { kind: 'enrich', scope: 'refresh' });
    expect(calls).toEqual([key(1)]);
    expect(await h.live().ledger.place(key(1))).toMatchObject({
      ...original, website, title: 'B', rating: 5, reviewCount: 0, firstSeenAt: before?.firstSeenAt, newestReviewId: 'known',
    });
    website = null;
    await start(h, { kind: 'enrich', scope: 'refresh' });
    expect(await h.live().ledger.place(key(1))).toMatchObject({
      website: 'http://old.example/team', websiteDomain: 'old.example', emails: original.emails, pec: original.pec,
    });
    website = 'https://new.example';
    await start(h, { kind: 'enrich', scope: 'refresh' });
    expect((await h.live().ledger.place(key(1)))?.emailContacts).toBeUndefined();
    expect(await h.live().ledger.place(key(1))).toMatchObject({
      website, websiteDomain: 'new.example', emails: null, pec: null, social: null, codiceFiscale: null, partitaIva: null,
      emailCheckedAt: null, emailStatus: 'none', address: 'Via A', phone: '123', reviewsFetched: 1,
    });
  });

  it('drops an old site response committed after a domain change and queues the new site', async () => {
    const site: KindHandler<'site-email'> = {
      kind: 'site-email',
      async run(job, ctx) {
        await ctx.gate.site({ url: job.input.website, signal: ctx.signal, deadlineAt: ctx.now() + 10000 });
        return {
          places: [{ key: job.input.placeKey, source: 'maps', emails: ['old@old.example'], pec: ['pec@old.example'], emailStatus: 'found' }],
          outcome: 'ok', next: { tag: 'done' }, reviews: [], spawn: [], events: [{ type: 'email-found', title: 'old', count: 1 }],
        };
      },
    };
    const h = new Harness(testHandlers({ place: placeHandler, 'site-email': site }));
    await boot(h);
    await restore(h, [{ key: key(1), source: 'maps', website: 'https://old.example' }], []);
    await start(h, { kind: 'email', scope: 'pending' });
    expect(h.wire.open[0]?.subject).toBe('https://old.example');
    h.wire.maps.place = async ({ placeKey }) => ({ ok: true, value: { key: placeKey, source: 'maps', website: 'https://new.example' } });
    await start(h, { kind: 'enrich', scope: 'refresh' });
    h.wire.open[0]?.settle({ ok: true, next: null });
    await h.settle();
    expect(await h.live().ledger.place(key(1))).toMatchObject({ website: 'https://new.example', emails: null, pec: null, emailStatus: 'none' });
    const snap = await snapshot(h);
    expect(snap.totals.emailPending).toBe(1);
    expect(snap.activity.some((a) => a.type === 'email-found')).toBe(false);
    const runId = await start(h, { kind: 'email', scope: 'pending' });
    expect(h.wire.open[0]?.subject).toBe('https://new.example');
    await h.live().commands.handle({ type: 'stop-run', runId });
  });
});
