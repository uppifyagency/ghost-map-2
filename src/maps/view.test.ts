import { describe, expect, it } from 'vitest';
import { rectSizeKm } from '../core/geo';
import { viewport } from './geometry';
import { boundsOf, parseViewUrl, pickMapsTab, readingOf, type TabFacts } from './view';

const MODENA = { lat: 44.645, lon: 10.925 };
const tab = (over: Partial<TabFacts>): TabFacts => ({ url: 'https://www.google.com/maps/@44.645,10.925,14z?entry=ttu', width: 1400, height: 900, focused: false, lastAccessed: 0, ...over });

/** Web Mercator y in world pixels at zoom 0, for the symmetry check. */
const mercY = (lat: number): number => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 128 - (256 * Math.log((1 + s) / (1 - s))) / (4 * Math.PI);
};

describe('the position in a Maps URL', () => {
  it('reads center and zoom from /maps/@44.645,10.925,14z?entry=ttu', () => {
    expect(parseViewUrl('https://www.google.com/maps/@44.645,10.925,14z?entry=ttu')).toEqual({ center: MODENA, zoom: 14 });
  });

  it('reads a fractional zoom and a negative longitude', () => {
    expect(parseViewUrl('https://www.google.com/maps/@40.4168,-3.7038,13.5z')).toEqual({ center: { lat: 40.4168, lon: -3.7038 }, zoom: 13.5 });
  });

  it('reads the view of a search URL (/maps/search/x/@..,15z/data=...)', () => {
    expect(parseViewUrl('https://www.google.com/maps/search/idraulico/@44.6471,10.9252,15z/data=!3m1!4b1?entry=ttu')).toEqual({ center: { lat: 44.6471, lon: 10.9252 }, zoom: 15 });
  });

  it('says nothing for satellite (,1234m), Street View (3a,75y) and a bare /maps', () => {
    expect(parseViewUrl('https://www.google.com/maps/@44.645,10.925,1234m/data=!3m1!1e3')).toBeNull();
    expect(parseViewUrl('https://www.google.com/maps/@44.645,10.925,3a,75y,90t/data=!3m6')).toBeNull();
    expect(parseViewUrl('https://www.google.com/maps')).toBeNull();
    expect(parseViewUrl('https://www.google.com/maps?q=@44,10,14z')).toBeNull();
    expect(parseViewUrl('https://evil.example/maps/@44.645,10.925,14z')).toBeNull();
  });
});

describe('the rectangle of a view', () => {
  it('a 1024 x 768 view at zoom 14 is as wide and tall as the cell viewport', () => {
    const b = boundsOf(MODENA, 14, 1024, 768);
    if (b === null) throw new Error('no bounds');
    const size = rectSizeKm(b);
    const cell = viewport(MODENA, 14);
    expect(Math.abs(size.widthKm / cell.widthKm - 1)).toBeLessThan(0.01);
    expect(Math.abs(size.heightKm / cell.heightKm - 1)).toBeLessThan(0.01);
  });

  it('the bounds contain the center and are symmetric in Mercator', () => {
    const b = boundsOf(MODENA, 11.25, 1400, 900);
    if (b === null) throw new Error('no bounds');
    expect(b.south).toBeLessThan(MODENA.lat);
    expect(b.north).toBeGreaterThan(MODENA.lat);
    expect((b.west + b.east) / 2).toBeCloseTo(MODENA.lon, 9);
    expect(mercY(b.south) - mercY(MODENA.lat)).toBeCloseTo(mercY(MODENA.lat) - mercY(b.north), 9);
    // Mercator stretches north: the north half is shorter in degrees than the south half.
    expect(b.north - MODENA.lat).toBeLessThan(MODENA.lat - b.south);
  });

  it('no bounds past the date line', () => {
    expect(boundsOf({ lat: 0, lon: 179.9 }, 10, 1400, 900)).toBeNull();
    expect(boundsOf({ lat: 0, lon: -179.9 }, 10, 1400, 900)).toBeNull();
    expect(boundsOf({ lat: 84.9, lon: 0 }, 8, 1400, 900)).toBeNull();
    expect(boundsOf({ lat: 0, lon: 0 }, 2, 1400, 900)).toBeNull();
  });
});

describe('which tab and what it says', () => {
  it('prefers the focused Maps tab, then the most recently used', () => {
    const old = tab({ lastAccessed: 10 });
    const recent = tab({ lastAccessed: 20, url: 'https://www.google.com/maps/@45,11,12z' });
    const focused = tab({ focused: true, lastAccessed: 1, url: 'https://www.google.com/maps/@46,12,12z' });
    const panel = tab({ focused: true, lastAccessed: 99, url: 'chrome-extension://abc/panel.html' });
    expect(pickMapsTab([old, recent, panel])).toBe(recent);
    expect(pickMapsTab([old, focused, recent])).toBe(focused);
    expect(pickMapsTab([panel])).toBeNull();
    expect(pickMapsTab([])).toBeNull();
  });

  it('no Maps tab, no position, no size each give their own tag', () => {
    expect(readingOf(null)).toEqual({ tag: 'no-maps-tab' });
    expect(readingOf(tab({ url: 'https://www.google.com/maps' }))).toEqual({ tag: 'no-position' });
    expect(readingOf(tab({ width: undefined }))).toEqual({ tag: 'no-size' });
    expect(readingOf(tab({ height: 0 }))).toEqual({ tag: 'no-size' });
    expect(readingOf(tab({ url: 'https://www.google.com/maps/@0,179.99,10z' }))).toEqual({ tag: 'out-of-range' });
    const r = readingOf(tab({}));
    expect(r.tag).toBe('view');
    if (r.tag === 'view') expect(r.view).toMatchObject({ center: MODENA, zoom: 14, widthPx: 1400, heightPx: 900 });
  });
});
