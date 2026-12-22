// What changed about a saved business between two Maps answers, and when.
import type { PlaceKey } from './ids';

/** The fields whose history is kept. `openStatus` is Maps' short open state (`openStatusShort`). */
export const TRACKED_FIELDS = ['title', 'rating', 'reviewCount', 'phone', 'website', 'openStatus'] as const;
export type TrackedField = (typeof TRACKED_FIELDS)[number];

/**
 * One new value of one field. An empty value on either side is never a change, and neither is the
 * first value a place gets. Values that only differ in how they are written are the same value:
 * see `sameTracked` in `src/core/changes.ts`.
 */
export type PlaceChange = { readonly placeKey: PlaceKey; readonly at: number } & (
  | { readonly field: 'rating' | 'reviewCount'; readonly from: number; readonly to: number }
  | { readonly field: 'title' | 'phone' | 'website' | 'openStatus'; readonly from: string; readonly to: string }
);

export const CHANGE_LIMITS = {
  /** Rows kept per business. The oldest go first. */
  perPlace: 50,
  /** What "recently changed" means in the library filter. */
  recentDays: 30,
} as const;
