// "Modena" or "44.64,10.92" to a center. Ported from ghost-map-pro background/area-search.js
// (getCoords and selectGeocodeResult); the request goes out through the injected fetchText.
import type { LatLon } from '../contract';

export type FetchText = (url: string, signal: AbortSignal) => Promise<string | null>;
export type Geocoded = { readonly center: LatLon; readonly label: string };

const TIMEOUT_MS = 10_000;
/** A populated place: its centroid is a good search center whatever its size. */
const SETTLEMENT_TYPES: ReadonlySet<string> = new Set(['city', 'town', 'village', 'municipality', 'hamlet', 'borough', 'suburb']);
/** Above this span (about 130 km) a non-settlement result is a province or a region. */
const MAX_AREA_SPAN_DEG = 1.2;

export const nominatimUrl = (query: string): string =>
  `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&addressdetails=1&limit=10`;

/** "lat,lon" with both in range, or null. */
export function parseLatLon(query: string): LatLon | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(query);
  if (m === null || m[1] === undefined || m[2] === undefined) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

type Result = {
  readonly lat: number;
  readonly lon: number;
  readonly label: string;
  readonly addresstype: string | null;
  readonly type: string | null;
  readonly cls: string | null;
  readonly spanDeg: number;
};

const text = (o: object, k: string): string | null => {
  const v: unknown = Reflect.get(o, k);
  return typeof v === 'string' ? v : null;
};

function readResult(r: unknown): Result | null {
  if (typeof r !== 'object' || r === null) return null;
  const lat = Number(text(r, 'lat') || NaN);
  const lon = Number(text(r, 'lon') || NaN);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const box: unknown = Reflect.get(r, 'boundingbox');
  const bb = Array.isArray(box) ? box.map(Number) : [];
  const [latMin, latMax, lonMin, lonMax] = bb;
  const spanDeg =
    bb.length === 4 && latMin !== undefined && latMax !== undefined && lonMin !== undefined && lonMax !== undefined && bb.every(Number.isFinite)
      ? Math.max(Math.abs(latMax - latMin), Math.abs(lonMax - lonMin))
      : Infinity;
  return { lat, lon, label: text(r, 'display_name') ?? `${lat}, ${lon}`, addresstype: text(r, 'addresstype'), type: text(r, 'type'), cls: text(r, 'class'), spanDeg };
}

function usableCenter(r: Result): boolean {
  if ((r.addresstype !== null && SETTLEMENT_TYPES.has(r.addresstype)) || (r.type !== null && SETTLEMENT_TYPES.has(r.type))) return true;
  if (r.cls === 'boundary' && r.type === 'administrative') return false;
  return r.spanDeg <= MAX_AREA_SPAN_DEG;
}

/** Nominatim's order kept: the first usable center, else the first result. */
export function chooseResult(results: unknown): Result | null {
  if (!Array.isArray(results)) return null;
  const read = results.flatMap((r) => {
    const x = readResult(r);
    return x === null ? [] : [x];
  });
  return read.find(usableCenter) ?? read[0] ?? null;
}

const MIN_GAP_MS = 1_000;

export function geocoder(fetchText: FetchText): (query: string) => Promise<Geocoded | null> {
  const pending = new Map<string, Promise<Geocoded | null>>();
  let tail = Promise.resolve();
  // One instance per profile worker. A fresh worker also observes a full
  // quiet second, even if its predecessor died immediately after dispatch.
  let next = performance.now() + MIN_GAP_MS;

  async function lookup(q: string): Promise<Geocoded | null> {
    while (performance.now() < next) {
      await new Promise((resolve) => setTimeout(resolve, Math.ceil(next - performance.now())));
    }
    try {
      const body = await fetchText(nominatimUrl(q), AbortSignal.timeout(TIMEOUT_MS));
      if (body === null) return null;
      const chosen = chooseResult(JSON.parse(body));
      return chosen === null ? null : { center: { lat: chosen.lat, lon: chosen.lon }, label: chosen.label };
    } catch {
      return null;
    } finally {
      next = performance.now() + MIN_GAP_MS;
    }
  }

  return async (query) => {
    const q = query.trim().replace(/\s+/g, ' ');
    if (q === '') return null;
    const direct = parseLatLon(q);
    if (direct !== null) return { center: direct, label: `${direct.lat}, ${direct.lon}` };
    const key = q.toLowerCase();
    const existing = pending.get(key);
    if (existing) return existing;
    const result = tail.then(() => lookup(q));
    pending.set(key, result);
    tail = result.then((value) => {
      if (value === null) pending.delete(key);
      else setTimeout(() => pending.delete(key), 60_000);
    });
    return result;
  };
}
