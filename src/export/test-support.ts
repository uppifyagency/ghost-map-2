// Shared by the export tests only.
import { epoch, placeKeyFromCid, runId } from '../contract/ids';
import type { PlaceKey } from '../contract/ids';
import type { Bounds, Place, PlaceFields, Review, SearchStamp } from '../contract/model';
import type { ExportSource } from '../contract/ports';

const EMPTY_FIELDS: PlaceFields = {
  title: null, category: null, phone: null, website: null, websiteDomain: null, address: null,
  addressFormatted: null, postcode: null, city: null, province: null, countryCode: null, timezone: null,
  adminRegions: null, latitude: null, longitude: null, rating: null, reviewCount: null,
  reviewDistribution: null, reviewThemes: null, reviewSnippet: null, openingHours: null, hoursWeekly: null,
  openStatusShort: null, openStatusFull: null, description: null, claimStatus: null, lastUpdatedByOwner: null,
  googleMapsUrl: null, placeId: null, featureId: null, knowledgeGraphId: null, categoryNames: null,
  categoryCodes: null, searchResultType: null, priceRange: null, priceHistogram: null, reservationUrl: null,
  reservationDomain: null, primaryPhotoUrl: null, ownerName: null, ownerId: null, ownerPhotoUrl: null,
  serviceOptions: null, emails: null, pec: null, social: null, partitaIva: null, codiceFiscale: null,
};

export const keyOf = (cid: number): PlaceKey => {
  const key = placeKeyFromCid(String(cid));
  if (key === null) throw new Error(`bad cid ${cid}`);
  return key;
};

export const makePlace = (cid: number, over: Partial<Place> = {}): Place => ({
  ...EMPTY_FIELDS,
  key: keyOf(cid),
  epoch: epoch(1),
  source: 'maps',
  firstSeenAt: 1_765_000_000_000,
  updatedAt: 1_765_000_000_000,
  stamp: null,
  emailStatus: 'none',
  emailCheckedAt: null,
  reviewsFetched: 0,
  newestReviewId: null,
  ...over,
});

export const stamp = (lat: number, lon: number, radiusKm: number): SearchStamp => ({
  runId: runId('run-1'),
  shape: { kind: 'circle', center: { lat, lon }, radiusKm },
});

export const rectStamp = (bounds: Bounds): SearchStamp => ({ runId: runId('run-1'), shape: { kind: 'rect', bounds } });

async function* iterate<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) yield item;
}

export const sourceOf = (places: readonly Place[], reviews: readonly Review[] = []): ExportSource => ({
  places: () => iterate(places),
  reviews: () => iterate(reviews),
});

/** RFC 4180 reader, enough to read back what the exporters write. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/** Seeded PRNG (mulberry32), so a failing property run can be replayed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
