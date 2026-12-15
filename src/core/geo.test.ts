import { describe, expect, it } from 'vitest';
import type { AreaShape, Bounds, LatLon } from '../contract';
import { COVERING_SPACING_KM, TILE_RADIUS_KM, areaCoverage, areaGrid, boundsCenter, haversineKm, kmToBounds, planGrid, rectSizeKm } from './geo';

const MODENA: LatLon = { lat: 44.6471, lon: 10.9252 };
const KM_PER_DEG = 111.19492664455873;

/** A rectangle `widthKm` wide on its south edge and `heightKm` tall, centered on `c`. */
function rectAround(c: LatLon, widthKm: number, heightKm: number): Bounds {
  const dLat = heightKm / KM_PER_DEG / 2;
  const south = c.lat - dLat;
  const dLon = widthKm / (KM_PER_DEG * Math.cos((south * Math.PI) / 180)) / 2;
  return { south, west: c.lon - dLon, north: c.lat + dLat, east: c.lon + dLon };
}

const lattice = (b: Bounds, n: number): LatLon[] =>
  Array.from({ length: n + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => ({ lat: b.south + ((b.north - b.south) * i) / n, lon: b.west + ((b.east - b.west) * j) / n }))).flat();

describe('rectangle grid', () => {
  const big = rectAround(MODENA, 38, 24);
  const shape: AreaShape = { kind: 'rect', bounds: big };
  const grid = areaGrid(shape, COVERING_SPACING_KM);

  it('measures the rectangle it was given', () => {
    const { widthKm, heightKm } = rectSizeKm(big);
    expect(widthKm).toBeCloseTo(38, 6);
    expect(heightKm).toBeCloseTo(24, 6);
  });

  it('a rectangle the size of one cell plans a single cell at its center', () => {
    const small = rectAround(MODENA, 3.4, 2.4);
    const points = areaGrid({ kind: 'rect', bounds: small }, COVERING_SPACING_KM);
    expect(points.length).toBe(1);
    expect(haversineKm(points[0] ?? { lat: 0, lon: 0 }, boundsCenter(small))).toBeLessThan(0.001);
  });

  it('every point of a 38 x 24 km rectangle is within 4 km of a planned cell', () => {
    const worst = Math.max(...lattice(big, 60).map((p) => Math.min(...grid.map((g) => haversineKm(p, g)))));
    expect(worst).toBeLessThanOrEqual(TILE_RADIUS_KM);
  });

  it('no planned cell is farther than 4 km from the rectangle', () => {
    expect(grid.length).toBeGreaterThan(1);
    for (const g of grid) expect(kmToBounds(big, g)).toBeLessThan(TILE_RADIUS_KM);
  });

  it('the full plan covers 100% and half of the cells cover less', () => {
    expect(areaCoverage(shape, grid)).toBe(1);
    const half = areaCoverage(shape, grid.filter((_, i) => i % 2 === 0));
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(1);
    expect(areaCoverage(shape, [])).toBe(0);
  });
});

describe('circle grid', () => {
  it('the circle grid is unchanged', () => {
    // Counts and first cells recorded from planGrid before the rectangle existed.
    const before: readonly [number, number, LatLon][] = [
      [3, 7, { lat: 44.593352072826264, lon: 10.881629904389486 }],
      [15, 31, { lat: 44.485872814106784, lon: 10.88171030994475 }],
      [50, 223, { lat: 44.16343503738169, lon: 10.88194915206669 }],
    ];
    for (const [radiusKm, n, first] of before) {
      const grid = areaGrid({ kind: 'circle', center: MODENA, radiusKm }, COVERING_SPACING_KM);
      expect(grid).toEqual(planGrid(MODENA, radiusKm, COVERING_SPACING_KM));
      expect(grid.length).toBe(n);
      expect(grid[0]).toEqual(first);
    }
  });
});
