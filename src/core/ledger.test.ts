import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { epoch, placeKeyFromCid, reviewId, runId, type PlaceKey, type ReviewDraft, type SearchStamp, type Step } from '../contract';
import { Ledger, mergePlace } from './ledger';
import { Harness, area, boot, start } from './test-kit';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

describe('place merge', () => {
  const e = epoch(0);
  it('fills null fields and never overwrites a known value', () => {
    const a = mergePlace(null, { key: key(1), source: 'maps', title: 'Bar Uno', phone: null }, e, 10).place;
    const b = mergePlace(a, { key: key(1), source: 'import', title: 'Other', phone: '+39 040 1' }, e, 20);
    expect(b.place.title).toBe('Bar Uno');
    expect(b.place.phone).toBe('+39 040 1');
    expect(b.place.source).toBe('maps');
    expect(b.place.firstSeenAt).toBe(10);
    expect(b.changed).toBe(true);
    expect(mergePlace(b.place, { key: key(1), source: 'maps', title: 'X' }, e, 30).changed).toBe(false);
  });

  it('replaces emailStatus, unions emails and pec, sets stamp only if absent', () => {
    const stamp1: SearchStamp = { runId: runId('r1'), shape: { kind: 'circle', center: { lat: 1, lon: 1 }, radiusKm: 5 } };
    const stamp2: SearchStamp = { runId: runId('r2'), shape: { kind: 'circle', center: { lat: 2, lon: 2 }, radiusKm: 9 } };
    const a = mergePlace(null, { key: key(1), source: 'maps', emails: ['A@x.it'], emailStatus: 'error', stamp: stamp1 }, e, 1).place;
    const b = mergePlace(a, { key: key(1), source: 'maps', emails: ['a@x.it', 'b@x.it'], pec: ['p@pec.it'], emailStatus: 'found', stamp: stamp2 }, e, 2);
    expect(b.place.emails).toEqual(['a@x.it', 'b@x.it']);
    expect(b.place.pec).toEqual(['p@pec.it']);
    expect(b.place.emailStatus).toBe('found');
    expect(b.place.emailCheckedAt).toBe(2);
    expect(b.place.stamp).toEqual(stamp1);
    expect(b.newEmails).toBe(1);
  });
});

describe('reviews', () => {
  const draft = (place: PlaceKey, id: string, publishedAt: number): ReviewDraft => ({
    placeKey: place,
    reviewId: reviewId(id),
    rating: 5,
    text: `review ${id}`,
    language: 'it',
    publishedAt,
    editedAt: null,
    ownerReply: null,
    author: null,
  });

  it('saving a review twice changes nothing, and the place knows its count and newest review', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    await start(h, area(['pizza'], 1));
    const ledger = h.live().ledger;
    const rows = await ledger.snapshotRows(0);
    const job = rows.jobs[0];
    if (job === undefined || job.lease === null || job.state.tag !== 'leased') throw new Error('no lease');
    const place = key(42);
    const step: Step = {
      outcome: 'ok',
      places: [{ key: place, source: 'maps', title: 'Pizzeria' }],
      reviews: [draft(place, 'a', 100), draft(place, 'b', 300), draft(place, 'a', 100)],
      spawn: [],
      events: [],
      next: { tag: 'continue', cursor: 'c1' },
    };
    const policy = { decide: () => ({ tag: 'continue', cursor: 'c1' }) as const, stalled: () => false };
    const base = { life: job.state.life, epoch: rows.meta.epoch, jobId: job.id, now: 5, host: 'www.google.com', policy };
    expect((await ledger.commit({ ...base, lease: job.lease, step })).tag).toBe('committed');
    const after1 = await ledger.place(place);
    expect(after1?.reviewsFetched).toBe(2);
    expect(after1?.newestReviewId).toBe('b');

    // Same reviews again, under a fresh lease of the same job.
    const again = await ledger.lease({ life: job.state.life, now: 6, slots: () => () => true, token: () => 'second', until: () => 99 });
    expect(again.jobs.map((j) => j.id)).toEqual([job.id]);
    const before = await ledger.snapshotRows(0);
    expect((await ledger.commit({ ...base, lease: 'second', step: { ...step, places: [] } })).tag).toBe('committed');
    const after2 = await ledger.snapshotRows(0);
    expect(after2.reviewCount).toBe(before.reviewCount);
    expect((await ledger.place(place))?.reviewsFetched).toBe(2);
    expect((await ledger.place(place))?.newestReviewId).toBe('b');
  });
});

describe('change listener', () => {
  it('tells subscribers the new seq after each commit, and nothing after unsubscribe', async () => {
    const ledger = await Ledger.open('listener', new IDBFactory(), IDBKeyRange);
    const seen: number[] = [];
    const off = ledger.subscribe((c) => seen.push(c.seq));
    const { seq: s0 } = await ledger.meta();
    await ledger.saveSettings((await ledger.settings()));
    await ledger.clear(false);
    off();
    await ledger.clear(false);
    expect(seen).toEqual([s0 + 1, s0 + 2]);
    expect((await ledger.meta()).seq).toBe(s0 + 3);
  });
});

