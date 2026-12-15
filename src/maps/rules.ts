// The stop rules of the Maps jobs, as pure functions of what a page brought.
import type { JobInputOf, LatLon, PlacePatch, ReviewDraft, ReviewId, SearchPage } from '../contract';
import { discRadiusKm, quadrants, withinKm } from './geometry';
import { SEARCH_PAGE_SIZE } from './requests';

/** The list stops growing at about 200 places (spike: 203 for a 22 km viewport). Reaching it means "there may be more". */
export const LIST_CAP = 200;
/** A cell splits at most twice: `7`, `7.2`, `7.2.1`. */
export const MAX_SPLIT_DEPTH = 2;
/** Pages in a row with no place inside the cell's own disc before the cell stops paging. */
export const MAX_FAR_PAGES = 2;

/** What a search page means for the list, from its size and offset. */
export function searchPageOf(places: readonly PlacePatch[], offset: number, pageSize = SEARCH_PAGE_SIZE): SearchPage {
  if (places.length < pageSize) return { places, next: null, saturated: false };
  const next = offset + pageSize;
  if (next >= LIST_CAP) return { places, next: null, saturated: true };
  return { places, next: String(next), saturated: false };
}

/** Offset of a search cursor. A missing or unreadable cursor is the first page. */
export function offsetOf(cursor: string | null): number {
  const n = cursor === null ? 0 : Number(cursor);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/** A cell job's cursor: the offset of the next page, and how many pages in a row fell outside the cell. */
export type CellCursor = { readonly offset: number; readonly far: number };

export function readCellCursor(cursor: string | null): CellCursor {
  const m = cursor === null ? null : /^(\d+)(?:~(\d+))?$/.exec(cursor);
  if (m === null || m[1] === undefined) return { offset: 0, far: 0 };
  return { offset: Number(m[1]), far: m[2] === undefined ? 0 : Number(m[2]) };
}

export const writeCellCursor = (c: CellCursor): string => (c.far === 0 ? String(c.offset) : `${c.offset}~${c.far}`);

export const hasPlaceInside = (places: readonly PlacePatch[], center: LatLon, radiusKm: number): boolean =>
  places.some((p) => {
    const lat = p.latitude ?? null;
    const lon = p.longitude ?? null;
    return lat !== null && lon !== null && withinKm(center, { lat, lon }, radiusKm);
  });

/** Pages in a row that brought nothing inside the cell, this page included. */
export function farPages(previous: number, places: readonly PlacePatch[], center: LatLon, zoom: number): number {
  return hasPlaceInside(places, center, discRadiusKm(center, zoom)) ? 0 : previous + 1;
}

export const tooFar = (far: number): boolean => far >= MAX_FAR_PAGES;

export const splitDepth = (cell: string): number => cell.split('.').length - 1;

/** The four children of a saturated cell, or none once the cell is as deep as a split goes. */
export function childCells(c: JobInputOf<'cell'>): JobInputOf<'cell'>[] {
  if (splitDepth(c.cell) >= MAX_SPLIT_DEPTH) return [];
  return quadrants(c.center, c.zoom).map((center, i) => ({ kind: 'cell', keyword: c.keyword, center, zoom: c.zoom + 1, cell: `${c.cell}.${i}` }));
}

/** What to keep of a reviews page, and whether to ask for the next one. */
export function takeReviews(
  page: { readonly reviews: readonly ReviewDraft[]; readonly next: string | null },
  o: { readonly room: number; readonly knownId: ReviewId | null },
): { readonly reviews: readonly ReviewDraft[]; readonly next: string | null } {
  const known = o.knownId === null ? -1 : page.reviews.findIndex((r) => r.reviewId === o.knownId);
  const fresh = known === -1 ? page.reviews : page.reviews.slice(0, known);
  const room = Math.max(0, o.room);
  const reviews = fresh.slice(0, room);
  const stop = known !== -1 || reviews.length >= room;
  return { reviews, next: stop ? null : page.next };
}
