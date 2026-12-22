// Contact management in the library: entry 9 of the 0.3 roadmap.
// Status and tag filters give the same businesses everywhere, and the exports carry status, note and tags.
import { describe, expect, it } from 'vitest';
import { epoch, placeKeyFromCid, reviewId as asId, type Command, type CommandResult, type LibraryFilter, type Place, type PlaceKey, type Review } from '../contract';
import { backupText } from '../export/backup';
import { COLUMN_HEADERS } from '../export/places-csv';
import { makePlace, parseCsv } from '../export/test-support';
import { parseEnvelope } from '../shell/envelope';
import { columnRows } from '../ui/plans';
import { Archive } from './archive-kit';

const ALL: LibraryFilter = { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false };

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

let n = 0;
const review = (placeKey: PlaceKey, rating: Review['rating']): Review => ({
  placeKey, reviewId: asId(`r${++n}`), rating, text: '', language: null, publishedAt: null, editedAt: null, ownerReply: null, author: null, epoch: epoch(1), fetchedAt: 0,
});

const PLACES: Place[] = [
  makePlace(1, { title: 'Pizzeria Uno', latitude: 45, longitude: 13, phone: '059 111111', countryCode: 'IT', reviewsFetched: 2 }),
  makePlace(2, { title: 'Bar Due', latitude: 45, longitude: 13, reviewsFetched: 1 }),
  makePlace(3, { title: 'Forno Tre', latitude: 45, longitude: 13, reviewsFetched: 1 }),
  makePlace(4, { title: 'Osteria Quattro', latitude: 45, longitude: 13, reviewsFetched: 1 }),
];
const REVIEWS: Review[] = [review(key(1), 5), review(key(1), 4), review(key(2), 1), review(key(3), 2), review(key(4), 3)];

async function seeded(): Promise<Archive> {
  const a = await new Archive().open();
  await a.restore(backupText(PLACES, REVIEWS, 1_765_000_000_000));
  return a;
}

const cmd = <T extends Command['type']>(a: Archive, c: Extract<Command, { type: T }>): Promise<CommandResult[T]> => a.cmd<T>(c);

async function annotated(): Promise<Archive> {
  const h = await seeded();
  await cmd(h, { type: 'annotate', placeKeys: [key(1)], edit: { status: 'contacted', note: '=SUM(A1:A9), call "Mario"', tags: ['Vip', 'Forno a legna'] } });
  await cmd(h, { type: 'annotate', placeKeys: [key(2), key(3)], edit: { status: 'customer', addTags: ['vip'] } });
  return h;
}

/** What each output says about the filtered library, by business title. */
async function everywhere(h: Archive, filter: LibraryFilter) {
  const library = await cmd(h, { type: 'library', filter, page: 0 });
  const csv = await cmd(h, { type: 'export', format: 'places-csv', filter });
  const json = await cmd(h, { type: 'export', format: 'places-json', filter });
  const insights = await cmd(h, { type: 'review-insights', scope: { tag: 'library', filter } });
  const titles = (rows: readonly { title: string | null }[]) => rows.map((r) => r.title ?? '').sort();
  const table = parseCsv(csv.text);
  const header = table[0] ?? [];
  return {
    list: titles(library.rows.map((r) => r.place)),
    map: titles(library.points),
    counter: library.preview['places-csv'],
    csv: table.slice(1).map((r) => r[header.indexOf('Title')] ?? '').sort(),
    json: titles(JSON.parse(json.text).places),
    reviews: insights.reviews,
  };
}

