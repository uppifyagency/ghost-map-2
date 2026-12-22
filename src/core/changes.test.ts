// History of a saved business: entry 10 of the 0.3 roadmap.
// The real core, exporter and backup reader on fake-indexeddb; the Maps answers and the clock are fake.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  placeKeyFromCid,
  type Command,
  type CommandResult,
  type KindHandler,
  type LibraryFilter,
  type PlaceChange,
  type PlaceKey,
  type PlacePatch,
  type RunConfig,
} from '../contract';
import { backupReader, exporter } from '../export';
import { parseEnvelope } from '../shell/envelope';
import { changesBetween, openState, sameTracked } from './changes';
import { restoreBatchHandler } from './engine';
import { openCore, type Core } from './index';
import { FakeTime, flush, refusal, testHandlers } from './test-kit';

const ALL: LibraryFilter = { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false };
const CHANGED: LibraryFilter = { ...ALL, changed: true };
const DAY = 86_400_000;
const CENTER = { lat: 45.65, lon: 13.77 };
const SEARCH: RunConfig = { kind: 'area', label: 'Trieste', shape: { kind: 'circle', center: CENTER, radiusKm: 1 }, spacingKm: 6.9, keywords: ['pizza'] };

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};
const UNO = key(101);
const DUE = key(202);

type Listing = Omit<PlacePatch, 'key' | 'source'>;
const at = (n: number, listing: Listing): PlacePatch => ({ key: key(n), source: 'maps', latitude: CENTER.lat, longitude: CENTER.lon, ...listing });

let dbs = 0;

/** One database, any number of worker lives. Every cell of a search answers what `maps` says now. */
class World {
  readonly time = new FakeTime();
  private readonly factory = new IDBFactory();
  private readonly name = `changes-${++dbs}`;
  maps: PlacePatch[] = [];
  /** While set, a cell waits for it before answering, like a request on its way back. */
  hold: Promise<void> | null = null;
  core!: Core;
  private dispose: () => void = () => undefined;

  private readonly cell: KindHandler<'cell'> = {
    kind: 'cell',
    run: async () => {
      const answer = this.maps;
      if (this.hold !== null) await this.hold;
      return { outcome: 'ok', places: answer, reviews: [], spawn: [], events: [], next: { tag: 'done' } };
    },
  };

  async wake(): Promise<this> {
    const scope = this.time.scope();
    this.dispose = scope.dispose;
    this.core = await openCore({
      indexedDB: this.factory, keyRange: IDBKeyRange, dbName: this.name,
      handlers: testHandlers({ cell: this.cell, 'restore-batch': restoreBatchHandler }),
      maps: { search: async () => refusal('network'), place: async () => refusal('network'), reviews: async () => refusal('network') },
      site: { fetch: async () => refusal('network') },
      clock: this.time, scheduler: scope, exporter, backup: backupReader,
      geocode: async () => null, openMapsTab: async () => true, readMapView: async () => ({ tag: 'no-maps-tab' }),
    });
    await this.cmd({ type: 'save-settings', settings: { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, minGapMs: 0 } } });
    return this;
  }

  kill(): void {
    this.dispose();
  }

  async cmd<T extends Command['type']>(command: Extract<Command, { type: T }>): Promise<CommandResult[T]> {
    const r = await this.core.commands.handle<T>(command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.value;
  }

  async go(ms = 5000): Promise<void> {
    for (let t = 0; t < ms; t += 500) {
      await this.time.advance(500);
      await flush();
    }
    await this.core.engine.settled();
    await flush();
  }

  /** An area search that ends before it returns. */
  async search(...maps: PlacePatch[]): Promise<void> {
    this.maps = maps;
    await this.cmd({ type: 'start-run', config: SEARCH });
    await this.go();
  }

  history(placeKey: PlaceKey): Promise<readonly PlaceChange[]> {
    return this.cmd({ type: 'place-changes', placeKey }).then((r) => r.changes);
  }

  async place(placeKey: PlaceKey) {
    const row = (await this.cmd({ type: 'library', filter: ALL, page: 0 })).rows.find((r) => r.place.key === placeKey);
    if (row === undefined) throw new Error(`no place ${placeKey}`);
    return row.place;
  }

  async backup(): Promise<string> {
    return (await this.cmd({ type: 'export', format: 'backup-jsonl' })).text;
  }

  async restore(text: string) {
    const reply = await this.cmd({ type: 'restore-backup', fileName: 'backup.jsonl', text });
    await this.go();
    return reply;
  }
}

