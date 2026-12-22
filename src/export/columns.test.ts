// The places CSV with a choice of columns: without one, the file is the one it always was.
import { expect, it } from 'vitest';
import { csvDocument } from './cells';
import { exporter } from './exporter';
import { COLUMNS, COLUMN_HEADERS, placesCsvRows } from './places-csv';
import { makePlace, parseCsv, sourceOf } from './test-support';

const PLACES = [
  makePlace(101, { title: '=HYPERLINK("http://evil.example.com")', phone: '059 123456', countryCode: 'IT', website: 'https://a.example.com', rating: 4.5 }),
  makePlace(102, { title: 'Bar, "Centrale"', category: '+cmd|calc', reviewCount: 12 }),
  makePlace(103, { title: 'Plain', emails: ['info@example.com'], emailStatus: 'found' }),
];

const run = (columns?: readonly string[]) =>
  exporter.run({ format: 'places-csv', source: sourceOf(PLACES), now: 1, ...(columns === undefined ? {} : { columns }) });

it('without a choice the file is built from every column in the default order, as before', async () => {
  const file = await run();
  expect(file.text).toBe(csvDocument(COLUMN_HEADERS, placesCsvRows(PLACES)));
  expect(COLUMN_HEADERS).toEqual(COLUMNS.map((c) => c.header));
  expect((await run(COLUMN_HEADERS)).text).toBe(file.text);
});

it('a choice keeps only its columns, in its order, with the same cells and the same formula protection', async () => {
  const full = parseCsv((await run()).text);
  const file = await run(['Phone', 'Title', 'CID']);
  const rows = parseCsv(file.text);
  expect(rows[0]).toEqual(['Phone', 'Title', 'CID']);
  const at = (h: string) => (full[0] ?? []).indexOf(h);
  for (let i = 1; i < full.length; i++) {
    expect(rows[i]).toEqual([full[i]?.[at('Phone')], full[i]?.[at('Title')], full[i]?.[at('CID')]]);
  }
  expect(rows[1]?.[1]).toBe(`'=HYPERLINK("http://evil.example.com")`);
  expect(file.rows).toBe(3);
  const category = parseCsv((await run(['Category'])).text);
  expect(category[2]?.[0]).toBe("'+cmd|calc");
});

it('a header that no column has any more is skipped, and a choice of none of them gives every column', async () => {
  expect(parseCsv((await run(['Gone', 'Title'])).text)[0]).toEqual(['Title']);
  expect((await run(['Gone'])).text).toBe((await run()).text);
});
