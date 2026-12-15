// Test kit: fake time, a fake wire whose answers the test delivers one by one,
// and a harness that kills and wakes the core on one IndexedDB database.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import {
  placeKeyFromCid,
  type BackupReader,
  type Bounds,
  type Epoch,
  type Exporter,
  type GateResult,
  type HandlerTable,
  type KindHandler,
  type MapViewReading,
  type MapsTransport,
  type Refusal,
  type RunConfig,
  type RunId,
  DEFAULT_SETTINGS,
  type PlaceKey,
  type PlacePatch,
  type ReviewDraft,
  type ReviewsPage,
  type SearchPage,
  type SitePage,
  type SiteTransport,
  type Step,
} from '../contract';
import type { Scheduler } from './engine';
import { openCore, type Core } from './index';
import { restoreBatchHandler } from './engine';

// ---- time -------------------------------------------------------------------

type Timer = { at: number; order: number; fn: () => void; scope: number };

export class FakeTime {
  current = 1_000_000;
  private timers: Timer[] = [];
  private order = 0;
  private scopes = 0;
  private readonly dead = new Set<number>();

  now(): number {
    return this.current;
  }

  /** A scheduler that belongs to one worker life. Disposing it drops its timers, like a killed worker. */
  scope(): Scheduler & { dispose(): void } {
    const id = ++this.scopes;
    return {
      later: (ms, fn) => {
        if (this.dead.has(id)) return () => undefined;
        const t: Timer = { at: this.current + Math.max(0, ms), order: ++this.order, fn, scope: id };
        this.timers.push(t);
        return () => {
          this.timers = this.timers.filter((x) => x !== t);
        };
      },
      dispose: () => {
        this.dead.add(id);
        this.timers = this.timers.filter((t) => t.scope !== id);
      },
    };
  }

  /** Moves time forward, firing due timers in order and draining after each. */
  async advance(ms: number): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at || a.order - b.order)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.current = Math.max(this.current, due.at);
      due.fn();
      await flush();
    }
    this.current = target;
  }
}

/** Lets every queued task and microtask run. fake-indexeddb resolves requests on macrotasks. */
export async function flush(rounds = 3): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => immediate(r));
}
const nodeImmediate: unknown = Reflect.get(globalThis, 'setImmediate');
const immediate = (fn: () => void): void => {
  if (typeof nodeImmediate === 'function') Reflect.apply(nodeImmediate, globalThis, [fn]);
  else setTimeout(fn, 0);
};

// ---- wire -------------------------------------------------------------------

export type WireCall = {
  readonly id: number;
  readonly kind: 'search' | 'place' | 'reviews' | 'site';
  readonly subject: string;
  readonly cursor: string | null;
  readonly signal: AbortSignal;
  settle(answer: WireAnswer): void;
  settled: boolean;
};

/** What the test says the network answered: a page (with or without a next one) or a refusal. */
export type WireAnswer = { readonly ok: true; readonly next: string | null } | ({ readonly ok: false } & Refusal);

/** A network the test drives: each request waits until the test answers it. */
export class Wire {
  readonly open: WireCall[] = [];
  readonly started: WireCall[] = [];
  private ids = 0;
  /** Called synchronously when a request leaves the gate. */
  onStart: (call: WireCall) => void = () => undefined;
  /**
   * Whether a request ignores its abort signal and answers only when the test says so,
   * like an answer already on its way back. Otherwise an abort settles it at once, like fetch.
   */
  ignoresAbort: (call: WireCall) => boolean = () => false;
  /** The reviews a reviews page carries, by the cursor it was asked with. None unless a test says so. */
  reviewsFor: (placeKey: PlaceKey, cursor: string | null) => readonly ReviewDraft[] = () => [];

  private call<T>(
    kind: WireCall['kind'],
    subject: string,
    cursor: string | null,
    signal: AbortSignal,
    build: (next: string | null) => T,
  ): Promise<GateResult<T>> {
    return new Promise((resolve) => {
      const call: WireCall = {
        id: ++this.ids,
        kind,
        subject,
        cursor,
        signal,
        settled: false,
        settle: (r) => {
          if (call.settled) return;
          call.settled = true;
          const i = this.open.indexOf(call);
          if (i >= 0) this.open.splice(i, 1);
          resolve(r.ok ? { ok: true, value: build(r.next) } : r);
        },
      };
      this.open.push(call);
      this.started.push(call);
      this.onStart(call);
      if (!this.ignoresAbort(call)) signal.addEventListener('abort', () => call.settle(refusal('network')), { once: true });
    });
  }

