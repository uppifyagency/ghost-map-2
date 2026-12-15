import { describe, expect, it } from 'vitest';
import { placeKeyFromImport } from '../contract';
import { fit, indexPlaces, latitudeAt, longitudeAt, markers, move, project } from './place-map-geometry';
import type { MapPlace } from './place-map-geometry';

function place(latitude: number | null, longitude: number | null, id = 0): MapPlace {
  return { latitude, longitude, key: placeKeyFromImport('fixture.invalid', String(id)), title: null };
}

describe('PlaceMap geographic grid', () => {
  it('distinguishes the origin from incomplete and invalid coordinates', () => {
    const invalid = [place(null, 0), place(0, null), place(NaN, 1), place(91, 0), place(0, -181), place(1, Infinity)];
    const index = indexPlaces([place(0, 0), ...invalid]);
    expect(index.missing).toEqual(invalid);
    expect(project(place(0, 0))).toEqual({ x: 0.5, y: 0.5 });
    expect(markers(index, fit(index, 210), 210)).toHaveLength(1);
    expect(markers(indexPlaces([]), fit(indexPlaces([]), 210), 210)).toEqual([]);
  });

  it('uses the same Web Mercator scale on both axes and limits the poles', () => {
    expect(latitudeAt(0.25)).toBeCloseTo(66.51326, 5);
    expect(longitudeAt(1.25)).toBe(-90);
    expect(project(place(66.51326, -90))?.y).toBeCloseTo(0.25);
    expect(project(place(90, 0))?.y).toBeCloseTo(0);
    expect(project(place(-90, 0))?.y).toBeCloseTo(1);
  });

  it('fits across the date line, keeping both spellings of 180 together', () => {
    const index = indexPlaces([place(0, 179), place(0, -179), place(0, -180), place(0, 180)]);
    const home = fit(index, 240);
    expect(home.scale).toBeCloseTo(184 * 180);
    const pins = markers(index, home, 240);
    expect(pins.map(pin => pin.members.length)).toEqual([1, 2, 1]);
    expect(markers(index, move(home, 80, 0), 240)).toHaveLength(2);
  });

  it('resolves neighbors at higher zoom and preserves exact overlaps', () => {
    const places = [place(0, 0), place(0, 0, 1), place(0, 1, 2)];
    const index = indexPlaces(places);
    const view = { x: 0.5, y: 0.5, scale: 3600 };
    expect(markers(index, view, 240)[0]?.members).toEqual(places);
    expect(markers(index, { ...view, scale: 18000 }, 240)).toHaveLength(2);
  });

  it('keeps every entry exactly once with bounded marker count in a narrow panel', () => {
    const places = Array.from({ length: 30000 }, (_, i) => place(i % 171 - 85, i % 361 - 180, i));
    const index = indexPlaces(places);
    const pins = markers(index, fit(index, 210), 210);
    expect(pins.length).toBeLessThanOrEqual(20);
    const rows = pins.flatMap(pin => pin.members);
    expect(rows.length).toBe(places.length);
    expect(new Set(rows).size).toBe(places.length);
  });
});
