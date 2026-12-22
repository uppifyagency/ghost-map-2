import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, reviewId as asId, type Life, type JobInput, type PlaceKey, type ReviewDraft, type RunConfig, type Step } from '../contract';
import { Ledger, type CommitPolicy, type JobRow } from './ledger';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

const review = (place: PlaceKey, id: string): ReviewDraft => ({
  placeKey: place, reviewId: asId(id), rating: 4, text: `review ${id}`, language: 'en',
  publishedAt: 1_000, editedAt: null, ownerReply: null, author: null,
});

const step = (s: Partial<Step>): Step => ({ outcome: 'ok', places: [], reviews: [], spawn: [], events: [], next: { tag: 'done' }, ...s });

/** Follows the step's own `next`, as the engine's policy does for a handler that succeeds. */
const policy: CommitPolicy = {
  decide: (_job, s) => (s.next.tag === 'continue' ? { tag: 'continue', cursor: s.next.cursor } : { tag: 'done' }),
  stalled: () => false,
};

const center = { lat: 45, lon: 10 };
const areaConfig: RunConfig = { kind: 'area', label: 'Test', shape: { kind: 'circle', center, radiusKm: 1 }, spacingKm: 1, keywords: ['bar'] };

class Library {
  private now = 1_000_000;
  private constructor(readonly ledger: Ledger, public life: Life) {}

  static async open(): Promise<Library> {
    const ledger = await Ledger.open('gm2', new IDBFactory(), IDBKeyRange);
    return new Library(ledger, (await ledger.startLife(0)).life);
  }

  /** A new worker life, as after the worker was killed. */
  async restart(): Promise<void> {
    this.life = (await this.ledger.startLife(this.tick())).life;
  }

  tick(): number {
    return ++this.now;
  }

  async lease(): Promise<readonly JobRow[]> {
    const now = this.tick();
    return (await this.ledger.lease({ life: this.life, now, slots: () => () => true, token: () => `t${now}`, until: () => now + 60_000 })).jobs;
  }

  async commit(job: JobRow, s: Step): Promise<string> {
    const { epoch } = await this.ledger.meta();
    if (job.lease === null) throw new Error('not leased');
    const r = await this.ledger.commit({ life: this.life, epoch, jobId: job.id, lease: job.lease, now: this.tick(), host: 'test', policy, step: s });
    return r.tag === 'committed' ? 'committed' : r.reason;
  }

  async run(config: RunConfig, jobs: readonly JobInput[], stepFor: (input: JobInput, page: number) => Step): Promise<void> {
    await this.ledger.createRun(config, this.tick(), () => jobs);
    for (let page = 0; ; page++) {
      const leased = await this.lease();
      if (leased.length === 0) return;
      for (const job of leased) expect(await this.commit(job, stepFor(job.input, page))).toBe('committed');
    }
  }

  async places(n: number, from = 0): Promise<void> {
    const keys = Array.from({ length: n }, (_, i) => key(from + i));
    await this.run(areaConfig, [{ kind: 'cell', center, zoom: 14, cell: '0', keyword: 'bar' }], () =>
      step({ places: keys.map((k, i) => ({ key: k, source: 'maps', title: `Bar ${from + i}`, latitude: 45, longitude: 10 })) }));
  }

  async reviews(pages: (place: PlaceKey, page: number) => readonly ReviewDraft[], keys: readonly PlaceKey[], pageCount: number): Promise<void> {
    await this.run({ kind: 'reviews', perPlace: 50, scope: 'all' }, keys.map((placeKey) => ({ kind: 'reviews', placeKey, limit: 50 })), (input, page) => {
      if (input.kind !== 'reviews') throw new Error('kind');
      return step({ reviews: pages(input.placeKey, page), next: page + 1 < pageCount ? { tag: 'continue', cursor: `p${page + 1}` } : { tag: 'done' } });
    });
  }

