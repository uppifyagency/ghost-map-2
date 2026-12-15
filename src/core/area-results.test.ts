import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { reviewId, type LibraryFilter, type ReviewDraft, life, placeKeyFromCid, runId, type JobInput, type PlaceKey, type PlacePatch, type RunConfig, type RunId, type SearchStamp, type Step } from '../contract';
import { exporter, backupReader, exportAreaRun } from '../export';
import { Ledger, LedgerRefusal, type CommitPolicy, type Decision } from './ledger';
import { Harness, area } from './test-kit';
import { Commands } from './commands';
import { parseEnvelope } from '../shell/envelope';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

const cells = (n: number): JobInput[] =>
  Array.from({ length: n }, (_, i) => ({ kind: 'cell', keyword: 'pizza', center: { lat: 45.65, lon: 13.77 }, zoom: 14, cell: String(i) }));

const policy = (decision: Decision): CommitPolicy => ({ decide: () => decision, stalled: () => false });
const DONE = policy({ tag: 'done' });
const FAIL = policy({ tag: 'fail', retryable: true, attempt: 3 });

const step = (places: readonly PlacePatch[]): Step => ({ outcome: 'ok', places, reviews: [], spawn: [], events: [], next: { tag: 'done' } });
const found = (...ns: number[]): PlacePatch[] => ns.map((n) => ({ key: key(n), source: 'maps', title: `Place ${n}` }));

class Bench {
  private constructor(readonly ledger: Ledger, readonly factory: IDBFactory, readonly name: string) {}
  private tokens = 0;

  static async open(factory = new IDBFactory(), name = 'area-results'): Promise<Bench> {
    const ledger = await Ledger.open(name, factory, IDBKeyRange);
    await ledger.startLife(0);
    return new Bench(ledger, factory, name);
  }

  async reopen(): Promise<Bench> {
    this.ledger.close();
    return Bench.open(this.factory, this.name);
  }

  run(config: RunConfig, jobs: number, now = 1): Promise<RunId> {
    return this.ledger.createRun(config, now, () => cells(jobs));
  }

  async commit(id: RunId, places: readonly PlacePatch[], now: number, p: CommitPolicy = DONE, reviews: readonly ReviewDraft[] = []): Promise<void> {
    const meta = await this.ledger.meta();
    const lease = await this.ledger.lease({ life: life(meta.life), now, slots: () => () => true, token: () => `t${++this.tokens}`, until: () => now + 1_000 });
    const job = lease.jobs.find((j) => j.runId === id);
    if (job === undefined || job.lease === null || job.state.tag !== 'leased') throw new Error(`no pending job for ${id}`);
    const r = await this.ledger.commit({ life: job.state.life, lease: job.lease, epoch: meta.epoch, jobId: job.id, step: { ...step(places), reviews }, now, host: 'www.google.com', policy: p });
    if (r.tag !== 'committed') throw new Error(`refused: ${r.reason}`);
    // A new life returns the other jobs this lease took to pending.
    await this.ledger.startLife(now);
  }
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof LedgerRefusal) return e.error.code;
    throw e;
  }
  throw new Error('not refused');
}

const keysOf = (r: Awaited<ReturnType<Ledger['areaResults']>>): string[] => r.places.map((p) => p.place.key).sort();

