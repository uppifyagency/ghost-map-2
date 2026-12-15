import { describe, expect, it } from 'vitest';
import { epoch, reviewId } from '../contract/ids';
import type { ExportFormat } from '../contract/protocol';
import type { Place, Review } from '../contract/model';
import { exporter } from './exporter';
import { outsideArea } from './selection';
import { makePlace, parseCsv, rectStamp, sourceOf, stamp } from './test-support';

const TRIGGERS = ['=', '+', '-', '@', '\t', '\r'] as const;
const EXCEL_TEXT = /^="(?:[^"]|"")*"$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

const hostile = (t: string, i: number): { place: Place; review: Review } => {
  const v = `${t}HYPERLINK("http://evil.example","x"),${t}cmd|' /C calc'!A0`;
  const place = makePlace(500 + i, {
    title: v, category: v, address: v, description: v, reviewSnippet: v, openingHours: v, ownerName: v,
    phone: `${t}1+1`, partitaIva: `${t}0123`, codiceFiscale: `${t}CF`, website: `${t}http://x.example`,
    googleMapsUrl: v, categoryNames: [v], adminRegions: [v], categoryCodes: [v], reviewThemes: [{ label: v, count: 1 }],
    hoursWeekly: [{ day: v, hours: v }], serviceOptions: [{ category: v, name: v }], social: { facebook: v, instagram: v, twitter: v, linkedin: v },
    emails: [`${t}x@evil.example`, 'ok@fine.example'], pec: [`${t}p@pec.evil.it`], emailStatus: 'error',
  });
  const review: Review = {
    placeKey: place.key, reviewId: reviewId(`h${i}`), epoch: epoch(1), rating: 1, text: v, language: v,
    publishedAt: 0, editedAt: null, ownerReply: { text: v, at: 0 }, author: { name: v }, fetchedAt: 0,
  };
  return { place, review };
};

describe('formula injection', () => {
  const cases = TRIGGERS.map(hostile);
  const source = sourceOf(cases.map((c) => c.place), cases.map((c) => c.review));

  it.each(['places-csv', 'failed-csv', 'reviews-csv'] satisfies ExportFormat[])('%s has no cell a spreadsheet would run', async (format) => {
    const file = await exporter.run({ format, source, now: 0 });
    const [, ...rows] = parseCsv(file.text);
    expect(rows.length).toBe(TRIGGERS.length);
    for (const cell of rows.flat()) {
      if (cell === '' || EXCEL_TEXT.test(cell) || NUMBER.test(cell)) continue;
      expect(TRIGGERS.some((t) => cell.startsWith(t)), JSON.stringify(cell)).toBe(false);
    }
  });

  it('places-csv keeps the text after the apostrophe', async () => {
    const file = await exporter.run({ format: 'places-csv', source, now: 0 });
    const [header = [], first = []] = parseCsv(file.text);
    expect(first[header.indexOf('Title')]).toBe(`'=HYPERLINK("http://evil.example","x"),=cmd|' /C calc'!A0`);
    expect(first[header.indexOf('Phone')]).toBe('="=1+1"');
  });

  it('emails-md has no line a spreadsheet would run', async () => {
    const file = await exporter.run({ format: 'emails-md', source, now: 0 });
    expect(file.text).toBe('ok@fine.example');
  });
});

describe('places-csv on a rectangle', () => {
  it('Out Of Radius says No inside a rectangle and on its edge; a place outside it is judged Yes and never reaches the file', async () => {
    const view = rectStamp({ south: 44.6, west: 10.9, north: 44.7, east: 11.0 });
    const places = [
      makePlace(1, { title: 'Dentro', stamp: view, latitude: 44.65, longitude: 10.95 }),
      makePlace(2, { title: 'Sul bordo', stamp: view, latitude: 44.7, longitude: 11.0 }),
      makePlace(3, { title: 'Fuori', stamp: view, latitude: 44.75, longitude: 10.95 }),
      makePlace(4, { title: 'Senza coordinate', stamp: view }),
    ];
    const csv = await exporter.run({ format: 'places-csv', source: sourceOf(places), now: 0 });
    const [header = [], ...rows] = parseCsv(csv.text);
    const col = (name: string): number => header.indexOf(name);
    expect(rows.map((r) => [r[col('Title')], r[col('Out Of Radius')], r[col('Distance From Center (km)')]])).toEqual([
      ['Dentro', 'No', '0.0'],
      ['Sul bordo', 'No', '6.8'],
      ['Senza coordinate', '', ''],
    ]);
    expect(csv).toMatchObject({ rows: 3, outOfRadius: 1 });
    expect(places.map(outsideArea)).toEqual([false, false, true, null]);
    // The backup keeps every place, including the one outside.
    const backup = await exporter.run({ format: 'backup-jsonl', source: sourceOf(places), now: 0 });
    expect(backup.text).toContain('Fuori');
  });
});

