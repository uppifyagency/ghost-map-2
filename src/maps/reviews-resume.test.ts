// A reviews download that stopped half way is completed by the next normal download.
import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, reviewId as asId, type PlaceKey, type ReviewDraft, type RunConfig, type RunId } from '../contract';
import { Harness, boot, refusal, start, testHandlers } from '../core/test-kit';
import { reviewsHandler } from './handlers';

const PAGE = 10;

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};
const P = key(77);

const review = (n: number): ReviewDraft => ({
  placeKey: P, reviewId: asId(`v${n}`), rating: 5, text: `t${n}`, language: 'en', publishedAt: 1e12 + n * 1000, editedAt: null, ownerReply: null, author: null,
});

/** Google's list for the place, newest first: `v{top}` down to `v1`. */
class Listing {
  constructor(public top: number) {}
  ids(n: number): string[] {
    return Array.from({ length: Math.min(n, this.top) }, (_, i) => `v${this.top - i}`);
  }
  page(cursor: string | null): readonly ReviewDraft[] {
    const o = Number(cursor ?? 0);
    return Array.from({ length: this.top }, (_, i) => review(this.top - i)).slice(o, o + PAGE);
  }
  next(cursor: string | null): string | null {
    const o = Number(cursor ?? 0) + PAGE;
    return o < this.top ? String(o) : null;
  }
}

async function setup(listing: Listing): Promise<Harness> {
  const h = new Harness(testHandlers({ reviews: reviewsHandler }));
  await boot(h);
  h.wire.reviewsFor = (_k, cursor) => listing.page(cursor);
  const r = await h.live().commands.handle({ type: 'restore-backup', fileName: 'b.json', text: JSON.stringify({ places: [{ key: P, source: 'maps', featureId: '0x1:0x4d' }], reviews: [] }) });
  if (!r.ok) throw new Error(r.error.message);
  await step(h);
  return h;
}

async function step(h: Harness): Promise<void> {
  await h.settle();
  await h.time.advance(0);
  await h.settle();
}

/** Answers reviews pages until none is asked for, or `limit` pages. Returns how many were answered. */
async function serve(h: Harness, listing: Listing, limit = Infinity, answer?: (n: number) => 'fail' | 'page'): Promise<number> {
  let n = 0;
  while (n < limit) {
    await step(h);
    const call = h.wire.open.find((c) => c.kind === 'reviews');
    if (call === undefined) break;
    n++;
    call.settle(answer?.(n) === 'fail' ? refusal('parse_error') : { ok: true, next: listing.next(call.cursor) });
  }
  await step(h);
  return n;
}

const reviews = (perPlace: number, scope: Extract<RunConfig, { kind: 'reviews' }>['scope']): RunConfig => ({ kind: 'reviews', perPlace, scope });

async function stop(h: Harness, runId: RunId): Promise<void> {
  const r = await h.live().commands.handle({ type: 'stop-run', runId });
  if (!r.ok) throw new Error(r.error.message);
  await step(h);
}

async function stored(h: Harness): Promise<string[]> {
  const ids: string[] = [];
  for await (const r of h.live().ledger.reviews()) ids.push(r.reviewId);
  return ids;
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

describe('an interrupted reviews download', () => {
  it.each(['all', 'without-reviews'] as const)('stopped after 20 of 50 is completed by the next "%s" download', async (scope) => {
    const listing = new Listing(60);
    const h = await setup(listing);
    const first = await start(h, reviews(50, 'all'));
    await serve(h, listing, 2);
    await stop(h, first);
    expect(await stored(h)).toHaveLength(20);

    await start(h, reviews(50, scope));
    await serve(h, listing);
    const ids = await stored(h);
    expect(ids).toHaveLength(50);
    expect(sorted(ids)).toEqual(sorted(listing.ids(50)));
    expect((await h.live().ledger.place(P))?.reviewsFetched).toBe(50);
  });

  it('that ended on a failed page is completed by the next download', async () => {
    const listing = new Listing(60);
    const h = await setup(listing);
    await start(h, reviews(50, 'all'));
    await serve(h, listing, Infinity, (n) => (n === 3 ? 'fail' : 'page'));
    expect(await stored(h)).toHaveLength(20);

    await start(h, reviews(50, 'all'));
    await serve(h, listing);
    expect(sorted(await stored(h))).toEqual(sorted(listing.ids(50)));
  });

  it('fills the hole left under reviews that arrived while it was stopped', async () => {
    const listing = new Listing(60);
    const h = await setup(listing);
    await start(h, reviews(20, 'all'));
    await serve(h, listing);
    expect(sorted(await stored(h))).toEqual(sorted(listing.ids(20)));

    listing.top = 75;
    const second = await start(h, reviews(20, 'all'));
    await serve(h, listing, 1);
    await stop(h, second);

    await start(h, reviews(20, 'all'));
    await serve(h, listing);
    const ids = await stored(h);
    expect(ids).toEqual(expect.arrayContaining(listing.ids(20)));
    expect(ids).toHaveLength(new Set(ids).size);
  });

  it('then completed asks for nothing more on the next download', async () => {
    const listing = new Listing(60);
    const h = await setup(listing);
    const first = await start(h, reviews(50, 'all'));
    await serve(h, listing, 2);
    await stop(h, first);
    await start(h, reviews(50, 'all'));
    await serve(h, listing);

    await start(h, reviews(50, 'without-reviews'));
    expect(await serve(h, listing)).toBe(0);
    await start(h, reviews(50, 'all'));
    expect(await serve(h, listing)).toBe(1);
    expect(await stored(h)).toHaveLength(50);
  });
});

describe('a complete reviews download', () => {
  it('stays one page for "all" when the limit is raised from 20 to 50', async () => {
    const listing = new Listing(60);
    const h = await setup(listing);
    await start(h, reviews(20, 'all'));
    expect(await serve(h, listing)).toBe(2);

    await start(h, reviews(50, 'all'));
    expect(await serve(h, listing)).toBe(1);
    expect(await stored(h)).toHaveLength(20);
  });

  it('that reached the end of a short list stays one page', async () => {
    const listing = new Listing(15);
    const h = await setup(listing);
    await start(h, reviews(50, 'all'));
    expect(await serve(h, listing)).toBe(2);
    listing.top = 17;
    await start(h, reviews(50, 'all'));
    expect(await serve(h, listing)).toBe(1);
    expect(await stored(h)).toHaveLength(17);
  });
});
