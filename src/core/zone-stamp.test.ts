import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { life, placeKeyFromCid, type ExportFormat, type JobInput, type LibraryFilter, type PlaceKey, type PlacePatch, type RunConfig, type RunId } from '../contract';
import { backupReader, exporter } from '../export';
import { Commands } from './commands';
import { Ledger } from './ledger';
import { Harness } from './test-kit';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

/** A circle of 5 km. The place sits at its centre for `inside`, about 10 km north of it for `nearby`. */
const circle = (lat: number): Extract<RunConfig, { kind: 'area' }> => ({
  kind: 'area', label: 'Port', shape: { kind: 'circle', center: { lat, lon: 13.77 }, radiusKm: 5 }, spacingKm: 6.9, keywords: ['bar'],
});
const inside = circle(45.65);
const nearby = circle(45.74);

const bar: PlacePatch = {
  key: key(77), source: 'maps', title: 'Bar Two', latitude: 45.65, longitude: 13.77, phone: '+39 040 1',
  website: 'https://bar-two.example', emails: ['info@bar-two.example'], emailStatus: 'found',
};

const all: LibraryFilter = { area: null, query: '', email: 'all', source: 'all', website: false, phone: false, reviews: false };
const FORMATS: readonly ExportFormat[] = ['places-csv', 'places-json', 'emails-md'];

class Bench {
  private tokens = 0;
  private constructor(readonly ledger: Ledger, readonly commands: Commands) {}

  static async open(): Promise<Bench> {
    const ledger = await Ledger.open('zone-stamp', new IDBFactory(), IDBKeyRange);
    await ledger.startLife(0);
    const h = new Harness();
    const { engine } = await h.wake();
    const commands = new Commands({
      ledger, engine, clock: h.time, exporter, backup: backupReader, geocode: async () => null,
      openMapsTab: async () => false, readMapView: async () => ({ tag: 'no-maps-tab' }),
    });
    return new Bench(ledger, commands);
  }

  /** One area run whose single cell hands in `places`, committed through the ledger. */
  async search(config: RunConfig, places: readonly PlacePatch[], now: number): Promise<RunId> {
    const cell: JobInput = { kind: 'cell', keyword: 'bar', center: { lat: 45.65, lon: 13.77 }, zoom: 14, cell: '0' };
    const id = await this.ledger.createRun(config, now, () => [cell]);
    await this.commitNext(id, places, now);
    return id;
  }

  /** A restore of a backup file, its batch committed as the restore handler hands it in. */
  async restore(text: string, now: number): Promise<void> {
    const r = await this.commands.handle({ type: 'restore-backup', fileName: 'backup.txt', text });
    if (!r.ok) throw new Error(r.error.message);
    await this.commitNext(r.value.runId, null, now);
  }

  private async commitNext(id: RunId, places: readonly PlacePatch[] | null, now: number): Promise<void> {
    const meta = await this.ledger.meta();
    const lease = await this.ledger.lease({ life: life(meta.life), now, slots: () => () => true, token: () => `t${++this.tokens}`, until: () => now + 1_000 });
    const job = lease.jobs.find((j) => j.runId === id);
    if (job === undefined || job.lease === null || job.state.tag !== 'leased') throw new Error(`no pending job for ${id}`);
    const handed = places ?? (job.input.kind === 'restore-batch' ? job.input.places : []);
    const step = { outcome: 'ok' as const, places: handed, reviews: [], spawn: [], events: [], next: { tag: 'done' as const } };
    const r = await this.ledger.commit({ life: job.state.life, lease: job.lease, epoch: meta.epoch, jobId: job.id, step, now, host: 'www.google.com', policy: { decide: () => ({ tag: 'done' }), stalled: () => false } });
    if (r.tag !== 'committed') throw new Error(`refused: ${r.reason}`);
    await this.ledger.startLife(now);
  }

  /** What the user sees: the counters and the rows of every normal export, with or without a search filter. */
  async seen(area: RunId | null = null): Promise<{ exportable: number; outOfRadius: number; rows: Record<string, number> }> {
    const s = await this.commands.handle({ type: 'snapshot' });
    if (!s.ok) throw new Error(s.error.message);
    const rows: Record<string, number> = {};
    for (const format of FORMATS) {
      const f = await this.commands.handle({ type: 'export', format, filter: { ...all, area } });
      if (!f.ok) throw new Error(f.error.message);
      rows[format] = f.value.rows;
    }
    return { exportable: s.value.totals.exportablePlaces, outOfRadius: s.value.totals.outOfRadius, rows };
  }

  async backup(): Promise<string> {
    const f = await this.commands.handle({ type: 'export', format: 'backup-jsonl', filter: all });
    if (!f.ok) throw new Error(f.error.message);
    return f.value.text;
  }
}

const IN = { exportable: 1, outOfRadius: 0, rows: { 'places-csv': 1, 'places-json': 1, 'emails-md': 1 } };
const OUT = { exportable: 0, outOfRadius: 1, rows: { 'places-csv': 0, 'places-json': 0, 'emails-md': 0 } };

describe('area filter across searches', () => {
  it('a place found outside one search and then inside another is in every normal export', async () => {
    const b = await Bench.open();
    const a = await b.search(nearby, [bar], 10);
    expect(await b.seen()).toEqual(OUT);
    const second = await b.search(inside, [bar], 20);
    expect(await b.seen()).toEqual(IN);
    expect((await b.seen(second)).rows).toEqual(IN.rows);
    expect((await b.seen(a)).rows).toEqual(OUT.rows);
  });

  it('a later search that sees the place outside its area does not take it out', async () => {
    const b = await Bench.open();
    await b.search(inside, [bar], 10);
    const later = await b.search(nearby, [bar], 20);
    expect(await b.seen()).toEqual(IN);
    expect((await b.seen(later)).rows).toEqual(OUT.rows);
  });

  it('a place without coordinates keeps the stamp of the first search', async () => {
    const b = await Bench.open();
    const { latitude: _lat, longitude: _lon, ...blind } = bar;
    const first = await b.search(nearby, [blind], 10);
    await b.search(inside, [blind], 20);
    expect((await b.ledger.place(bar.key))?.stamp?.runId).toBe(first);
  });

  it('a restore keeps the stamp that contains the place, whichever side holds it', async () => {
    const source = await Bench.open();
    await source.search(inside, [bar], 10);
    const containing = await source.backup();
    const far = await Bench.open();
    await far.search(nearby, [bar], 10);
    const outside = await far.backup();

    const target = await Bench.open();
    await target.search(nearby, [bar], 30);
    expect(await target.seen()).toEqual(OUT);
    await target.restore(containing, 2_000_000);
    expect(await target.seen()).toEqual(IN);
    await target.restore(outside, 2_000_100);
    expect(await target.seen()).toEqual(IN);
  });
});
