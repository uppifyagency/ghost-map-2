import { describe, expect, it } from 'vitest';
import { epoch, placeKeyFromCid, reviewId as asId, runId, type LibraryFilter, type PlaceKey, type PlacePatch, type Review, type ReviewDraft } from '../contract';
import { exporter } from '../export';
import { parseEnvelope } from '../shell/envelope';
import { InsightsBuilder, reviewInsights, trendPeriod, words } from './review-insights';
import { Harness, boot } from './test-kit';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

const day = (y: number, m: number, d = 15): number => Date.UTC(y, m - 1, d);
let next = 0;
function review(over: Partial<ReviewDraft> = {}): ReviewDraft {
  return {
    placeKey: key(1), reviewId: asId(`r${++next}`), rating: 5, text: '', language: null,
    publishedAt: null, editedAt: null, ownerReply: null, author: null, ...over,
  };
}
const stored = (d: ReviewDraft): Review => ({ ...d, epoch: epoch(1), fetchedAt: 0 });

describe('reviewInsights: one pass over a stream', () => {
  it('counts stars, replies and dates, and leaves undated reviews out of the trend only', async () => {
    const all = [
      review({ rating: 5, publishedAt: day(2025, 1), ownerReply: { text: 'Thanks', at: null } }),
      review({ rating: 4, publishedAt: day(2025, 3) }),
      review({ rating: 1, publishedAt: day(2025, 3), ownerReply: { text: 'Sorry', at: null } }),
      review({ rating: 2 }),
      review({ rating: 3, placeKey: key(2) }),
    ].map(stored);
    const r = await reviewInsights(all);
    expect(r).toMatchObject({
      reviews: 5, places: 2, stars: [1, 1, 1, 1, 1], replied: 2, repliedLow: 1,
      dated: { reviews: 3, first: day(2025, 1), last: day(2025, 3) },
    });
    expect(r.trend.period).toBe('month');
    expect(r.trend.buckets.map((b) => [new Date(b.start).toISOString().slice(0, 7), b.reviews, b.replied, b.stars])).toEqual([
      ['2025-01', 1, 1, [0, 0, 0, 0, 1]],
      ['2025-02', 0, 0, [0, 0, 0, 0, 0]],
      ['2025-03', 2, 1, [1, 0, 0, 1, 0]],
    ]);
  });

  it('counts a word once per review, skips stop words, and reads only Italian and English text', async () => {
    const all = [
      review({ rating: 5, language: 'it', text: 'Personale gentile, gentile davvero! Pizza ottima.' }),
      review({ rating: 4, language: 'en', text: 'The staff is kind and the pizza is great' }),
      review({ rating: 5, language: 'en-GB', text: 'Great pizza, great staff' }),
      review({ rating: 5, text: 'La pizza è ottima e il personale è gentile' }),
      review({ rating: 5, language: 'de', text: 'Pizza pizza pizza sehr gut' }),
      review({ rating: 5, text: 'Pizza sehr gut und freundlich' }),
      review({ rating: 4, text: 'Great pizza and friendly staff' }),
      review({ rating: 1, language: 'it', text: "Attesa lunghissima, servizio lento. L'attesa è stata infinita" }),
      review({ rating: 2, language: 'it', text: 'Servizio lento e attesa lunga' }),
      review({ rating: 3, language: 'it', text: 'Pizza nella media, servizio lento' }),
      review({ rating: 1, text: '   ' }),
    ].map(stored);
    const r = await reviewInsights(all);
    expect(r.text).toMatchObject({ withText: 10, read: 8 });
    expect(r.text.high.read).toBe(5);
    expect(r.text.high.words).toEqual([
      { word: 'pizza', reviews: 5 },
      { word: 'great', reviews: 3 },
      { word: 'staff', reviews: 3 },
      { word: 'gentile', reviews: 2 },
      { word: 'ottima', reviews: 2 },
      { word: 'personale', reviews: 2 },
    ]);
    expect(r.text.low).toEqual({ read: 2, words: [{ word: 'attesa', reviews: 2 }, { word: 'lento', reviews: 2 }, { word: 'servizio', reviews: 2 }] });
  });

  it('widens the trend period with the span, and keeps every period in between', () => {
    expect(trendPeriod(day(2024, 1), day(2025, 12))).toBe('month');
    expect(trendPeriod(day(2018, 1), day(2025, 12))).toBe('quarter');
    expect(trendPeriod(day(2010, 1), day(2025, 12))).toBe('year');
    const b = new InsightsBuilder();
    b.add(stored(review({ publishedAt: day(2012, 2) })));
    b.add(stored(review({ publishedAt: day(2025, 11) })));
    const { trend } = b.result();
    expect(trend.period).toBe('year');
    expect(trend.buckets).toHaveLength(14);
    expect(trend.buckets.reduce((n, x) => n + x.reviews, 0)).toBe(2);
  });

  it('splits elisions and keeps accents', () => {
    expect(words("Dell'acqua è PIÙ buona, perché")).toEqual(['dell', 'acqua', 'è', 'più', 'buona', 'perché']);
  });

  it('handles 50,000 reviews from a generator without holding them', async () => {
    const texts = ['Ottimo servizio e personale gentile', 'Slow service and rude staff', 'Prezzi alti, attesa lunga'];
    function* stream(): Generator<Review> {
      for (let i = 0; i < 50_000; i++) {
        const rating = ((i % 5) + 1) as Review['rating'];
        yield stored(review({ rating, text: texts[i % 3] ?? '', language: i % 3 === 1 ? 'en' : 'it', publishedAt: i % 7 === 0 ? null : day(2020 + (i % 5), (i % 12) + 1) }));
      }
    }
    const r = await reviewInsights(stream());
    expect(r.reviews).toBe(50_000);
    expect(r.stars).toEqual([10_000, 10_000, 10_000, 10_000, 10_000]);
    expect(r.dated.reviews).toBe(50_000 - Math.ceil(50_000 / 7));
    expect(r.trend.buckets.reduce((n, x) => n + x.reviews, 0)).toBe(r.dated.reviews);
  });
});

