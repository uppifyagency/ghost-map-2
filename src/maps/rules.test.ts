import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, reviewId, type PlacePatch, type ReviewDraft } from '../contract';
import { haversineKm } from '../core/geo';
import { must } from './fixtures';
import { discRadiusKm, viewport } from './geometry';
import {
  childCells,
  farPages,
  LIST_CAP,
  offsetOf,
  readCellCursor,
  searchPageOf,
  takeReviews,
  tooFar,
  writeCellCursor,
} from './rules';

const MODENA = { lat: 44.6471, lon: 10.9252 };
const key = must(placeKeyFromCid('1'));
const at = (lat: number, lon: number): PlacePatch => ({ key, source: 'maps', latitude: lat, longitude: lon });
const twenty = (p: PlacePatch): PlacePatch[] => Array.from({ length: 20 }, () => p);

describe('search page: end and cap', () => {
  it('a short page is the end of the list', () => {
    expect(searchPageOf([at(1, 1)], 200)).toEqual({ places: [at(1, 1)], next: null, saturated: false });
    expect(searchPageOf([], 400)).toMatchObject({ next: null, saturated: false });
  });

  it('a full page points at the next offset', () => {
    expect(searchPageOf(twenty(at(1, 1)), 0).next).toBe('20');
    expect(searchPageOf(twenty(at(1, 1)), 160).next).toBe('180');
  });

  it('a full page that reaches the cap is saturated, with no next page', () => {
    expect(searchPageOf(twenty(at(1, 1)), LIST_CAP - 20)).toMatchObject({ next: null, saturated: true });
  });

  it('reads a cursor as an offset, a bad one as the first page', () => {
    expect([offsetOf(null), offsetOf('40'), offsetOf('x'), offsetOf('-20')]).toEqual([0, 40, 0, 0]);
  });
});

describe('cell cursor and the far-pages rule', () => {
  it('round-trips offset and the count of far pages', () => {
    for (const c of [{ offset: 0, far: 0 }, { offset: 40, far: 1 }]) expect(readCellCursor(writeCellCursor(c))).toEqual(c);
    expect(writeCellCursor({ offset: 40, far: 0 })).toBe('40');
    expect(readCellCursor(null)).toEqual({ offset: 0, far: 0 });
  });

  it('counts pages in a row with no place inside the cell and stops at two', () => {
    const inside = [at(MODENA.lat + 0.01, MODENA.lon)];
    const outside = [at(44.07, 10.48)];
    expect(discRadiusKm(MODENA, 14)).toBeGreaterThan(4);
    expect(discRadiusKm(MODENA, 14)).toBeLessThan(4.5);
    expect(farPages(0, outside, MODENA, 14)).toBe(1);
    expect(farPages(1, outside, MODENA, 14)).toBe(2);
    expect(farPages(1, inside, MODENA, 14)).toBe(0);
    expect(farPages(0, [{ key, source: 'maps' }], MODENA, 14)).toBe(1);
    expect([tooFar(1), tooFar(2)]).toEqual([false, true]);
  });
});

describe('split of a saturated cell', () => {
  const cell = { kind: 'cell', keyword: 'idraulico', center: MODENA, zoom: 14, cell: '7' } as const;

  it('makes four children one zoom closer, centered in the quadrants of the viewport', () => {
    const kids = childCells(cell);
    expect(kids.map((k) => [k.cell, k.zoom, k.keyword])).toEqual([0, 1, 2, 3].map((i) => [`7.${i}`, 15, 'idraulico']));
    const v = viewport(MODENA, 14);
    for (const k of kids) {
      expect(haversineKm(MODENA, k.center)).toBeCloseTo(Math.hypot(v.widthKm, v.heightKm) / 4, 3);
      expect(Math.abs(k.center.lat - MODENA.lat)).toBeGreaterThan(0);
    }
    expect(new Set(kids.map((k) => `${k.center.lat.toFixed(5)},${k.center.lon.toFixed(5)}`)).size).toBe(4);
  });

  it('stops splitting at depth 2', () => {
    expect(childCells({ ...cell, cell: '7.1' })).toHaveLength(4);
    expect(childCells({ ...cell, cell: '7.1.3' })).toEqual([]);
  });
});

describe('reviews stop rules', () => {
  const r = (id: string): ReviewDraft => ({
    placeKey: key,
    reviewId: reviewId(id),
    rating: 5,
    text: '',
    language: null,
    publishedAt: 1,
    editedAt: null,
    ownerReply: null,
    author: null,
  });
  const page = { reviews: ['a', 'b', 'c', 'd'].map(r), next: 'T' };

  it('stops at the first review already known, keeping the ones before it', () => {
    expect(takeReviews(page, { room: 50, knownId: reviewId('c') })).toEqual({ reviews: [r('a'), r('b')], next: null });
    expect(takeReviews(page, { room: 50, knownId: reviewId('a') })).toEqual({ reviews: [], next: null });
  });

  it('stops at the limit', () => {
    expect(takeReviews(page, { room: 3, knownId: null })).toEqual({ reviews: [r('a'), r('b'), r('c')], next: null });
    expect(takeReviews(page, { room: 4, knownId: null })).toEqual({ reviews: page.reviews, next: null });
  });

  it('goes on while there is room and a token, and stops at the end', () => {
    expect(takeReviews(page, { room: 5, knownId: reviewId('zzz') })).toEqual({ reviews: page.reviews, next: 'T' });
    expect(takeReviews({ ...page, next: null }, { room: 50, knownId: null }).next).toBeNull();
  });
});
