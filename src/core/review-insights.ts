// What customers like and complain about, from the reviews already saved. Pure: one pass over a
// stream, memory bounded by the vocabulary and the number of months, never by the number of reviews.
import type { Review, ReviewInsights, StarCounts, TrendBucket, TrendPeriod, WordCount, WordGroup } from '../contract';

/** Words shown per rating group. */
export const TOP_WORDS = 12;
/** A word must appear in this many reviews of its group to be shown. */
export const MIN_WORD_REVIEWS = 2;

const ITALIAN = `a ad agli ai al alla alle allo anche ancora avere aveva avevo abbiamo hanno ha ho hai c che chi ci
come con contro cosa così cui da dagli dai dal dalla dalle dall dallo degli dei del della delle dell dello di dove
e è ed era erano essere fa fare fatto gli già ha hanno i il in io la le lei li lo loro lui ma me mi mia mie miei mio
molto molti molta molte ne nei nel nella nelle nell nello noi non nostro nostra o ogni per perché però più poi poco
qua quale quando quanto quella quelle quelli quello quest questa queste questi questo quell qui se sei si sia siamo
sono sta stata state stati stato su sua sue sui sul sulla sulle sull suo suoi te ti tra tu tua tuo tutto tutta tutti
tutte un una uno vi voi anch c'è cè sempre solo stesso altro altra altri altre dopo prima sempre ancora però nostri
nostre vostro vostra loro essere stato stata siete era erano sarà saranno sarebbe tanto tanta tanti tante troppo
veramente davvero proprio ecc etc ok nè né quindi oppure mentre invece quasi già ancora volta volte`;

const ENGLISH = `a about above after again against all am an and any are aren as at be because been before being
below between both but by can could couldn did didn do does doesn doing don down during each few for from further
had hadn has hasn have haven having he her here hers herself him himself his how i if in into is isn it its itself
just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she
should shouldn so some such than that the their theirs them themselves then there these they this those through to
too under until up very was wasn we were weren what when where which while who whom why will with won would wouldn
you your yours yourself yourselves also get got really one would us even ive im dont didnt its thats there theyre
youre wont cant isnt wasnt ll ve re`;

const STOP: ReadonlySet<string> = new Set(`${ITALIAN} ${ENGLISH}`.split(/\s+/).filter(Boolean));
const READ_LANGUAGES: ReadonlySet<string> = new Set(['it', 'en']);
const WORD = /\p{L}[\p{L}\p{M}]*/gu;

/** Lower-case words of a text, accents kept. */
export function words(text: string): string[] {
  return text.normalize('NFKC').toLocaleLowerCase().match(WORD) ?? [];
}

/**
 * Whether the words of a review are read. A known language decides; without one, the text must look
 * Italian or English: enough of its words are stop words of those languages.
 */
function readable(language: string | null, tokens: readonly string[]): boolean {
  const code = language?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (code !== '') return READ_LANGUAGES.has(code);
  if (tokens.length === 0) return false;
  const hits = tokens.filter((t) => STOP.has(t)).length;
  return tokens.length < 12 ? hits >= 1 : hits / tokens.length >= 0.1;
}

const isTerm = (w: string): boolean => w.length >= 3 && !STOP.has(w);

type Stars = [number, number, number, number, number];
type Month = { reviews: number; stars: Stars; replied: number };
type Group = { read: number; counts: Map<string, number> };

