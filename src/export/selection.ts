// The one rule for what leaves the extension.
import type { Annotation } from '../contract/annotations';
import type { LibraryFilter } from '../contract/library';
import type { AreaShape, LatLon, Place } from '../contract/model';
import type { Selection } from '../contract/ports';
import { finalize, isBlacklistedDomain, isUsableAddress, rankEmails, splitRaw } from './emails';

const EARTH_RADIUS_KM = 6371;
const rad = (deg: number): number => (deg * Math.PI) / 180;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const isLat = (v: number | null): v is number => v !== null && Number.isFinite(v) && Math.abs(v) <= 90;
const isLon = (v: number | null): v is number => v !== null && Number.isFinite(v) && Math.abs(v) <= 180;

const isPoint = (p: LatLon): boolean => isLat(p.lat) && isLon(p.lon);

const centerOf = (shape: AreaShape): LatLon => {
  switch (shape.kind) {
    case 'circle':
      return shape.center;
    case 'rect':
      return { lat: (shape.bounds.south + shape.bounds.north) / 2, lon: (shape.bounds.west + shape.bounds.east) / 2 };
  }
};

const whereFound = (place: Place): { readonly shape: AreaShape; readonly at: LatLon } | null => {
  const s = place.stamp;
  if (s === null || !isLat(place.latitude) || !isLon(place.longitude)) return null;
  return { shape: s.shape, at: { lat: place.latitude, lon: place.longitude } };
};

/** Distance from the center of the area search that found the place, or null when it cannot be judged. */
export function distanceFromCenterKm(place: Place): number | null {
  const w = whereFound(place);
  if (w === null) return null;
  const c = centerOf(w.shape);
  return isPoint(c) ? haversineKm(c.lat, c.lon, w.at.lat, w.at.lon) : null;
}

/** True outside the area of the search that found the place, false inside, null when it cannot be judged. */
export function outsideArea(place: Place): boolean | null {
  return place.stamp === null ? null : outsideShape(place.stamp.shape, place.latitude, place.longitude);
}

/** True when the point lies outside `shape`, false inside, null when it cannot be judged. */
export function outsideShape(shape: AreaShape, lat: number | null, lon: number | null): boolean | null {
  if (!isLat(lat) || !isLon(lon)) return null;
  switch (shape.kind) {
    case 'circle': {
      const { center, radiusKm } = shape;
      if (!isPoint(center) || !Number.isFinite(radiusKm)) return null;
      return haversineKm(center.lat, center.lon, lat, lon) > radiusKm;
    }
    case 'rect': {
      const { south, west, north, east } = shape.bounds;
      if (![south, west, north, east].every(Number.isFinite)) return null;
      return lat < south || lat > north || lon < west || lon > east;
    }
  }
}

const siteDomain = (place: Place): string => {
  if (place.websiteDomain) return place.websiteDomain;
  try {
    return place.website ? new URL(place.website).hostname : '';
  } catch {
    return '';
  }
};

const ranked = (place: Place): { emails: string[]; pec: string[] } => rankEmails(splitRaw(place.emails), siteDomain(place));

export type ExportSelection = Selection & {
  /** Certified addresses for the PEC column: blacklist only, as a one-letter local part is valid there. */
  pecOf(place: Place): readonly string[];
};

export const selection: ExportSelection = {
  includes(place) {
    return outsideArea(place) !== true;
  },
  emailsOf(place) {
    return selection.includes(place) ? finalize(ranked(place).emails.filter(isUsableAddress)) : [];
  },
  pecOf(place) {
    if (!selection.includes(place)) return [];
    const all = [...ranked(place).pec, ...splitRaw(place.pec)];
    return finalize(all.filter((e) => !isBlacklistedDomain(e.toLowerCase().split('@')[1] ?? '')));
  },
};

/** Whether what the user wrote about a business passes the status and tag filters. */
function annotationMatches(filter: LibraryFilter): (a: Annotation | undefined) => boolean {
  const contact = filter.contact ?? 'all';
  const tag = (filter.tag ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return (a) => {
    const status = a?.status ?? null;
    if (contact === 'none' ? status !== null : contact !== 'all' && status !== contact) return false;
    return tag === '' || (a?.tags ?? []).some((t) => t.toLowerCase() === tag);
  };
}

/** Narrow the archive before applying the common export rules. */
export function libraryMatches(filter: LibraryFilter): (place: Place, annotation?: Annotation) => boolean {
  const tokens = filter.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const annotated = annotationMatches(filter);
  return (p, annotation) => {
    if (!annotated(annotation)) return false;
    if (filter.source !== 'all' && p.source !== filter.source) return false;
    if ((filter.phone && !p.phone) || (filter.website && !p.website) || (filter.reviews && !p.reviewsFetched)) return false;
    if (filter.email !== 'all' && (selection.emailsOf(p).length > 0) !== (filter.email === 'with')) return false;
    if (!tokens.length) return true;
    const text = [p.key, p.title, p.category, p.address, p.addressFormatted, p.city, p.province, p.postcode,
      p.countryCode, p.phone, p.website, p.websiteDomain, ...selection.emailsOf(p), ...selection.pecOf(p)]
      .join(' ').toLowerCase();
    return tokens.every(token => text.includes(token));
  };
}