const open = (): Promise<World> => new World().wake();

describe('which new value is a change', () => {
  it('ignores how a parser writes the same value', () => {
    expect(sameTracked('phone', '059 361196', '+39 059 361196')).toBe(true);
    expect(sameTracked('phone', '059 361196', '0039 059-361-196')).toBe(true);
    expect(sameTracked('phone', '059 361196', '059 361197')).toBe(false);
    expect(sameTracked('website', 'https://uno.test/', 'http://www.uno.test')).toBe(true);
    expect(sameTracked('website', 'https://uno.test/?utm_source=google', 'https://uno.test')).toBe(true);
    expect(sameTracked('website', 'https://uno.test/', 'https://due.test/')).toBe(false);
    expect(sameTracked('website', 'https://uno.test/a', 'https://uno.test/b')).toBe(false);
    expect(sameTracked('title', ' Bar  Uno ', 'Bar Uno')).toBe(true);
    expect(sameTracked('title', 'Bar Uno', 'Bar Due')).toBe(false);
    expect(sameTracked('rating', 4.5, 4.5000001)).toBe(true);
    expect(sameTracked('rating', 4.5, 4.6)).toBe(false);
  });

  it('reads the open state of the business, not of the hour', () => {
    expect(sameTracked('openStatus', 'Chiuso · Apre mar alle ore 08', 'Aperto 24 ore su 24')).toBe(true);
    expect(openState('Chiuso definitivamente')).toBe('closed-for-good');
    expect(openState('Temporarily closed')).toBe('closed-for-now');
    expect(openState('Dauerhaft geschlossen')).toBe('closed-for-good');
    expect(sameTracked('openStatus', 'Aperto', 'Chiuso temporaneamente')).toBe(false);
  });

  it('never counts an empty value or a first value', () => {
    const before = { ...emptyPlace(), title: 'Bar', phone: '040 1' };
    expect(changesBetween(UNO, before, { ...before, phone: null, rating: 4 }, 5)).toEqual([]);
    expect(changesBetween(UNO, { ...before, phone: '' }, { ...before, phone: '040 2' }, 5)).toEqual([]);
    expect(changesBetween(UNO, before, { ...before, title: 'Pub' }, 5)).toEqual([{ placeKey: UNO, at: 5, field: 'title', from: 'Bar', to: 'Pub' }]);
  });
});