const emptyStars = (): Stars => [0, 0, 0, 0, 0];
const bump = (stars: Stars, rating: Review['rating']): void => { stars[rating - 1] = (stars[rating - 1] ?? 0) + 1; };
const monthIndex = (ms: number): number => {
  const d = new Date(ms);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
const monthStart = (index: number): number => Date.UTC(Math.floor(index / 12), index % 12, 1);

/** Months a trend period spans, chosen so the chart stays readable at 400 px. */
export function trendPeriod(first: number, last: number): TrendPeriod {
  const span = monthIndex(last) - monthIndex(first) + 1;
  return span <= 24 ? 'month' : span <= 96 ? 'quarter' : 'year';
}
const PERIOD_MONTHS: Readonly<Record<TrendPeriod, number>> = { month: 1, quarter: 3, year: 12 };

/** Collects reviews one at a time. `result` may be read at any point. */
export class InsightsBuilder {
  private reviews = 0;
  private readonly places = new Set<string>();
  private readonly stars = emptyStars();
  private replied = 0;
  private repliedLow = 0;
  private dated = 0;
  private first: number | null = null;
  private last: number | null = null;
  private readonly months = new Map<number, Month>();
  private withText = 0;
  private read = 0;
  private readonly low: Group = { read: 0, counts: new Map() };
  private readonly high: Group = { read: 0, counts: new Map() };

  add(r: Review): void {
    this.reviews++;
    this.places.add(r.placeKey);
    bump(this.stars, r.rating);
    const replied = r.ownerReply !== null;
    if (replied) this.replied++;
    if (replied && r.rating <= 2) this.repliedLow++;
    if (r.publishedAt !== null && Number.isFinite(r.publishedAt)) {
      this.dated++;
      this.first = this.first === null ? r.publishedAt : Math.min(this.first, r.publishedAt);
      this.last = this.last === null ? r.publishedAt : Math.max(this.last, r.publishedAt);
      const key = monthIndex(r.publishedAt);
      const month = this.months.get(key) ?? { reviews: 0, stars: emptyStars(), replied: 0 };
      month.reviews++;
      bump(month.stars, r.rating);
      if (replied) month.replied++;
      this.months.set(key, month);
    }
    if (r.text.trim() === '') return;
    this.withText++;
    const tokens = words(r.text);
    if (!readable(r.language, tokens)) return;
    this.read++;
    const group = r.rating <= 2 ? this.low : r.rating >= 4 ? this.high : null;
    if (group === null) return;
    group.read++;
    for (const term of new Set(tokens.filter(isTerm))) group.counts.set(term, (group.counts.get(term) ?? 0) + 1);
  }

  result(): ReviewInsights {
    const stars: StarCounts = [...this.stars];
    return {
      reviews: this.reviews,
      places: this.places.size,
      stars,
      replied: this.replied,
      repliedLow: this.repliedLow,
      dated: { reviews: this.dated, first: this.first, last: this.last },
      trend: this.trend(),
      text: { withText: this.withText, read: this.read, low: top(this.low), high: top(this.high) },
    };
  }

  private trend(): ReviewInsights['trend'] {
    if (this.first === null || this.last === null) return { period: 'month', buckets: [] };
    const period = trendPeriod(this.first, this.last);
    const size = PERIOD_MONTHS[period];
    const startOf = (m: number): number => m - (m % size);
    const from = startOf(monthIndex(this.first));
    const to = startOf(monthIndex(this.last));
    const buckets: TrendBucket[] = [];
    for (let m = from; m <= to; m += size) {
      const stars = emptyStars();
      let reviews = 0;
      let replied = 0;
      for (let k = m; k < m + size; k++) {
        const month = this.months.get(k);
        if (month === undefined) continue;
        reviews += month.reviews;
        replied += month.replied;
        month.stars.forEach((n, i) => { stars[i] = (stars[i] ?? 0) + n; });
      }
      buckets.push({ start: monthStart(m), reviews, stars, replied });
    }
    return { period, buckets };
  }
}

function top(group: Group): WordGroup {
  const ranked: WordCount[] = [];
  for (const [word, reviews] of group.counts) if (reviews >= MIN_WORD_REVIEWS) ranked.push({ word, reviews });
  ranked.sort((a, b) => b.reviews - a.reviews || a.word.localeCompare(b.word));
  return { read: group.read, words: ranked.slice(0, TOP_WORDS) };
}

/** The analysis of every review the stream yields. Reads it once, holds no review after adding it. */
export async function reviewInsights(reviews: AsyncIterable<Review> | Iterable<Review>): Promise<ReviewInsights> {
  const builder = new InsightsBuilder();
  for await (const r of reviews) builder.add(r);
  return builder.result();
}

/** Average stars of a set of counts, or null when it is empty. */
export function averageStars(stars: StarCounts): number | null {
  const n = stars.reduce((a, b) => a + b, 0);
  return n === 0 ? null : stars.reduce((sum, c, i) => sum + c * (i + 1), 0) / n;
}