describe('area results', () => {
  it('a done run returns every place its cells handed in, known ones included, with the time first seen by this run', async () => {
    const b = await Bench.open();
    const first = await b.run(area(), 1);
    await b.commit(first, found(1, 2), 100);

    const second = await b.run(area(['bar'], 3), 2);
    await b.commit(second, found(2, 3, 3), 200);
    await b.commit(second, found(3, 4), 300);

    const r = await b.ledger.areaResults(second);
    expect(r.status).toBe('done');
    expect(keysOf(r)).toEqual([key(2), key(3), key(4)].sort());
    const at = new Map(r.places.map((p) => [p.place.key, p.observedAt]));
    expect(at.get(key(2))).toBe(200);
    expect(at.get(key(3))).toBe(200);
    expect(at.get(key(4))).toBe(300);

    const stamp: SearchStamp = { runId: second, shape: area(['bar'], 3).shape };
    for (const p of r.places) expect(p.place.stamp).toEqual(stamp);
    // The stamp is for the reader: the stored row keeps the first search's stamp.
    expect((await b.ledger.place(key(2)))?.stamp?.runId).toBe(first);
    expect(keysOf(await b.ledger.areaResults(first))).toEqual([key(1), key(2)].sort());
  });

  it('exports overlapping searches against their own radii after restart', async () => {
    let b = await Bench.open();
    const at = (n: number, latitude: number): PlacePatch => ({ key: key(n), source: 'maps', latitude, longitude: 13.77 });
    const shared = at(1, 45.65);
    const edge = at(2, 45.69);
    const outside = at(3, 46);
    const other = at(4, 45.65);
    const wide = await b.run(area(), 1);
    await b.commit(wide, [shared, edge, outside], 100);
    const narrow = await b.run(area(['bar'], 1), 1);
    await b.commit(narrow, [shared, shared, edge, outside, other], 200);
    b = await b.reopen();
    const read = async (id: RunId) => (await exportAreaRun(b.ledger, { requestId: id, runId: id })).places.map(p => p.key);
    expect(await read(wide)).toEqual([key(1), key(2)]);
    expect(await read(narrow)).toEqual([key(1), key(4)]);
  });

  it('exports a small run over a large archive even when the place had no stamp', async () => {
    const b = await Bench.open();
    await b.ledger.importPlaces(found(1, 2, 3, 4), 1);
    const id = await b.run(area(), 1);
    await b.commit(id, found(2), 100);
    const result = await exportAreaRun(b.ledger, { requestId: 'sparse', runId: id });
    expect(result.places.map(p => p.key)).toEqual([key(2)]);
    expect(result.places[0]?.observedAt).toBe(100);
  });

  it('returns the place as it is now, after later merges', async () => {
    const b = await Bench.open();
    const id = await b.run(area(), 1);
    await b.commit(id, found(1), 100);
    const enrich = await b.ledger.createRun({ kind: 'enrich', scope: 'missing-phone-or-website' }, 160, () => [{ kind: 'place', placeKey: key(1) }]);
    await b.commit(enrich, [{ key: key(1), source: 'maps', website: 'https://hotel.test' }], 180);
    const r = await b.ledger.areaResults(id);
    expect(r.places.map((p) => p.place.website)).toEqual(['https://hotel.test']);
    expect(r.places.map((p) => p.observedAt)).toEqual([100]);
  });

  it('a done run with a failed cell is incomplete, a stopped run is stopped', async () => {
    const b = await Bench.open();
    const partial = await b.run(area(), 2);
    await b.commit(partial, found(1), 100);
    await b.commit(partial, [], 110, FAIL);
    expect((await b.ledger.snapshotRows(0)).runs.find((r) => r.id === partial)?.status).toBe('done');
    const r = await b.ledger.areaResults(partial);
    expect(r.status).toBe('incomplete');
    expect(keysOf(r)).toEqual([key(1)]);

    const stopped = await b.run(area(), 3);
    await b.commit(stopped, found(5), 200);
    await b.ledger.setRunStatus(stopped, 'stop', 210);
    const s = await b.ledger.areaResults(stopped);
    expect(s.status).toBe('stopped');
    expect(keysOf(s)).toEqual([key(5)]);
  });

  it('a done run that found nothing returns zero places', async () => {
    const b = await Bench.open();
    const id = await b.run(area(), 1);
    await b.commit(id, [], 100);
    expect(await b.ledger.areaResults(id)).toEqual({ status: 'done', places: [] });
  });

  it('observations survive closing and reopening the database', async () => {
    let b = await Bench.open();
    const id = await b.run(area(), 2);
    await b.commit(id, found(1, 2), 100);
    b = await b.reopen();
    await b.commit(id, found(2, 3), 200);
    b = await b.reopen();
    const r = await b.ledger.areaResults(id);
    expect(keysOf(r)).toEqual([key(1), key(2), key(3)].sort());
    expect(r.places.find((p) => p.place.key === key(2))?.observedAt).toBe(100);
  });

  it('refuses a missing run, a run that is not an area run, and an active run', async () => {
    const b = await Bench.open();
    expect(await refusal(b.ledger.areaResults(runId('r-none')))).toBe('not_found');
    const manual = await b.ledger.createRun({ kind: 'manual' }, 1, () => []);
    expect(await refusal(b.ledger.areaResults(manual))).toBe('invalid');
    await b.ledger.setRunStatus(manual, 'stop', 2);
    const running = await b.run(area(), 2);
    expect(await refusal(b.ledger.areaResults(running))).toBe('conflict');
    await b.ledger.setRunStatus(running, 'pause', 3);
    expect(await refusal(b.ledger.areaResults(running))).toBe('conflict');
  });

  it('cleanup removes observations with their places, and a later run does not bring them back', async () => {
    const b = await Bench.open();
    const id = await b.run(area(), 1);
    await b.commit(id, found(1, 2), 100);
    await b.ledger.importPlaces(found(9), 500);
    expect(await b.ledger.cleanup(400, false)).toBe(2);
    expect(await b.ledger.areaResults(id)).toEqual({ status: 'done', places: [] });

    // The same keys found by a new run are new rows of that run only.
    const next = await b.run(area(), 1, 600);
    await b.commit(next, found(1), 700);
    expect((await b.ledger.areaResults(id)).places).toEqual([]);
    expect(keysOf(await b.ledger.areaResults(next))).toEqual([key(1)]);
  });

  it('delete all removes observations and runs together', async () => {
    const b = await Bench.open();
    const id = await b.run(area(), 1);
    await b.commit(id, found(1), 100);
    await b.ledger.clear(false);
    expect(await refusal(b.ledger.areaResults(id))).toBe('not_found');
    const next = await b.run(area(), 1, 200);
    await b.commit(next, found(1), 300);
    expect(keysOf(await b.ledger.areaResults(next))).toEqual([key(1)]);
  });

  it('a refused commit records no observation', async () => {
    const b = await Bench.open();
    const id = await b.run(area(), 1);
    const lease = await b.ledger.lease({ life: life((await b.ledger.meta()).life), now: 10, slots: () => () => true, token: () => 'x', until: () => 99 });
    const job = lease.jobs[0];
    if (job === undefined || job.state.tag !== 'leased') throw new Error('no job');
    const epoch = (await b.ledger.meta()).epoch;
    const r = await b.ledger.commit({ life: job.state.life, lease: 'stale', epoch, jobId: job.id, step: step(found(1)), now: 20, host: 'www.google.com', policy: DONE });
    expect(r).toEqual({ tag: 'refused', reason: 'lease' });
    await b.ledger.setRunStatus(id, 'stop', 30);
    expect((await b.ledger.areaResults(id)).places).toEqual([]);
  });

  it('reads a thousand observed places', async () => {
    const b = await Bench.open();
    const id = await b.run(area(), 1);
    await b.commit(id, found(...Array.from({ length: 1_000 }, (_, i) => i + 1)), 100);
    const r = await b.ledger.areaResults(id);
    expect(r.places).toHaveLength(1_000);
    expect(new Set(r.places.map((p) => p.place.key)).size).toBe(1_000);
  });
});