describe('history of a saved business', () => {
  it('a new search keeps the new values and records each real change once, with its time', async () => {
    const w = await open();
    await w.search(at(101, { title: 'Bar Uno', rating: 4.5, reviewCount: 10, phone: '040 123456', website: 'https://uno.test/', openStatusShort: 'Chiuso' }));
    expect(await w.history(UNO)).toEqual([]);

    await w.time.advance(DAY);
    const t = w.time.now();
    await w.search(at(101, { title: ' Bar  Uno', rating: 4.7, reviewCount: 12, phone: '+39 040 123456', website: 'https://www.uno.test', openStatusShort: 'Aperto' }));
    const rows = await w.history(UNO);
    expect(rows.map(({ field, from, to }) => ({ field, from, to }))).toEqual([
      { field: 'rating', from: 4.5, to: 4.7 },
      { field: 'reviewCount', from: 10, to: 12 },
    ]);
    expect(rows.every((r) => r.at >= t && r.at <= w.time.now())).toBe(true);
    expect(await w.place(UNO)).toMatchObject({ title: 'Bar Uno', rating: 4.7, reviewCount: 12, phone: '040 123456', openStatusShort: 'Chiuso' });

    await w.time.advance(DAY);
    await w.search(at(101, { title: 'Bar Uno', rating: 4.7, reviewCount: 12, phone: null, website: null, openStatusShort: null }));
    expect(await w.history(UNO)).toHaveLength(2);
    expect(await w.place(UNO)).toMatchObject({ phone: '040 123456', website: 'https://uno.test/' });
  });

  it('a title, a phone and a closing are changes; newest first', async () => {
    const w = await open();
    await w.search(at(101, { title: 'Bar Uno', phone: '040 1234567', openStatusShort: 'Aperto' }));
    await w.time.advance(DAY);
    await w.search(at(101, { title: 'Bar Uno da Gino', phone: '040 7654321', openStatusShort: 'Aperto' }));
    await w.time.advance(DAY);
    await w.search(at(101, { title: 'Bar Uno da Gino', phone: '040 7654321', openStatusShort: 'Chiuso definitivamente' }));
    const rows = await w.history(UNO);
    expect(rows.map((r) => [r.field, r.from, r.to])).toEqual([
      ['openStatus', 'Aperto', 'Chiuso definitivamente'],
      ['title', 'Bar Uno', 'Bar Uno da Gino'],
      ['phone', '040 1234567', '040 7654321'],
    ]);
    expect(await w.place(UNO)).toMatchObject({ title: 'Bar Uno da Gino', phone: '040 7654321', openStatusShort: 'Chiuso definitivamente' });
  });

  it('keeps the newest rows of each business: the oldest go first', async () => {
    const w = await open();
    for (let n = 0; n <= 55; n++) {
      await w.search(at(101, { title: 'Bar Uno', reviewCount: n }));
      await w.time.advance(60_000);
    }
    const rows = await w.history(UNO);
    expect(rows).toHaveLength(50);
    expect(rows[0]).toMatchObject({ from: 54, to: 55 });
    expect(rows[49]).toMatchObject({ from: 5, to: 6 });
  });

  it('a worker killed mid-search and the repeated job record each change once', async () => {
    const w = await open();
    await w.search(at(101, { title: 'Bar Uno', rating: 4 }));
    await w.time.advance(DAY);
    let answer = (): void => undefined;
    w.hold = new Promise((resolve) => {
      answer = resolve;
    });
    w.maps = [at(101, { title: 'Bar Uno', rating: 3 })];
    await w.cmd({ type: 'start-run', config: SEARCH });
    await w.time.advance(500);
    await flush();
    const dead = w.core;
    w.kill();
    w.hold = null;
    await w.wake();
    await w.go();
    answer();
    await dead.engine.settled();
    await w.go();
    expect((await w.history(UNO)).map((r) => [r.field, r.from, r.to])).toEqual([['rating', 4, 3]]);
  });

  it('"recently changed" gives the same businesses to the list, the map, the counters and the filtered exports', async () => {
    const w = await open();
    await w.search(at(101, { title: 'Bar Uno', rating: 4 }), at(202, { title: 'Bar Due', rating: 4 }));
    await w.time.advance(DAY);
    await w.search(at(101, { title: 'Bar Uno', rating: 4.4 }), at(202, { title: 'Bar Due', rating: 4 }));

    const page = await w.cmd({ type: 'library', filter: CHANGED, page: 0 });
    expect(page.rows.map((r) => r.place.key)).toEqual([UNO]);
    expect(page.points.map((p) => p.key)).toEqual([UNO]);
    expect(page.total).toBe(1);
    const json = await w.cmd({ type: 'export', format: 'places-json', filter: CHANGED });
    const doc: { places: { key: string }[] } = JSON.parse(json.text);
    expect(doc.places.map((p) => p.key)).toEqual([UNO]);
    expect(json.rows).toBe(page.preview['places-json']);
    const csv = await w.cmd({ type: 'export', format: 'places-csv', filter: CHANGED });
    expect(csv.rows).toBe(page.preview['places-csv']);
    expect((await w.cmd({ type: 'library', filter: ALL, page: 0 })).total).toBe(2);
    expect(await w.cmd({ type: 'review-insights', scope: { tag: 'library', filter: CHANGED } })).toMatchObject({ reviews: 0 });

    await w.time.advance(31 * DAY);
    expect((await w.cmd({ type: 'library', filter: CHANGED, page: 0 })).total).toBe(0);
    expect(await w.history(UNO)).toHaveLength(1);
  });

  it('a filter without `changed` still parses, as an older panel sends it', () => {
    const library = (filter: unknown) => parseEnvelope({ gm2: 1, command: { type: 'library', filter, page: 0 } });
    expect(library(ALL)).toMatchObject({ ok: true, envelope: { command: { filter: ALL } } });
    expect(library(CHANGED)).toMatchObject({ ok: true, envelope: { command: { filter: { changed: true } } } });
    expect(library({ ...ALL, changed: 'yes' }).ok).toBe(false);
    expect(parseEnvelope({ gm2: 1, command: { type: 'place-changes', placeKey: UNO } }).ok).toBe(true);
    expect(parseEnvelope({ gm2: 1, command: { type: 'place-changes', placeKey: 'nope' } }).ok).toBe(false);
  });
});