describe('failed-csv', () => {
  it('lists included places whose email check failed, with site, phone and reason', async () => {
    const places = [
      makePlace(1, { title: 'Ok', website: 'https://ok.example', emails: ['info@ok.example'], emailStatus: 'found' }),
      makePlace(2, { title: 'Nessuna', website: 'https://n.example', phone: '3331234567', emailStatus: 'no_email' }),
      makePlace(3, { title: 'Errore', website: 'https://e.example', emailStatus: 'error' }),
      makePlace(4, { title: 'Bloccato', website: 'https://b.example', emailStatus: 'blocked' }),
      makePlace(5, { title: 'Filtrate', website: 'https://f.example', emails: ['x@example.com'], emailStatus: 'found' }),
      makePlace(6, { title: 'In coda', website: 'https://q.example', emailStatus: 'none' }),
      makePlace(7, { title: 'Fuori', emailStatus: 'error', stamp: stamp(45, 11, 1), latitude: 46, longitude: 11 }),
    ];
    const file = await exporter.run({ format: 'failed-csv', source: sourceOf(places), now: Date.UTC(2026, 11, 14, 22) });
    expect(file.fileName).toBe('ghost_map_failed_2026-12-14.csv');
    expect(file.text.startsWith('﻿Business Name,Website,Phone,Category,Error Reason,Google Maps URL\n')).toBe(true);
    expect(parseCsv(file.text).slice(1)).toEqual([
      ['Nessuna', 'https://n.example', '="+393331234567"', 'No Email Found', 'Scraped but no email found', ''],
      ['Errore', 'https://e.example', '', 'Error/Timeout', 'The site could not be read', ''],
      ['Bloccato', 'https://b.example', '', 'Blocked', 'The site refused the request', ''],
      ['Filtrate', 'https://f.example', '', 'No Email Found', 'Only filtered addresses found', ''],
    ]);
    expect(file).toMatchObject({ rows: 4, outOfRadius: 1 });
  });
});

describe('reviews exports', () => {
  const inside = makePlace(10, { title: 'Trattoria, "Vera"' });
  const outside = makePlace(11, { title: 'Lontana', stamp: stamp(45, 11, 1), latitude: 46, longitude: 11 });
  const review = (place: Place, id: string, over: Partial<Review> = {}): Review => ({
    placeKey: place.key, reviewId: reviewId(id), epoch: epoch(1), rating: 4, text: 'Buona,\nanzi ottima', language: 'it',
    publishedAt: Date.UTC(2026, 10, 2), editedAt: null, ownerReply: { text: 'Grazie!', at: Date.UTC(2026, 10, 3) }, author: null, fetchedAt: 0,
    ...over,
  });
  const reviews = [review(inside, 'a'), review(inside, 'b', { ownerReply: null, author: { name: 'Anna' }, publishedAt: null, language: null }), review(outside, 'c')];
  const source = sourceOf([inside, outside], reviews);

  it('reviews-csv has one row per review of an included place', async () => {
    const file = await exporter.run({ format: 'reviews-csv', source, now: 3 });
    expect(file).toMatchObject({ fileName: 'ghost_map_reviews_3.csv', rows: 2, outOfRadius: 1 });
    expect(parseCsv(file.text)).toEqual([
      ['CID', 'Business Title', 'Rating', 'Published At', 'Language', 'Text', 'Owner Reply', 'Owner Reply At', 'Author Name'],
      ['="10"', 'Trattoria, "Vera"', '4', '2026-11-02T00:00:00.000Z', 'it', 'Buona, anzi ottima', 'Grazie!', '2026-11-03T00:00:00.000Z', ''],
      ['="10"', 'Trattoria, "Vera"', '4', '', '', 'Buona, anzi ottima', '', '', 'Anna'],
    ]);
  });

  it('reviews-jsonl has one JSON line per review with the CID', async () => {
    const file = await exporter.run({ format: 'reviews-jsonl', source, now: 3 });
    const lines = file.text.trimEnd().split('\n').map((l) => JSON.parse(l));
    expect(file).toMatchObject({ rows: 2, outOfRadius: 1 });
    expect(lines[0]).toEqual({
      cid: '10', placeKey: 'cid:10', title: 'Trattoria, "Vera"', reviewId: 'a', rating: 4, text: 'Buona,\nanzi ottima', language: 'it',
      publishedAt: '2026-11-02T00:00:00.000Z', editedAt: null, ownerReply: { text: 'Grazie!', at: '2026-11-03T00:00:00.000Z' }, author: null,
    });
    expect(lines[1]).toMatchObject({ reviewId: 'b', author: { name: 'Anna' }, publishedAt: null, ownerReply: null });
  });
});
