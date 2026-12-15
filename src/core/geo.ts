// Hex covering grid for area runs. Ported from ghost-map-pro lib/geo-grid.js.
import type { AreaShape, Bounds, LatLon } from '../contract';

const EARTH_RADIUS_KM = 6371;
/** Radius around a search center that one Maps search returns results from. A stated constant, not measured. */
export const TILE_RADIUS_KM = 4;
/** Hex spacing at which tiles of TILE_RADIUS_KM leave no gap (4 x sqrt 3). The smallest spacing used. */
export const COVERING_SPACING_KM = 6.9;
/** Zoom of the Maps viewport for one cell search, as in ghost-map-pro (`,14z`). */
export const CELL_ZOOM = 14;

const toRadians = (deg: number): number => (deg * Math.PI) / 180;

export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function destPoint(from: LatLon, bearingDeg: number, distKm: number): LatLon {
  const d = distKm / EARTH_RADIUS_KM;
  const b = toRadians(bearingDeg);
  const lat1 = toRadians(from.lat);
  const lon1 = toRadians(from.lon);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: (lat2 * 180) / Math.PI, lon: (lon2 * 180) / Math.PI };
}

const KM_PER_DEG_LAT = (EARTH_RADIUS_KM * Math.PI) / 180;

/**
 * Hex lattice points around `center` within `reachX` x `reachY` km, row by row, kept when `keep` says so.
 * `x` is km east, `y` km north, and the point is placed at that bearing and distance.
 */
function hexPoints(center: LatLon, reachX: number, reachY: number, spacingKm: number, keep: (x: number, y: number, p: LatLon) => boolean): LatLon[] {
  const rowHeight = (spacingKm * Math.sqrt(3)) / 2;
  const points: LatLon[] = [];
  const rows = Math.floor(reachY / rowHeight);
  const cols = Math.ceil(reachX / spacingKm) + 1;
  for (let row = -rows; row <= rows; row++) {
    const y = row * rowHeight;
    const xOffset = Math.abs(row % 2) * (spacingKm / 2);
    for (let col = -cols; col <= cols; col++) {
      const x = col * spacingKm + xOffset;
      const dist = Math.hypot(x, y);
      const p = destPoint(center, (Math.atan2(x, y) * 180) / Math.PI, dist);
      if (keep(x, y, p)) points.push(p);
    }
  }
  return points;
}

/** Centers whose tiles touch the disc of `radiusKm` around `center`, row by row. */
export function planGrid(center: LatLon, radiusKm: number, spacingKm: number): LatLon[] {
  const reach = radiusKm + TILE_RADIUS_KM;
  return hexPoints(center, reach, reach, spacingKm, (x, y) => Math.hypot(x, y) - TILE_RADIUS_KM < radiusKm);
}

export const boundsCenter = (b: Bounds): LatLon => ({ lat: (b.south + b.north) / 2, lon: (b.west + b.east) / 2 });

/** Width on the edge nearest the equator, where it is widest, and height. */
export function rectSizeKm(b: Bounds): { readonly widthKm: number; readonly heightKm: number } {
  const widestLat = b.south <= 0 && b.north >= 0 ? 0 : Math.min(Math.abs(b.south), Math.abs(b.north));
  return { widthKm: (b.east - b.west) * KM_PER_DEG_LAT * Math.cos(toRadians(widestLat)), heightKm: (b.north - b.south) * KM_PER_DEG_LAT };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Distance from `p` to the nearest point of the rectangle, 0 inside. */
export const kmToBounds = (b: Bounds, p: LatLon): number =>
  haversineKm(p, { lat: clamp(p.lat, b.south, b.north), lon: clamp(p.lon, b.west, b.east) });

/** Centers whose tiles touch the rectangle, on the same hex lattice as a circle, centered on the rectangle. */
export function rectGrid(b: Bounds, spacingKm: number): LatLon[] {
  const { widthKm, heightKm } = rectSizeKm(b);
  return hexPoints(boundsCenter(b), widthKm / 2 + TILE_RADIUS_KM, heightKm / 2 + TILE_RADIUS_KM, spacingKm, (x, y, p) => (x === 0 && y === 0) || kmToBounds(b, p) < TILE_RADIUS_KM);
}

/** Share of the disc within TILE_RADIUS_KM of at least one point, sampled on a square lattice. */
export function discCoverage(center: LatLon, radiusKm: number, points: readonly LatLon[], samplesPerSide = 200): number {
  return shareNear(center, points, radiusKm, radiusKm, samplesPerSide, (x, y) => x * x + y * y <= radiusKm * radiusKm);
}

/** Share of the rectangle within TILE_RADIUS_KM of at least one point, sampled on a square lattice. */
export function rectCoverage(b: Bounds, points: readonly LatLon[], samplesPerSide = 200): number {
  const center = boundsCenter(b);
  const halfX = ((b.east - b.west) / 2) * KM_PER_DEG_LAT * Math.cos(toRadians(center.lat));
  const halfY = ((b.north - b.south) / 2) * KM_PER_DEG_LAT;
  return shareNear(center, points, halfX, halfY, samplesPerSide, () => true);
}

/** Samples a `2 halfX` x `2 halfY` km box around `origin` (equirectangular at its latitude) and counts those inside that a point covers. */
function shareNear(origin: LatLon, points: readonly LatLon[], halfX: number, halfY: number, samplesPerSide: number, inside: (x: number, y: number) => boolean): number {
  const kmPerDegLon = KM_PER_DEG_LAT * Math.cos(toRadians(origin.lat));
  const cell = TILE_RADIUS_KM;
  const buckets = new Map<string, [number, number][]>();
  for (const p of points) {
    const x = (p.lon - origin.lon) * kmPerDegLon;
    const y = (p.lat - origin.lat) * KM_PER_DEG_LAT;
    const key = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
    const list = buckets.get(key) ?? [];
    list.push([x, y]);
    buckets.set(key, list);
  }
  let inArea = 0;
  let covered = 0;
  for (let i = 0; i < samplesPerSide; i++) {
    const x = -halfX + (i + 0.5) * ((2 * halfX) / samplesPerSide);
    for (let j = 0; j < samplesPerSide; j++) {
      const y = -halfY + (j + 0.5) * ((2 * halfY) / samplesPerSide);
      if (!inside(x, y)) continue;
      inArea++;
      if (near(buckets, x, y, cell)) covered++;
    }
  }
  return inArea ? covered / inArea : 0;
}

function near(buckets: ReadonlyMap<string, [number, number][]>, x: number, y: number, r: number): boolean {
  const bx = Math.floor(x / r);
  const by = Math.floor(y / r);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const [px, py] of buckets.get(`${bx + dx},${by + dy}`) ?? []) {
        if ((x - px) ** 2 + (y - py) ** 2 <= r * r) return true;
      }
    }
  }
  return false;
}

/** The planned cell centers of an area, row by row. */
export function areaGrid(shape: AreaShape, spacingKm: number): LatLon[] {
  switch (shape.kind) {
    case 'circle':
      return planGrid(shape.center, shape.radiusKm, spacingKm);
    case 'rect':
      return rectGrid(shape.bounds, spacingKm);
  }
}

/** Share of the area within TILE_RADIUS_KM of at least one point. */
export function areaCoverage(shape: AreaShape, points: readonly LatLon[], samplesPerSide = 200): number {
  switch (shape.kind) {
    case 'circle':
      return discCoverage(shape.center, shape.radiusKm, points, samplesPerSide);
    case 'rect':
      return rectCoverage(shape.bounds, points, samplesPerSide);
  }
}