describe('status and tag filters', () => {
  it('give the same businesses in the list, the map, the counters, the filtered exports and the review analysis', async () => {
    const h = await annotated();
    const same = (titles: string[], reviews: number) => ({ list: titles, map: titles, counter: titles.length, csv: titles, json: titles, reviews });

    expect(await everywhere(h, { ...ALL, contact: 'customer' })).toEqual(same(['Bar Due', 'Forno Tre'], 2));
    expect(await everywhere(h, { ...ALL, contact: 'contacted' })).toEqual(same(['Pizzeria Uno'], 2));
    expect(await everywhere(h, { ...ALL, contact: 'none' })).toEqual(same(['Osteria Quattro'], 1));
    expect(await everywhere(h, { ...ALL, tag: 'VIP' })).toEqual(same(['Bar Due', 'Forno Tre', 'Pizzeria Uno'], 4));
    expect(await everywhere(h, { ...ALL, tag: 'forno a legna', contact: 'contacted' })).toEqual(same(['Pizzeria Uno'], 2));
    expect(await everywhere(h, { ...ALL, tag: 'forno a legna', contact: 'customer' })).toEqual(same([], 0));
    expect(await everywhere(h, { ...ALL, contact: 'all', tag: '' })).toEqual(same(['Bar Due', 'Forno Tre', 'Osteria Quattro', 'Pizzeria Uno'], 5));
  });

  it('the library lists every tag in use, once, for the tag filter', async () => {
    const h = await annotated();
    const page = await cmd(h, { type: 'library', filter: ALL, page: 0 });
    expect(page.tags).toEqual(['Forno a legna', 'Vip']);
  });

  it('a sender that does not know the new fields still works, and a bad value is refused at the boundary', () => {
    const old = parseEnvelope({ gm2: 1, epoch: 1, command: { type: 'library', filter: ALL, page: 0 } });
    expect(old).toMatchObject({ ok: true, envelope: { command: { filter: ALL } } });
    const both = parseEnvelope({ gm2: 1, epoch: 1, command: { type: 'export', format: 'places-csv', filter: { ...ALL, contact: 'replied', tag: 'Vip' } } });
    expect(both).toMatchObject({ ok: true, envelope: { command: { filter: { contact: 'replied', tag: 'Vip' } } } });
    expect(parseEnvelope({ gm2: 1, epoch: 1, command: { type: 'library', filter: { ...ALL, contact: 'maybe' }, page: 0 } })).toMatchObject({ ok: false });
  });
});

describe('exports carry what the user wrote', () => {
  it('the places CSV keeps every old cell byte for byte and adds Contact Status, Note and Tags at the end', async () => {
    const h = await annotated();
    const OLD = COLUMN_HEADERS.slice(0, -3);
    expect([OLD.length, OLD.at(-1)]).toEqual([61, 'Feature ID']);
    const full = (await cmd(h, { type: 'export', format: 'places-csv' })).text.split('\n');
    await cmd(h, { type: 'save-csv-columns', chosen: OLD });
    const old = (await cmd(h, { type: 'export', format: 'places-csv' })).text.split('\n');
    const at = (title: string) => full.findIndex((l) => l.startsWith(`${title},`));
    expect(full[0]).toBe(`${old[0]},Contact Status,Note,Tags`);
    expect(full[at('Pizzeria Uno')]).toBe(`${old[at('Pizzeria Uno')]},contacted,"'=SUM(A1:A9), call ""Mario""",Vip | Forno a legna`);
    expect(full[at('Bar Due')]).toBe(`${old[at('Bar Due')]},customer,,vip`);
    expect(full[at('Osteria Quattro')]).toBe(`${old[at('Osteria Quattro')]},,,`);
    const uno = parseCsv(full.join('\n')).find((r) => r[0] === 'Pizzeria Uno') ?? [];
    expect(uno.slice(-3)).toEqual(['contacted', `'=SUM(A1:A9), call "Mario"`, 'Vip | Forno a legna']);
  });

  it('the places JSON adds contactStatus, note and tags at the end of each place', async () => {
    const h = await annotated();
    const doc = JSON.parse((await cmd(h, { type: 'export', format: 'places-json', filter: { ...ALL, tag: 'vip' } })).text);
    const uno = doc.places.find((p: { title: string }) => p.title === 'Pizzeria Uno');
    expect(Object.keys(uno).slice(-3)).toEqual(['contactStatus', 'note', 'tags']);
    expect(uno).toMatchObject({ contactStatus: 'contacted', note: '=SUM(A1:A9), call "Mario"', tags: ['Vip', 'Forno a legna'] });
    const plain = JSON.parse((await cmd(h, { type: 'export', format: 'places-json', filter: { ...ALL, contact: 'none' } })).text);
    expect(plain.places[0]).toMatchObject({ contactStatus: null, note: '', tags: [] });
  });

  it('a saved column choice offers the new columns as new and leaves them out of the file', async () => {
    const h = await annotated();
    const before = COLUMN_HEADERS.filter((c) => !['Contact Status', 'Note', 'Tags'].includes(c));
    await cmd(h, { type: 'save-csv-columns', chosen: ['Title', 'Phone'] });
    const plans = (await cmd(h, { type: 'snapshot' })).plans;
    if (!plans?.choice) throw new Error('choice');
    const older = { ...plans.choice, seen: before };
    const rows = columnRows(plans.columns, older);
    expect(rows.filter((r) => r.isNew).map((r) => r.header)).toEqual(['Contact Status', 'Note', 'Tags']);
    expect(rows.filter((r) => r.isNew).every((r) => !r.on)).toBe(true);
    const file = parseCsv((await cmd(h, { type: 'export', format: 'places-csv' })).text);
    expect(file[0]).toEqual(['Title', 'Phone']);
  });
});
