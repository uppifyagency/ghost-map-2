import { describe, expect, it } from 'vitest';
import type { Place } from '../contract/model';
import { exporter } from './exporter';
import { selection } from './selection';
import { makePlace, parseCsv, rectStamp, rng, sourceOf, stamp } from './test-support';

const CENTER = { lat: 45.44, lon: 10.99 };
const KM_PER_DEG_LAT = 111.195;

/** A point at `km` from CENTER on a bearing, close enough to a great circle at these distances. */
const pointAt = (km: number, bearing: number): { lat: number; lon: number } => ({
  lat: CENTER.lat + (km * Math.cos(bearing)) / KM_PER_DEG_LAT,
  lon: CENTER.lon + (km * Math.sin(bearing)) / (KM_PER_DEG_LAT * Math.cos((CENTER.lat * Math.PI) / 180)),
});

const SHARED = ['info@shared.it', 'Info@Shared.it', 'x@test.com', 'noreply@biz.it', 'a@b.it', '+evil@x.it', 'sales@pec.shared.it'];

type Generated = { readonly place: Place; readonly verdict: 'inside' | 'outside' | 'unjudged'; readonly own: string | null };

function generate(seed: number): Generated[] {
  const r = rng(seed);
  const radius = [1, 3, 5, 10][Math.floor(r() * 4)] ?? 5;
  const n = 1 + Math.floor(r() * 40);
  return Array.from({ length: n }, (_, i) => {
    const roll = r();
    const own = r() < 0.7 ? `owner${i}@biz${seed}x${i}.it` : null;
    const emails = [...(own ? [own] : []), ...SHARED.filter(() => r() < 0.15)];
    const base = { emails, emailStatus: emails.length ? ('found' as const) : ('none' as const), website: r() < 0.5 ? `https://biz${i}.it` : null };
    if (roll < 0.15) return { place: makePlace(seed * 100 + i, base), verdict: 'unjudged', own };
    if (roll < 0.3) return { place: makePlace(seed * 100 + i, { ...base, stamp: stamp(CENTER.lat, CENTER.lon, radius) }), verdict: 'unjudged', own };
    // Keep clear of the edge, where the flat approximation above and haversine could disagree.
    const inside = r() < 0.5;
    const km = inside ? r() * radius * 0.97 : radius * (1.03 + r());
    const at = pointAt(km, r() * 2 * Math.PI);
    const place = makePlace(seed * 100 + i, { ...base, stamp: stamp(CENTER.lat, CENTER.lon, radius), latitude: at.lat, longitude: at.lon });
    return { place, verdict: inside ? 'inside' : 'outside', own };
  });
}

const RECT = { south: 45.40, west: 10.90, north: 45.48, east: 11.08 };

function generateRect(seed: number): Generated[] {
  const r = rng(seed);
  const n = 1 + Math.floor(r() * 40);
  const dLat = RECT.north - RECT.south;
  const dLon = RECT.east - RECT.west;
  return Array.from({ length: n }, (_, i) => {
    const own = r() < 0.7 ? `owner${i}@rect${seed}x${i}.it` : null;
    const emails = [...(own ? [own] : []), ...SHARED.filter(() => r() < 0.15)];
    const base = { emails, emailStatus: emails.length ? ('found' as const) : ('none' as const), website: null };
    if (r() < 0.2) return { place: makePlace(seed * 100 + i, { ...base, stamp: rectStamp(RECT) }), verdict: 'unjudged', own };
    const lat = RECT.south - dLat + r() * 3 * dLat;
    const lon = RECT.west - dLon + r() * 3 * dLon;
    const inside = lat >= RECT.south && lat <= RECT.north && lon >= RECT.west && lon <= RECT.east;
    return { place: makePlace(seed * 100 + i, { ...base, stamp: rectStamp(RECT), latitude: lat, longitude: lon }), verdict: inside ? 'inside' : 'outside', own };
  });
}

const cidCell = (cell: string): string => {
  const m = /^="(\d+)"$/.exec(cell);
  if (!m?.[1]) throw new Error(`bad CID cell ${cell}`);
  return `cid:${m[1]}`;
};