  /** The counts the panel shows, next to a recount of every review row. */
  async counts(): Promise<{ shown: unknown; truth: unknown }> {
    const rows = await this.ledger.snapshotRows(0);
    const byPlace = new Map<PlaceKey, number>();
    for await (const r of this.ledger.reviews()) byPlace.set(r.placeKey, (byPlace.get(r.placeKey) ?? 0) + 1);
    const sorted = (m: ReadonlyMap<PlaceKey, number>) => [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    return {
      shown: { total: rows.reviewCount, byPlace: sorted(rows.reviewsByPlace) },
      truth: { total: [...byPlace.values()].reduce((a, b) => a + b, 0), byPlace: sorted(byPlace) },
    };
  }
}

const exact = async (lib: Library, total: number): Promise<void> => {
  const { shown, truth } = await lib.counts();
  expect(shown).toEqual(truth);
  expect(shown).toMatchObject({ total });
};

describe('review counts in the snapshot', () => {
  it('stay exact after a repeated download and pages that overlap', async () => {
    const lib = await Library.open();
    await lib.places(4);
    const keys = [key(0), key(1), key(2)];
    // Page 1 repeats two reviews of page 0, as a list that moved under the reader does.
    await lib.reviews((p, page) => (page === 0 ? [review(p, 'a'), review(p, 'b'), review(p, 'c')] : [review(p, 'b'), review(p, 'c'), review(p, 'd')]), keys, 2);
    await exact(lib, 12);
    await lib.reviews((p) => [review(p, 'a'), review(p, 'b'), review(p, 'e')], keys, 1);
    await exact(lib, 15);
  });

  it('stay exact after a restore, a stopped run, a lost lease, Clean up and Delete everything', async () => {
    const lib = await Library.open();
    await lib.places(3);
    await lib.reviews((p) => [review(p, 'a'), review(p, 'b')], [key(0), key(1)], 1);
    await exact(lib, 4);

    // A restore brings reviews for a known place, a new place, and a place the file does not hold.
    // The restore handler turns its batch into this step.
    const restoreStep = step({ places: [{ key: key(9), source: 'maps', title: 'Restored' }], reviews: [review(key(0), 'a'), review(key(0), 'z'), review(key(9), 'r'), review(key(77), 'lost')] });
    await lib.ledger.createRun({ kind: 'restore', fileName: 'backup.jsonl', declaredRows: 5 }, lib.tick(), () => [{ kind: 'restore-batch', places: [], reviews: [] }]);
    const [restoreJob] = await lib.lease();
    if (restoreJob === undefined) throw new Error('no restore job');
    expect(await lib.commit(restoreJob, restoreStep)).toBe('committed');
    await exact(lib, 6);

    // A run stopped after its lease: the late answer is refused and nothing is counted.
    const stopped = await lib.ledger.createRun({ kind: 'reviews', perPlace: 50, scope: 'all' }, lib.tick(), () => [{ kind: 'reviews', placeKey: key(2), limit: 50 }]);
    const [late] = await lib.lease();
    if (late === undefined) throw new Error('no lease');
    await lib.ledger.setRunStatus(stopped, 'stop', lib.tick());
    expect(await lib.commit(late, step({ reviews: [review(key(2), 'x')] }))).not.toBe('committed');
    await exact(lib, 6);

    // A worker killed mid-download: the next life takes the job back and the old answer is refused.
    await lib.ledger.createRun({ kind: 'reviews', perPlace: 50, scope: 'all' }, lib.tick(), () => [{ kind: 'reviews', placeKey: key(2), limit: 50 }]);
    const [orphan] = await lib.lease();
    if (orphan === undefined) throw new Error('no lease');
    const killed = lib.life;
    await lib.restart();
    const { epoch } = await lib.ledger.meta();
    const refused = await lib.ledger.commit({ life: killed, epoch, jobId: orphan.id, lease: orphan.lease ?? '', now: lib.tick(), host: 'test', policy, step: step({ reviews: [review(key(2), 'x')] }) });
    expect(refused.tag).toBe('refused');
    const [again] = await lib.lease();
    if (again === undefined) throw new Error('no second lease');
    expect(await lib.commit(again, step({ reviews: [review(key(2), 'x'), review(key(2), 'y')] }))).toBe('committed');
    await exact(lib, 8);

    // Clean up removes the places first seen before the cutoff, with their reviews.
    await lib.places(1, 20);
    await lib.reviews((p) => [review(p, 'n')], [key(20)], 1);
    const firstOfNew = (await lib.ledger.place(key(20)))?.firstSeenAt ?? 0;
    await exact(lib, 9);
    expect(await lib.ledger.cleanup(firstOfNew, false)).toBe(4);
    await exact(lib, 1);

    await lib.ledger.clear(false);
    await exact(lib, 0);
    await lib.places(1, 30);
    await lib.reviews((p) => [review(p, 'q')], [key(30)], 1);
    await exact(lib, 1);
  });
});
