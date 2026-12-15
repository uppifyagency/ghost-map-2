// One business record of the Maps JSPB arrays, as a PlacePatch. The search list
// (`[64][i][1]`), the page's initial state and the detail (`[6]`) share these
// indices (ghost-map-pro docs/MAPS_STATE_FIELD_CATALOG.md, confirmed by the spike).
import { parseFeatureId, placeKeyFromFeatureId, type PlacePatch } from '../contract';
import { arr, at, num, str } from './classify';

const strings = (v: unknown): string[] | null => {
  const list = arr(v)?.flatMap((x) => (typeof x === 'string' && x.trim() !== '' ? [x] : [])) ?? [];
  return list.length > 0 ? list : null;
};

function hoursWeekly(inner: unknown): { day: string; hours: string }[] | null {
  const days = arr(at(inner, 203, 0));
  if (days === null) return null;
  const out = days.flatMap((d) => {
    const day = str(at(d, 0));
    if (day === null) return [];
    const periods = arr(at(d, 3))?.flatMap((p) => {
      const s = str(at(p, 0));
      return s === null ? [] : [s];
    }) ?? [];
    return [{ day, hours: periods.join(', ') }];
  });
  return out.length > 0 ? out : null;
}

function serviceOptions(inner: unknown): { category: string; name: string }[] | null {
  const out = (arr(at(inner, 100, 1)) ?? []).flatMap((cat) => {
    const category = str(at(cat, 1));
    if (category === null) return [];
    return (arr(at(cat, 2)) ?? []).flatMap((opt) => {
      const name = str(at(opt, 1));
      return name !== null && at(opt, 2, 0) === 1 ? [{ category, name }] : [];
    });
  });
  return out.length > 0 ? out : null;
}

function priceHistogram(inner: unknown): { bucket: string; reviewCount: number | null; ratio: number }[] | null {
  const out = (arr(at(inner, 4, 9, 0)) ?? []).flatMap((b) => {
    const bucket = str(at(b, 0, 1));
    const ratio = num(at(b, 1, 1));
    return bucket === null || ratio === null ? [] : [{ bucket, reviewCount: num(at(b, 1, 0)), ratio }];
  });
  return out.length > 0 ? out : null;
}

function adminRegions(inner: unknown): string[] | null {
  const out = (arr(at(inner, 245, 0)) ?? []).flatMap((r) => {
    const name = str(at(r, 2, 0, 0));
    return name === null ? [] : [name];
  });
  return out.length > 0 ? out : null;
}

function categoryCodes(inner: unknown): string[] | null {
  const out = (arr(at(inner, 76)) ?? []).flatMap((c) => {
    const code = str(at(c, 0));
    return code === null ? [] : [code];
  });
  return out.length > 0 ? out : null;
}

const latitude = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Math.abs(n) <= 90 ? n : null;
};
const longitude = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Math.abs(n) <= 180 ? n : null;
};
const rating = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n >= 0 && n <= 5 ? n : null;
};
const count = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** A business record, or null when the array is not one (no `0x..:0x..` id at `[10]`). */
export function readPlace(inner: unknown): PlacePatch | null {
  const featureId = parseFeatureId(at(inner, 10));
  if (featureId === null) return null;
  const key = placeKeyFromFeatureId(featureId);
  const hours = hoursWeekly(inner);
  const lat = latitude(at(inner, 9, 2));
  const lon = longitude(at(inner, 9, 3));
  return {
    key,
    source: 'maps',
    title: str(at(inner, 11)),
    category: str(at(inner, 13, 0)),
    phone: str(at(inner, 178, 0, 0)),
    website: str(at(inner, 7, 0)),
    websiteDomain: str(at(inner, 7, 1)),
    address: str(at(inner, 39)),
    addressFormatted: str(at(inner, 39)),
    postcode: str(at(inner, 183, 1, 4)),
    city: str(at(inner, 166)),
    province: str(at(inner, 183, 1, 5)),
    countryCode: str(at(inner, 243)),
    timezone: str(at(inner, 30)),
    adminRegions: adminRegions(inner),
    // A coordinate pair or nothing: the radius filter needs both.
    latitude: lat !== null && lon !== null ? lat : null,
    longitude: lat !== null && lon !== null ? lon : null,
    rating: rating(at(inner, 4, 7)),
    reviewCount: count(at(inner, 4, 8)),
    reviewSnippet: str(at(inner, 142, 1, 0, 1, 0, 0)),
    openingHours: hours === null ? null : hours.map((h) => `${h.day}: ${h.hours}`).join('; '),
    hoursWeekly: hours,
    openStatusShort: str(at(inner, 203, 1, 8, 0)),
    openStatusFull: str(at(inner, 203, 1, 4, 0)),
    googleMapsUrl: `https://www.google.com/maps?cid=${key.slice('cid:'.length)}`,
    placeId: str(at(inner, 78)),
    featureId,
    knowledgeGraphId: str(at(inner, 89)),
    categoryNames: strings(at(inner, 13)),
    categoryCodes: categoryCodes(inner),
    searchResultType: str(at(inner, 88, 1)),
    priceRange: str(at(inner, 4, 2)),
    priceHistogram: priceHistogram(inner),
    reservationUrl: str(at(inner, 46, 0, 0)),
    reservationDomain: str(at(inner, 46, 0, 1)),
    primaryPhotoUrl: str(at(inner, 37, 0, 0, 6, 0)),
    ownerName: str(at(inner, 57, 1)),
    ownerId: str(at(inner, 57, 2)),
    ownerPhotoUrl: str(at(inner, 157)),
    serviceOptions: serviceOptions(inner),
  };
}