describe('review-insights command', () => {
  const filter: LibraryFilter = { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false };

  async function seeded(places: readonly PlacePatch[], reviews: readonly ReviewDraft[]): Promise<Harness> {
    const h = new Harness();
    await boot(h);
    const r = await h.live().commands.handle({ type: 'restore-backup', fileName: 'b.jsonl', text: JSON.stringify({ places, reviews }) });
    if (!r.ok) throw new Error(r.error.message);
    for (let i = 0; i < 4; i++) {
      await h.time.advance(0);
      await h.settle();
    }
    return h;
  }

  it('reads one business, or the reviews the filtered library would export', async () => {
    const far = { runId: runId('run-far'), shape: { kind: 'circle', center: { lat: 0, lon: 0 }, radiusKm: 1 } } as const;
    const places: PlacePatch[] = [
      { key: key(1), source: 'maps', title: 'Pizzeria Uno', latitude: 45, longitude: 13 },
      { key: key(2), source: 'maps', title: 'Bar Due', latitude: 45, longitude: 13 },
      { key: key(3), source: 'maps', title: 'Pizzeria Fuori', latitude: 45, longitude: 13, stamp: far },
    ];
    const reviews = [
      review({ placeKey: key(1), rating: 5 }), review({ placeKey: key(1), rating: 4 }),
      review({ placeKey: key(2), rating: 1 }),
      review({ placeKey: key(3), rating: 2 }),
    ];
    const h = await seeded(places, reviews);
    const one = await h.live().commands.handle({ type: 'review-insights', scope: { tag: 'place', placeKey: key(1) } });
    expect(one).toMatchObject({ ok: true, value: { reviews: 2, places: 1, stars: [0, 0, 0, 1, 1] } });
    const all = await h.live().commands.handle({ type: 'review-insights', scope: { tag: 'library', filter } });
    expect(all).toMatchObject({ ok: true, value: { reviews: 3, places: 2, stars: [1, 0, 0, 1, 1] } });
    const pizza = await h.live().commands.handle({ type: 'review-insights', scope: { tag: 'library', filter: { ...filter, query: 'pizzeria' } } });
    expect(pizza).toMatchObject({ ok: true, value: { reviews: 2, places: 1 } });
    const { rows, reviews: bodies } = await h.live().ledger.libraryRows(null, () => true, true);
    const csv = await exporter.run({ format: 'reviews-csv', now: 0, source: {
      async *places() { for (const row of rows) yield row.place; },
      async *reviews() { yield* bodies; },
    } });
    expect(csv.rows).toBe(3);
  });

  it('crosses the panel boundary only with a valid scope', () => {
    expect(parseEnvelope({ gm2: 1, command: { type: 'review-insights', scope: { tag: 'place', placeKey: 'cid:12' } } }).ok).toBe(true);
    expect(parseEnvelope({ gm2: 1, command: { type: 'review-insights', scope: { tag: 'library', filter } } }).ok).toBe(true);
    expect(parseEnvelope({ gm2: 1, command: { type: 'review-insights', scope: { tag: 'place', placeKey: '../x' } } }).ok).toBe(false);
    expect(parseEnvelope({ gm2: 1, command: { type: 'review-insights', scope: { tag: 'other' } } }).ok).toBe(false);
  });
});