describe('area results of a ledger written before observations', () => {
  async function seedV2(factory: IDBFactory, name: string, runs: readonly unknown[]): Promise<void> {
    const request = factory.open(name, 2);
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
    const tx = db.transaction(['meta', 'runs'], 'readwrite');
    tx.objectStore('meta').put({ k: 'meta', epoch: 0, life: 0, seq: 5 });
    for (const r of runs) tx.objectStore('runs').put(r);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  it('refuses an area run from before, and tracks a run started after the upgrade', async () => {
    const factory = new IDBFactory();
    const old = { id: 'r-old', epoch: 0, status: 'done', createdAt: 1, endedAt: 2, config: area() };
    await seedV2(factory, 'pre-m1', [old]);
    let b = await Bench.open(factory, 'pre-m1');
    expect(await refusal(b.ledger.areaResults(runId('r-old')))).toBe('invalid');
    const id = await b.run(area(), 1);
    await b.commit(id, found(1), 100);
    b = await b.reopen();
    expect(await refusal(b.ledger.areaResults(runId('r-old')))).toBe('invalid');
    expect(keysOf(await b.ledger.areaResults(id))).toEqual([key(1)]);
  });
});

describe('Library', () => {
  const filter: LibraryFilter = { area: null, query: '', email: 'all', source: 'all', website: false, phone: false, reviews: false };
  async function commands(ledger: Ledger) {
    const h = new Harness();
    const { engine } = await h.wake();
    return new Commands({
      ledger, engine, clock: h.time, exporter, backup: backupReader, geocode: async () => null,
      openMapsTab: async () => false, readMapView: async () => ({ tag: 'no-maps-tab' }),
    });
  }

  it('uses the selected observations, shape, cleaned addresses and matching reviews for every format', async () => {
    const b = await Bench.open();
    const wide = await b.run(area(), 1);
    const places: PlacePatch[] = found(1, 2, 3, 4).map((p, i) => ({
      ...p, city: 'Port', latitude: i === 1 ? 45.69 : 45.65, longitude: 13.77,
      emails: i === 2 ? [] : ['info@hotel.test'], emailStatus: i === 2 ? 'no_email' : 'found',
    }));
    const reviews: ReviewDraft[] = places.map(({ key }) => ({
      placeKey: key, reviewId: reviewId(key), text: key, rating: 5, language: null, publishedAt: null, editedAt: null, ownerReply: null, author: null,
    }));
    await b.commit(wide, places, 10, DONE, reviews);
    const narrow = await b.run(area(['bar'], 1), 1, 20);
    await b.commit(narrow, places.slice(0, 3), 30);
    const c = await commands((await b.reopen()).ledger);
    const scoped = { ...filter, area: narrow, query: ' PORT place ', reviews: true };
    const r = await c.handle({ type: 'library', filter: scoped, page: 10 });
    if (!r.ok) throw Error(r.error.message);
    expect(r.value.history.map(h => h.run.id)).toEqual([narrow, wide]);
    expect(r.value.page).toBe(0);
    expect(r.value.rows.map(row => [row.place.key, row.observedAt, row.included])).toEqual([
      [key(1), 30, true], [key(2), 30, false], [key(3), 30, true],
    ]);
    expect(r.value.preview).toEqual({ 'places-csv': 2, 'places-json': 2, 'emails-md': 1, 'failed-csv': 1, 'reviews-csv': 2, 'reviews-jsonl': 2 });
    const formats: readonly (keyof typeof r.value.preview)[] = ['places-csv', 'places-json', 'emails-md', 'failed-csv', 'reviews-csv', 'reviews-jsonl'];
    for (const format of formats) {
      const file = await c.handle({ type: 'export', filter: scoped, format });
      if (!file.ok) throw Error(file.error.message);
      expect(file.value.rows).toBe(r.value.preview[format]);
      expect(file.value.text).not.toMatch(/Place [24]|cid:[24]/);
    }
    const backup = await c.handle({ type: 'export', filter: scoped, format: 'backup-jsonl' });
    expect(backup).toMatchObject({ ok: true, value: { rows: 8, outOfRadius: 0 } });
    expect(await c.handle({ type: 'library', filter: { ...filter, area: wide }, page: 0 }))
      .toMatchObject({ ok: true, value: { preview: { 'places-csv': 4 } } });
    expect(await c.handle({ type: 'export', filter: { ...filter, area: runId('unknown') }, format: 'places-json' }))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('keeps map targets and exports across pages while limiting full records', async () => {
    const b = await Bench.open();
    await b.ledger.importPlaces(found(...Array.from({ length: 25 }, (_, i) => i + 100)), 1);
    const c = await commands(b.ledger);
    const r = await c.handle({ type: 'library', filter, page: 0 });
    if (!r.ok) throw Error(r.error.message);
    expect(r.value.rows).toHaveLength(20);
    expect(r.value.points).toHaveLength(25);
    expect(r.value.points[20]).toEqual({ key: key(120), title: 'Place 120', latitude: null, longitude: null, page: 1 });
    const next = await c.handle({ type: 'library', filter, page: 1 });
    if (!next.ok) throw Error(next.error.message);
    expect(next.value.rows[0]?.place.key).toBe(r.value.points[20]?.key);
    expect(await c.handle({ type: 'export', filter, format: 'places-csv' })).toMatchObject({ value: { rows: 25 } });
  });

  it('rejects malformed queries without widening the export scope', () => {
    for (const command of [
      { type: 'library', page: -1, filter },
      { type: 'library', page: 0, filter: { ...filter, area: ['a', 'b'] } },
      { type: 'export', format: 'places-json', filter: { ...filter, phone: 'true' } },
    ]) expect(parseEnvelope({ gm2: 1, command }).ok).toBe(false);
  });
});