  readonly maps: MapsTransport = {
    search: (q, signal) =>
      this.call<SearchPage>('search', `${q.keyword}|${q.center.lat.toFixed(5)},${q.center.lon.toFixed(5)}`, q.cursor, signal, (next) => ({
        places: [],
        next,
        saturated: false,
      })),
    place: (t, signal) => this.call<PlacePatch>('place', t.placeKey, null, signal, () => ({ key: t.placeKey, source: 'maps' })),
    reviews: (q, signal) =>
      this.call<ReviewsPage>('reviews', q.placeKey, q.cursor, signal, (next) => ({ reviews: this.reviewsFor(q.placeKey, q.cursor), next })),
  };

  readonly site: SiteTransport = {
    fetch: (req) => this.call<SitePage>('site', req.url, null, req.signal, () => ({ url: req.url, finalUrl: req.url, status: 200, body: '' })),
  };
}

export const refusal = (outcome: Refusal['outcome'], retryAfterMs: number | null = null): { readonly ok: false } & Refusal => ({
  ok: false,
  outcome,
  retryAfterMs,
  detail: 'test',
});

// ---- handlers ---------------------------------------------------------------

/** The place a cell job saves on its last page, and on its first page when it has two. */
export function finalKey(jobId: string): PlaceKey {
  return cidOf(`${jobId}|final`);
}
export function pageKey(jobId: string): PlaceKey {
  return cidOf(`${jobId}|page`);
}
function cidOf(s: string): PlaceKey {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) h = ((h ^ BigInt(s.charCodeAt(i))) * 0x100000001b3n) & 0xffffffffffffffffn;
  const key = placeKeyFromCid(h.toString(10));
  if (key === null) throw new Error('cid');
  return key;
}

/** Cells of the test: the wire says whether the page is ok and whether a second page exists. */
export const cellHandler: KindHandler<'cell'> = {
  kind: 'cell',
  run: async (job, ctx): Promise<Step> => {
    const r = await ctx.gate.search({ keyword: job.input.keyword, center: job.input.center, zoom: job.input.zoom, cursor: job.cursor, locale: ctx.settings.maps }, ctx.signal);
    if (!r.ok) return { outcome: r.outcome, places: [], reviews: [], spawn: [], events: [], next: { tag: 'retry', afterMs: r.retryAfterMs ?? 0 } };
    const more = r.value.next !== null && job.cursor === null;
    const key = more ? pageKey(job.id) : finalKey(job.id);
    const places: PlacePatch[] = [{ key, source: 'maps', title: job.id, stamp: { runId: job.runId, shape: { kind: 'circle', center: job.input.center, radiusKm: 5 } } }];
    return {
      outcome: 'ok',
      places,
      reviews: [],
      spawn: [],
      events: [{ type: 'place-found', title: job.id, count: 1 }],
      next: more && r.value.next !== null ? { tag: 'continue', cursor: r.value.next } : { tag: 'done' },
    };
  },
};

const unused = <K extends 'place' | 'reviews' | 'site-email'>(kind: K): KindHandler<K> => ({
  kind,
  run: async () => ({ outcome: 'parse_error', places: [], reviews: [], spawn: [], events: [], next: { tag: 'fail', retryable: false } }),
});

export const testHandlers = (over: Partial<HandlerTable> = {}): HandlerTable => ({
  cell: over.cell ?? cellHandler,
  place: over.place ?? unused('place'),
  reviews: over.reviews ?? unused('reviews'),
  'site-email': over['site-email'] ?? unused('site-email'),
  'restore-batch': over['restore-batch'] ?? restoreBatchHandler,
});

/** Every place included, every address once: the export rules without the radius filter. */
export const allCounts: Exporter['count'] = ({ places, reviewsByPlace }) => {
  const reviews = [...reviewsByPlace.values()].reduce((a, b) => a + b, 0);
  const emails = new Set(places.flatMap((p) => p.emails ?? [])).size;
  const failed = places.filter((p) => p.emailStatus !== 'none' && p.emailStatus !== 'found').length;
  return {
    'places-csv': places.length,
    'places-json': places.length,
    'emails-md': emails,
    'failed-csv': failed,
    'reviews-csv': reviews,
    'reviews-jsonl': reviews,
    'backup-jsonl': places.length + reviews,
  };
};

