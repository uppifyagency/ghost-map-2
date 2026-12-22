// What the panel shows about the reviews already saved, computed on demand and never in the snapshot.
import type { PlaceKey } from './ids';
import type { LibraryFilter } from './library';

/** One business, or the library with its current filter (the reviews its filtered export would hold). */
export type InsightScope =
  | { readonly tag: 'place'; readonly placeKey: PlaceKey }
  | { readonly tag: 'library'; readonly filter: LibraryFilter };

/** Reviews per star rating. Index 0 is one star, index 4 is five stars. */
export type StarCounts = readonly [number, number, number, number, number];

export type TrendPeriod = 'month' | 'quarter' | 'year';

/** One period of the trend. `start` is the first millisecond of the period, UTC. */
export type TrendBucket = {
  readonly start: number;
  readonly reviews: number;
  readonly stars: StarCounts;
  readonly replied: number;
};

/** A word, and how many reviews of the group contain it at least once. */
export type WordCount = { readonly word: string; readonly reviews: number };

/** Words of the reviews of one rating group. `read` counts the reviews whose words were read. */
export type WordGroup = { readonly read: number; readonly words: readonly WordCount[] };

export type ReviewInsights = {
  /** Every review the figures below are based on. */
  readonly reviews: number;
  readonly places: number;
  readonly stars: StarCounts;
  /** Reviews with an answer from the owner. */
  readonly replied: number;
  /** Replies among the reviews of one and two stars. */
  readonly repliedLow: number;
  /** Reviews with a publication date, and the oldest and newest date among them. Only these make the trend. */
  readonly dated: { readonly reviews: number; readonly first: number | null; readonly last: number | null };
  /** Every period from the first dated review to the last, empty periods included. */
  readonly trend: { readonly period: TrendPeriod; readonly buckets: readonly TrendBucket[] };
  readonly text: {
    /** Reviews with any text. */
    readonly withText: number;
    /** Reviews with text in Italian or English: the only ones whose words are counted. */
    readonly read: number;
    /** One and two stars. */
    readonly low: WordGroup;
    /** Four and five stars. */
    readonly high: WordGroup;
  };
};