describe('history in the backup', () => {
  async function changed(): Promise<World> {
    const w = await open();
    await w.search(at(101, { title: 'Bar Uno', rating: 4, phone: '040 111111' }));
    await w.time.advance(DAY);
    await w.search(at(101, { title: 'Bar Uno', rating: 4.5, phone: '040 222222' }));
    return w;
  }

  it('travels as `change` rows, counted in the header and in the export counter', async () => {
    const w = await changed();
    const text = await w.backup();
    const lines = text.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ places: 1, reviews: 0, annotations: 0, changes: 2 });
    expect(lines.filter((l) => l.type === 'change').map((l) => l.change.field).sort()).toEqual(['phone', 'rating']);
    const snapshot = await w.cmd({ type: 'snapshot' });
    expect(snapshot.totals.exportRows?.['backup-jsonl']).toBe(lines.length - 1);
    expect(backupReader.read(text)).toMatchObject({ declaredRows: 3, rejected: 0, skipped: { rows: 0, kinds: [], fields: [] } });
  });

  it('a restore brings the history back, twice without doubles, and an older backup invents nothing', async () => {
    const w = await changed();
    const text = await w.backup();
    const history = await w.history(UNO);

    const fresh = await open();
    expect(await fresh.restore(text)).toMatchObject({ declaredRows: 3, missingRows: 0 });
    expect(await fresh.history(UNO)).toEqual(history);
    await fresh.restore(text);
    expect(await fresh.history(UNO)).toEqual(history);
    expect(await fresh.place(UNO)).toMatchObject({ rating: 4.5, phone: '040 222222' });

    const old = await open();
    await old.search(at(101, { title: 'Bar Uno', rating: 4, phone: '040 111111' }));
    const older = await old.backup();
    await w.restore(older);
    expect(await w.history(UNO)).toEqual(history);
    expect(await w.place(UNO)).toMatchObject({ rating: 4.5, phone: '040 222222' });
  });

  it('a row of a place that is not saved, a damaged row and an unknown field are told apart', () => {
    const header = JSON.stringify({ format: 'ghost-map-2-backup', formatVersion: 1, createdAt: '2026-12-22T00:00:00.000Z', places: 0, reviews: 0, annotations: 0, changes: 3 });
    const row = { placeKey: UNO, at: 5, field: 'rating', from: 4, to: 5 };
    const text = [header, JSON.stringify({ type: 'change', change: row }), JSON.stringify({ type: 'change', change: { ...row, from: 'four' } }),
      JSON.stringify({ type: 'change', change: { ...row, field: 'title', from: 'A', to: 'B', why: 'x' } })].join('\n');
    const content = backupReader.read(text);
    expect(content.changes).toHaveLength(2);
    expect(content).toMatchObject({ declaredRows: 3, rejected: 1, skipped: { fields: ['change.why'] } });
  });
});

function emptyPlace() {
  return {
    title: null, category: null, phone: null, website: null, websiteDomain: null, address: null,
    addressFormatted: null, postcode: null, city: null, province: null, countryCode: null, timezone: null,
    adminRegions: null, latitude: null, longitude: null, rating: null, reviewCount: null, reviewDistribution: null,
    reviewThemes: null, reviewSnippet: null, openingHours: null, hoursWeekly: null, openStatusShort: null,
    openStatusFull: null, description: null, claimStatus: null, lastUpdatedByOwner: null, googleMapsUrl: null,
    placeId: null, featureId: null, knowledgeGraphId: null, categoryNames: null, categoryCodes: null,
    searchResultType: null, priceRange: null, priceHistogram: null, reservationUrl: null, reservationDomain: null,
    primaryPhotoUrl: null, ownerName: null, ownerId: null, ownerPhotoUrl: null, serviceOptions: null, emails: null,
    pec: null, social: null, partitaIva: null, codiceFiscale: null,
  };
}
