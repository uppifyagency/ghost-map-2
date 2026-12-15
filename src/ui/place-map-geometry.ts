import type { Place } from '../contract';

export type MapPlace = Pick<Place, 'key' | 'title' | 'latitude' | 'longitude'>;
type Point = { x: number; y: number };
export type View = Point & { scale: number };
export type Marker = Point & { members: MapPlace[] };

const rad = Math.PI / 180;
const maxLatitude = Math.atan(Math.sinh(Math.PI)) / rad;
export const maxScale = 256 * 2 ** 21;
export const height = 204;
const radius = 22;

export function project({ latitude, longitude }: MapPlace): Point | null {
  if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const lat = Math.max(-maxLatitude, Math.min(maxLatitude, latitude));
  return {
    x: longitude === 180 ? 0 : (longitude + 180) / 360,
    y: 0.5 - Math.asinh(Math.tan(lat * rad)) / (2 * Math.PI),
  };
}

export function longitudeAt(x: number) {
  return (x - Math.floor(x)) * 360 - 180;
}

export function latitudeAt(y: number) {
  return Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / rad;
}

export function indexPlaces(places: readonly MapPlace[]) {
  const points: (Point & { place: MapPlace })[] = [];
  const missing: MapPlace[] = [];
  let top = 1;
  let bottom = 0;
  for (const place of places) {
    const point = project(place);
    if (!point) {
      missing.push(place);
      continue;
    }
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
    points.push({ ...point, place });
  }
  points.sort((a, b) => a.x - b.x);
  // Cut the globe in the largest empty interval so places across 180° stay together.
  let left = points[0]?.x ?? 0.5;
  let right = points.at(-1)?.x ?? left;
  let gap = 1 + left - right;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const next = points[i];
    if (prev && next && next.x - prev.x > gap) {
      gap = next.x - prev.x;
      left = next.x;
      right = prev.x + 1;
    }
  }
  return { points, missing, left, right, top, bottom };
}

type Index = ReturnType<typeof indexPlaces>;

export function fit(index: Index, width: number): View {
  const { left, right, top, bottom } = index;
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    scale: Math.min(256 * 2 ** 15, (width - 56) / (right - left), (height - 56) / Math.max(0, bottom - top)),
  };
}

export function move(view: View, dx: number, dy: number): View {
  return {
    scale: view.scale,
    x: view.x + dx / view.scale,
    y: Math.min(1, Math.max(0, view.y + dy / view.scale)),
  };
}

export function markers(index: Index, view: View, width: number): Marker[] {
  const groups: Marker[] = [];
  const size = radius * 2;
  const stride = Math.ceil(width / size) + 2;
  const cells = new Map<number, Marker>();
  const half = Math.min(0.5, (width / 2 - radius) / view.scale);
  // Query only the visible longitude intervals, including a possible wrap.
  for (let world = Math.floor(view.x - half); world <= Math.floor(view.x + half); world++) {
    const center = view.x - world;
    let low = 0;
    let high = index.points.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const point = index.points[mid];
      if (point && point.x < center - half) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < index.points.length; i++) {
      const point = index.points[i];
      if (!point || point.x > center + half) break;
      if (half === 0.5 && point.x === center + half) continue;
      const y = height / 2 + (point.y - view.y) * view.scale;
      if (y < radius || y > height - radius) continue;
      const x = width / 2 + (point.x - center) * view.scale;
      const cell = Math.floor(y / size) * stride + Math.floor(x / size);
      let group: Marker | undefined;
      for (let row = -1; row <= 1 && !group; row++) {
        for (let col = -1; col <= 1; col++) {
          const neighbor = cells.get(cell + row * stride + col);
          if (neighbor && Math.abs(neighbor.x - x) < size && Math.abs(neighbor.y - y) < size) {
            group = neighbor;
            break;
          }
        }
      }
      if (!group) {
        group = { x, y, members: [] };
        cells.set(cell, group);
        groups.push(group);
      }
      group.members.push(point.place);
    }
  }
  return groups;
}