describe('a ledger written by version 1', () => {
  const flatStamp = { runId: 'r-old', center: { lat: 44.6, lon: 10.9 }, radiusKm: 3 };
  const circle = { kind: 'circle', center: { lat: 44.6, lon: 10.9 }, radiusKm: 3 };
  const oldPlace = (key: string) => ({
    key, epoch: 0, source: 'maps', firstSeenAt: 1, updatedAt: 1, stamp: flatStamp, emailStatus: 'none', emailCheckedAt: null, reviewsFetched: 0, newestReviewId: null, title: key,
  });

  /** The stores and rows exactly as version 1 wrote them. */
  async function seedV1(factory: IDBFactory, name: string, rows: { runs?: unknown[]; places?: unknown[]; jobs?: unknown[]; settings?: unknown }): Promise<void> {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('meta', { keyPath: 'k' });
      db.createObjectStore('runs', { keyPath: 'id' }).createIndex('status', 'status');
      const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
      jobs.createIndex('byRun', 'runId');
      jobs.createIndex('byTag', 'state.tag');
      jobs.createIndex('byRunTag', ['runId', 'state.tag']);
      db.createObjectStore('places', { keyPath: 'key' });
      db.createObjectStore('reviews', { keyPath: ['placeKey', 'reviewId'] }).createIndex('byPlace', 'placeKey');
      db.createObjectStore('activity', { autoIncrement: true });
      db.createObjectStore('settings', { keyPath: 'k' });
    };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(['meta', 'runs', 'places', 'jobs', 'settings'], 'readwrite');
    tx.objectStore('meta').put({ k: 'meta', epoch: 0, life: 0, seq: 0 });
    for (const r of rows.runs ?? []) tx.objectStore('runs').put(r);
    for (const p of rows.places ?? []) tx.objectStore('places').put(p);
    for (const j of rows.jobs ?? []) tx.objectStore('jobs').put(j);
    if (rows.settings !== undefined) tx.objectStore('settings').put({ k: 'settings', value: rows.settings });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  const oldAreaRun = {
    id: 'r-old', epoch: 0, status: 'done', createdAt: 1, endedAt: 2,
    config: { kind: 'area', label: 'Modena', center: { lat: 44.6, lon: 10.9 }, radiusKm: 3, spacingKm: 6.9, keywords: ['bar'] },
  };

  it('opens a version 1 ledger: an area run and a stamped place read back with a circle shape', async () => {
    const factory = new IDBFactory();
    await seedV1(factory, 'v1', { runs: [oldAreaRun, { id: 'r-manual', epoch: 0, status: 'done', createdAt: 1, endedAt: 2, config: { kind: 'manual' } }], places: [oldPlace('cid:1')] });
    const ledger = await Ledger.open('v1', factory, IDBKeyRange);
    const rows = await ledger.snapshotRows(0);
    expect(rows.runs.find((r) => r.id === 'r-old')?.config).toEqual({ kind: 'area', label: 'Modena', shape: circle, spacingKm: 6.9, keywords: ['bar'] });
    expect(rows.runs.find((r) => r.id === 'r-manual')?.config).toEqual({ kind: 'manual' });
    expect((await ledger.place(key(1)))?.stamp).toEqual({ runId: 'r-old', shape: circle });
    ledger.close();
  });

  it('a pending restore batch written before shapes restores its stamps as circles', async () => {
    const h = new Harness();
    await seedV1(h.factory, h.dbName, {
      runs: [{ id: 'r-restore', epoch: 0, status: 'running', createdAt: 1, endedAt: null, config: { kind: 'restore', fileName: 'old.jsonl', declaredRows: 1 } }],
      jobs: [{
        id: 'j-restore', runId: 'r-restore', epoch: 0, cursor: null, attempt: 0, yielded: 0, updatedAt: 1, lease: null, lastOutcome: null, carried: 0,
        state: { tag: 'pending', notBefore: 0 },
        input: { kind: 'restore-batch', places: [{ key: 'cid:7', source: 'maps', title: 'Old', stamp: flatStamp }], reviews: [] },
      }],
    });
    await boot(h);
    await h.time.advance(0);
    await h.settle();
    expect((await h.live().ledger.place(key(7)))?.stamp).toEqual({ runId: 'r-old', shape: circle });
  });

  it('legacy settings default to English UI and Italian Maps, keeping saved values', async () => {
    const factory = new IDBFactory();
    const old = { email: { requestsPerMinute: 12, concurrency: 2, timeoutMs: 9_000 }, maps: { minGapMs: 3_000, concurrency: 2 }, reviews: { perPlace: 7, collectAuthorName: true } };
    await seedV1(factory, 'old-settings', { settings: old });
    const ledger = await Ledger.open('old-settings', factory, IDBKeyRange);
    const expected = { ...old, uiLanguage: 'en', maps: { minGapMs: 3_000, concurrency: 2, language: 'it', country: 'it' } };
    expect(await ledger.settings()).toEqual(expected);
    expect((await ledger.snapshotRows(0)).settings).toEqual(expected);
    ledger.close();
  });

  it('opening twice changes nothing', async () => {
    const factory = new IDBFactory();
    await seedV1(factory, 'twice', { runs: [oldAreaRun], places: [oldPlace('cid:1'), { ...oldPlace('cid:2'), stamp: null }] });
    const first = await Ledger.open('twice', factory, IDBKeyRange);
    const once = await first.snapshotRows(0);
    first.close();
    const second = await Ledger.open('twice', factory, IDBKeyRange);
    expect(await second.snapshotRows(0)).toEqual(once);
    expect((await second.place(key(2)))?.stamp).toBeNull();
    second.close();
  });
});