export const nullExporter: Exporter = {
  count: allCounts,
  run: async ({ source }) => {
    let rows = 0;
    for await (const _ of source.places()) rows++;
    return { fileName: 'x.csv', mime: 'text/csv', text: '', rows, outOfRadius: 0 };
  },
};

export const jsonBackup: BackupReader = {
  read: (text) => {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || !('places' in parsed) || !Array.isArray(parsed.places)) {
      throw { code: 'invalid', message: 'not a backup' };
    }
    const reviews = 'reviews' in parsed && Array.isArray(parsed.reviews) ? parsed.reviews : [];
    return { declaredRows: parsed.places.length, places: parsed.places, reviews, rejected: 0 };
  },
};

// ---- harness ----------------------------------------------------------------

let dbCounter = 0;

/** One database, many worker lives. `kill` drops the live instance; its answers on the wire can still arrive. */
export class Harness {
  readonly time = new FakeTime();
  readonly wire = new Wire();
  readonly factory = new IDBFactory();
  readonly dbName = `gm2-test-${++dbCounter}`;
  core: Core | null = null;
  private scope: ReturnType<FakeTime['scope']> | null = null;
  /** Every instance ever started, so late commits of dead ones can be awaited. */
  readonly lives: Core[] = [];
  mapsTabOpened = 0;
  /** What the Maps runtime reads from the user's Maps tab. Tests set it. */
  mapView: MapViewReading = { tag: 'no-maps-tab' };

  constructor(private readonly handlers: HandlerTable = testHandlers(), private readonly random: () => number = Math.random) {}

  async wake(): Promise<Core> {
    if (this.core !== null) throw new Error('already awake');
    this.scope = this.time.scope();
    const core = await openCore({
      indexedDB: this.factory,
      keyRange: IDBKeyRange,
      dbName: this.dbName,
      handlers: this.handlers,
      maps: this.wire.maps,
      site: this.wire.site,
      clock: this.time,
      scheduler: this.scope,
      exporter: nullExporter,
      backup: jsonBackup,
      geocode: async (q) => (q === 'Trieste' ? { center: { lat: 45.65, lon: 13.77 }, label: 'Trieste' } : null),
      readMapView: async () => this.mapView,
      openMapsTab: async () => {
        this.mapsTabOpened++;
        return true;
      },
      random: this.random,
    });
    this.core = core;
    this.lives.push(core);
    return core;
  }

  kill(): void {
    this.scope?.dispose();
    this.scope = null;
    this.core = null;
  }

  live(): Core {
    if (this.core === null) throw new Error('worker is dead');
    return this.core;
  }

  /** Waits until every instance, dead or alive, has finished what it already started. */
  async settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await flush();
      for (const c of this.lives) await c.engine.settled();
    }
    await flush();
  }

  async epoch(): Promise<Epoch> {
    return (await this.live().ledger.meta()).epoch;
  }
}

// ---- scenario helpers ---------------------------------------------------------

export const area = (keywords: [string, ...string[]] = ['pizza'], radiusKm = 5): Extract<RunConfig, { kind: 'area' }> => ({
  kind: 'area',
  label: 'Trieste',
  shape: { kind: 'circle', center: { lat: 45.65, lon: 13.77 }, radiusKm },
  spacingKm: 6.9,
  keywords,
});

/** About 7.8 x 6.7 km around Trieste, as a Maps view at zoom 13 would read. */
export const TRIESTE_VIEW: Bounds = { south: 45.62, west: 13.72, north: 45.68, east: 13.82 };

export const rectArea = (keywords: [string, ...string[]] = ['pizza'], bounds: Bounds = TRIESTE_VIEW): Extract<RunConfig, { kind: 'area' }> => ({
  kind: 'area',
  label: 'Map view 45.650, 13.770',
  shape: { kind: 'rect', bounds },
  spacingKm: 6.9,
  keywords,
});

export async function boot(h: Harness, minGapMs = 0, concurrency = 2): Promise<void> {
  await h.wake();
  const r = await h.live().commands.handle({ type: 'save-settings', settings: { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, minGapMs, concurrency } } });
  if (!r.ok) throw new Error(r.error.message);
}

export async function start(h: Harness, config: RunConfig = area()): Promise<RunId> {
  const r = await h.live().commands.handle({ type: 'start-run', config });
  if (!r.ok) throw new Error(r.error.message);
  await h.settle();
  return r.value.runId;
}


/** Seeded PRNG (mulberry32), so a failing schedule can be replayed from its seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