async function expectAgreement(generated: readonly Generated[], context: string): Promise<void> {
  const places = generated.map((g) => g.place);
  const source = sourceOf(places);
  const [csv, md, json] = await Promise.all(
    (['places-csv', 'emails-md', 'places-json'] as const).map((format) => exporter.run({ format, source, now: 0 })),
  );
  if (!csv || !md || !json) throw new Error('missing export');

  const selected = places.filter((p) => selection.includes(p)).map((p) => p.key);
  const [header = [], ...rows] = parseCsv(csv.text);
  const cid = header.indexOf('CID');
  const email = header.indexOf('Email');
  const csvKeys = rows.map((row) => cidCell(row[cid] ?? ''));
  const parsedJson: unknown = JSON.parse(json.text);
  const jsonKeys =
    typeof parsedJson === 'object' && parsedJson !== null && 'places' in parsedJson && Array.isArray(parsedJson.places)
      ? parsedJson.places.map((p: unknown) => (typeof p === 'object' && p !== null && 'key' in p ? p.key : null))
      : null;
  const mdLines = md.text === '' ? [] : md.text.split('\n');
  const csvEmails = new Set(rows.flatMap((row) => (row[email] ?? '').split(', ').filter(Boolean)));
  const expectedEmails = [...new Set(places.flatMap((p) => selection.emailsOf(p)))].sort();

  expect(csvKeys, context).toEqual(selected);
  expect(jsonKeys, context).toEqual(selected);
  expect(mdLines, context).toEqual(expectedEmails);
  expect([...csvEmails].sort(), context).toEqual(expectedEmails);
  expect(csv.rows, context).toBe(selected.length);
  expect(json.rows, context).toBe(selected.length);
  expect(md.rows, context).toBe(mdLines.length);
  for (const f of [csv, md, json]) expect(f.outOfRadius, context).toBe(places.length - selected.length);

  for (const g of generated) {
    const included = selection.includes(g.place);
    expect(included, `${context} ${g.place.key} ${g.verdict}`).toBe(g.verdict !== 'outside');
    if (g.own === null) continue;
    expect(mdLines.includes(g.own), `${context} ${g.own} in emails-md`).toBe(included);
    expect(csvEmails.has(g.own), `${context} ${g.own} in places-csv`).toBe(included);
    if (!included) {
      expect(selection.emailsOf(g.place)).toEqual([]);
      expect(csvKeys).not.toContain(g.place.key);
      expect(jsonKeys).not.toContain(g.place.key);
    }
  }
}

describe('the one rule', () => {
  it('places-csv, emails-md, places-json and Selection.includes agree on 300 seeded random sets', async () => {
    for (let seed = 1; seed <= 300; seed++) await expectAgreement(generate(seed), `seed ${seed}`);
  });

  it('counters, CSV, Markdown and JSON agree for rect stamps', async () => {
    for (let seed = 1; seed <= 100; seed++) await expectAgreement(generateRect(seed), `rect seed ${seed}`);
  });

  it('a place on the edge of the rectangle is included', () => {
    const s = rectStamp(RECT);
    expect(selection.includes(makePlace(1, { stamp: s, latitude: RECT.north, longitude: RECT.west }))).toBe(true);
    expect(selection.includes(makePlace(2, { stamp: s, latitude: RECT.south, longitude: RECT.east }))).toBe(true);
    expect(selection.includes(makePlace(3, { stamp: s, latitude: RECT.north + 1e-6, longitude: RECT.west }))).toBe(false);
    expect(selection.includes(makePlace(4, { stamp: s, latitude: RECT.south, longitude: RECT.east + 1e-6 }))).toBe(false);
    expect(selection.includes(makePlace(5, { stamp: s }))).toBe(true);
  });

  it('includes a place with no stamp, a stamped place without coordinates, and one exactly on the radius', () => {
    const edge = pointAt(0, 0);
    expect(selection.includes(makePlace(1, { latitude: 10, longitude: 10 }))).toBe(true);
    expect(selection.includes(makePlace(2, { stamp: stamp(CENTER.lat, CENTER.lon, 1) }))).toBe(true);
    expect(selection.includes(makePlace(3, { stamp: stamp(CENTER.lat, CENTER.lon, 0), latitude: edge.lat, longitude: edge.lon }))).toBe(true);
    expect(selection.includes(makePlace(4, { stamp: stamp(CENTER.lat, CENTER.lon, 1), latitude: CENTER.lat + 0.1, longitude: CENTER.lon }))).toBe(false);
  });

  it('emailsOf gives the cleaned, lowercased, unique ordinary addresses, site domain first', () => {
    const place = makePlace(5, {
      website: 'https://www.uno.example/',
      emails: ['Bob@Gmail.com', 'INFO@uno.example', 'info@uno.example; noreply@uno.example', 'x@pec.uno.it', 'a@b.it', 'u@wix.com', '=cmd@evil.it'],
    });
    expect(selection.emailsOf(place)).toEqual(['info@uno.example', 'bob@gmail.com']);
    expect(selection.pecOf(place)).toEqual(['x@pec.uno.it']);
  });

  it('emails-md with no address is a valid empty file', async () => {
    const file = await exporter.run({ format: 'emails-md', source: sourceOf([makePlace(6)]), now: 7 });
    expect(file).toMatchObject({ rows: 0, text: '', fileName: 'ghost_map_emails_7.md', outOfRadius: 0 });
  });
});
