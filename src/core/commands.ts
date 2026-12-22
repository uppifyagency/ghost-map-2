// One entry point for every Command. Stop and Pause abort the work in memory,
// write the status, and only then reply.
import {
  CHANGE_LIMITS,
  LIBRARY_PAGE_SIZE,
  placeKeyFromImport,
  type Annotation,
  type BackupContent,
  type BackupReader,
  type Command,
  type CommandError,
  type CommandResult,
  type Exporter,
  type JobInput,
  type LatLon,
  type LibraryFilter,
  type MapViewReading,
  type PlaceChange,
  type PlacePatch,
  type Reply,
  type ReviewDraft,
  type Settings,
} from '../contract';
import { hostWithoutWww } from '../email/url';
import { libraryMatches, selection } from '../export/selection';
import type { Clock, Engine } from './engine';
import { LedgerRefusal, type Ledger } from './ledger';
import { planner, validateConfig } from './plan';
import { reviewInsights } from './review-insights';
import { tagsInUse } from './annotations';
import { exportColumns, planCommands, readPlans } from './plans';
import { buildSnapshot, type StorageEstimate } from './snapshot';

export type Geocoder = (query: string) => Promise<{ center: LatLon; label: string } | null>;

export type CommandDeps = {
  readonly ledger: Ledger;
  readonly engine: Engine;
  readonly clock: Clock;
  readonly exporter: Exporter;
  readonly backup: BackupReader;
  readonly geocode: Geocoder;
  /** Brings the Maps work tab to the front. False when there is no tab to show. */
  readonly openMapsTab: () => Promise<boolean>;
  /** Reads the map the user has open in a Google Maps tab. */
  readonly readMapView: () => Promise<MapViewReading>;
  readonly storage?: StorageEstimate;
};

type CommandOf<T extends Command['type']> = Extract<Command, { type: T }>;
type Table = { readonly [T in Command['type']]: (c: CommandOf<T>) => Promise<CommandResult[T]> };

/** Places per restore-batch job. */
export const RESTORE_BATCH = 200;
const DAY_MS = 86_400_000;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

class Invalid extends Error {
  constructor(readonly error: CommandError) {
    super(error.message);
  }
}
const invalid = (message: string): Invalid => new Invalid({ code: 'invalid', message });

export class Commands {
  private readonly table: Table;

  constructor(deps: CommandDeps) {
    const { ledger, engine, clock } = deps;
    const storage: StorageEstimate = deps.storage ?? (async () => ({ usedBytes: 0, quotaBytes: 0 }));
    const changedSince = (filter: LibraryFilter): number | null => (filter.changed === true ? clock.now() - CHANGE_LIMITS.recentDays * DAY_MS : null);
    const cutoff = (olderThanDays: number): number => {
      if (!Number.isFinite(olderThanDays) || olderThanDays < 0) throw invalid('olderThanDays must be zero or more');
      return clock.now() - olderThanDays * DAY_MS;
    };
    this.table = {
      snapshot: async () => {
        const [snapshot, plans] = await Promise.all([buildSnapshot(ledger, deps.exporter, storage), readPlans(ledger)]);
        return { ...snapshot, plans };
      },
      'start-run': async (c) => {
        const errors = validateConfig(c.config);
        if (errors.length > 0) throw invalid(errors.join('\n'));
        const runId = await ledger.createRun(c.config, clock.now(), planner(c.config));
        void engine.tick();
        return { runId };
      },
      'pause-run': async (c) => {
        engine.halt(c.runId);
        return { status: await ledger.setRunStatus(c.runId, 'pause', clock.now()) };
      },
      'stop-run': async (c) => {
        engine.halt(c.runId);
        const status = await ledger.setRunStatus(c.runId, 'stop', clock.now());
        // Stopping an area search may have started the next queued one.
        void engine.tick();
        return { status };
      },
      'resume-run': async (c) => {
        const status = await ledger.setRunStatus(c.runId, 'resume', clock.now());
        engine.release(c.runId);
        return { status };
      },
      'retry-missing-cells': async (c) => {
        const requeued = await ledger.retryMissingCells(c.runId, clock.now());
        engine.release(c.runId);
        return { requeued };
      },
      'open-maps-tab': async () => ({ opened: await deps.openMapsTab() }),
      'read-map-view': () => deps.readMapView(),
      'watch-state': () => ledger.watchState(),
      geocode: async (c) => {
        const q = c.query.trim();
        if (q === '') throw invalid('Please enter a city');
        const found = await deps.geocode(q);
        if (found === null) throw new Invalid({ code: 'not_found', message: `no place called ${q}` });
        return found;
      },
      'import-websites': async (c) => {
        const patches = new Map<string, PlacePatch>();
        let rejected = 0;
        let duplicates = 0;
        for (const raw of c.hosts) {
          const site = normalizeHost(raw);
          if (site === null) {
            rejected++;
            continue;
          }
          const { host, visit } = site;
          const key = placeKeyFromImport(host, fnv1a(host));
          if (patches.has(key)) {
            duplicates++;
            continue;
          }
          patches.set(key, { key, source: 'import', website: `https://${visit}`, websiteDomain: host, title: host });
        }
        const r = await ledger.importPlaces([...patches.values()], clock.now());
        return { added: r.added, duplicates: duplicates + r.duplicates, rejected };
      },
      library: async ({ filter, page }) => {
        const { history, rows, annotations } = await ledger.libraryRows(filter.area, libraryMatches(filter), false, changedSince(filter));
        const places = rows.map(r => r.place);
        const reviewsByPlace = new Map(places.map(p => [p.key, p.reviewsFetched]));
        const { 'backup-jsonl': _backup, ...preview } = deps.exporter.count({ places, reviewsByPlace });
        const current = Math.min(page, Math.max(0, Math.ceil(rows.length / LIBRARY_PAGE_SIZE) - 1));
        const start = current * LIBRARY_PAGE_SIZE;
        return {
          history, total: rows.length, page: current, preview, tags: tagsInUse(annotations.values()),
          points: places.map(({ key, title, latitude, longitude }, i) => ({
            key, title, latitude, longitude, page: Math.floor(i / LIBRARY_PAGE_SIZE),
          })),
          rows: rows.slice(start, start + LIBRARY_PAGE_SIZE).map(({ place, observedAt }) => {
            const annotation = annotations.get(place.key);
            return {
              observedAt, included: selection.includes(place),
              place: { ...place, emails: selection.emailsOf(place), pec: selection.pecOf(place) },
              ...(annotation === undefined ? {} : { annotation }),
            };
          }),
        };
      },
      export: async ({ format, filter }) => {
        const columns = format === 'places-csv' ? await exportColumns(ledger) : {};
        if (!filter || format === 'backup-jsonl') {
          return deps.exporter.run({
            format, now: clock.now(), ...columns,
            source: {
              places: () => ledger.places(), reviews: () => ledger.reviews(), annotations: () => ledger.annotations(), changes: () => ledger.changes(),
            },
          });
        }
        const { rows, reviews, annotations } = await ledger.libraryRows(filter.area, libraryMatches(filter), format === 'reviews-csv' || format === 'reviews-jsonl', changedSince(filter));
        return deps.exporter.run({
          format, now: clock.now(), ...columns,
          source: {
            async *places() { for (const row of rows) yield row.place; },
            async *reviews() { yield* reviews; },
            async *annotations() { yield* annotations.values(); },
          },
        });
      },
      'review-insights': async ({ scope }) => {
        if (scope.tag === 'place') return reviewInsights(ledger.reviewsOf([scope.placeKey]));
        const { rows } = await ledger.libraryRows(scope.filter.area, libraryMatches(scope.filter), false, changedSince(scope.filter));
        return reviewInsights(ledger.reviewsOf(rows.filter(r => selection.includes(r.place)).map(r => r.place.key)));
      },
      'restore-backup': async (c) => {
        const content = readBackup(deps.backup, c.text);
        const annotations = content.annotations ?? [];
        const missingRows = Math.max(0, content.declaredRows - content.places.length - content.reviews.length - annotations.length - (content.changes?.length ?? 0));
        const config = { kind: 'restore', fileName: c.fileName, declaredRows: content.declaredRows, missingRows } as const;
        const runId = await ledger.createRun(config, clock.now(), () => restoreBatches(content));
        void engine.tick();
        const skipped = content.skipped ?? { rows: 0, kinds: [], fields: [] };
        return { runId, declaredRows: content.declaredRows, missingRows, skipped };
      },
      'save-settings': async (c) => {
        const errors = settingsErrors(c.settings);
        if (errors.length > 0) throw invalid(errors.join('\n'));
        return { settings: await ledger.saveSettings(c.settings) };
      },
      cleanup: async (c) => ledger.cleanupPlaces(cutoff(c.olderThanDays), c.onlyWithEmail, c.keepAnnotated !== false),
      'cleanup-preview': async (c) => ledger.cleanupPreview(cutoff(c.olderThanDays), c.onlyWithEmail),
      annotations: async (c) => ({ annotations: await ledger.annotationsOf(c.placeKeys) }),
      'place-changes': async (c) => ({ changes: await ledger.placeChanges(c.placeKey) }),
      annotate: async (c) => ({ updated: await ledger.annotate(c.placeKeys, c.edit, clock.now()) }),
      'auto-backup': (c) => ledger.setAutoBackup(c.every),
      'auto-backup-claim': async () => ({ token: await ledger.claimAutoBackup(crypto.randomUUID(), clock.now()) }),
      'auto-backup-done': (c) => ledger.finishAutoBackup(c.token, c.saved, clock.now()),
      'delete-all': async () => {
        engine.haltAll();
        return { epoch: await ledger.clear(false) };
      },
      'factory-reset': async () => {
        engine.haltAll();
        return { epoch: await ledger.clear(true) };
      },
      sightings: async (c) => ({ accepted: await ledger.sightings(c.epoch, c.runId, c.places, clock.now()) }),
      ...planCommands({ ledger, engine, clock }),
    };
  }

  async handle<T extends Command['type']>(command: CommandOf<T>): Promise<Reply<CommandResult[T]>> {
    try {
      return { ok: true, value: await this.dispatch(command.type, command) };
    } catch (e) {
      return { ok: false, error: toError(e) };
    }
  }

  private dispatch<T extends Command['type']>(type: T, command: CommandOf<T>): Promise<CommandResult[T]> {
    const fn: (c: CommandOf<T>) => Promise<CommandResult[T]> = this.table[type];
    return fn(command);
  }
}

function toError(e: unknown): CommandError {
  // A plain copy: an Error's own message does not survive the trip to the panel.
  if (e instanceof LedgerRefusal || e instanceof Invalid) return { code: e.error.code, message: e.error.message };
  if (isCommandError(e)) return { code: e.code, message: e.message };
  return { code: 'internal', message: e instanceof Error ? e.message : String(e) };
}

const CODES: ReadonlySet<string> = new Set(['invalid', 'stale_epoch', 'not_found', 'conflict', 'busy', 'internal']);
function isCommandError(e: unknown): e is CommandError {
  return typeof e === 'object' && e !== null && 'code' in e && 'message' in e && typeof e.code === 'string' && CODES.has(e.code) && typeof e.message === 'string';
}

function readBackup(reader: BackupReader, text: string): BackupContent {
  try {
    return reader.read(text);
  } catch (e) {
    throw isCommandError(e) ? new Invalid(e) : invalid(e instanceof Error ? e.message : 'not a backup');
  }
}

/** Places in batches; each review travels with its place so it finds the row it belongs to. */
export function restoreBatches(content: BackupContent): JobInput[] {
  const reviewsOf = new Map<string, ReviewDraft[]>();
  for (const r of content.reviews) reviewsOf.set(r.placeKey, [...(reviewsOf.get(r.placeKey) ?? []), r]);
  const annotationOf = new Map<string, Annotation>((content.annotations ?? []).map((a) => [a.placeKey, a]));
  const changesOf = new Map<string, PlaceChange[]>();
  for (const c of content.changes ?? []) changesOf.set(c.placeKey, [...(changesOf.get(c.placeKey) ?? []), c]);
  const batches: JobInput[] = [];
  for (let i = 0; i < content.places.length; i += RESTORE_BATCH) {
    const places = content.places.slice(i, i + RESTORE_BATCH);
    const reviews = places.flatMap((p) => reviewsOf.get(p.key) ?? []);
    const annotations = places.flatMap((p) => {
      const a = annotationOf.get(p.key);
      return a === undefined ? [] : [a];
    });
    const changes = places.flatMap((p) => changesOf.get(p.key) ?? []);
    for (const p of places) {
      reviewsOf.delete(p.key);
      annotationOf.delete(p.key);
      changesOf.delete(p.key);
    }
    batches.push({
      kind: 'restore-batch', places, reviews, ...(annotations.length > 0 ? { annotations } : {}), ...(changes.length > 0 ? { changes } : {}),
    });
  }
  // Rows of places that are not in the backup can only attach to rows already in the ledger.
  const rest = [...reviewsOf.values()].flat();
  const restNotes = [...annotationOf.values()];
  const restChanges = [...changesOf.values()].flat();
  if (rest.length > 0 || restNotes.length > 0 || restChanges.length > 0) {
    batches.push({
      kind: 'restore-batch', places: [], reviews: rest,
      ...(restNotes.length > 0 ? { annotations: restNotes } : {}), ...(restChanges.length > 0 ? { changes: restChanges } : {}),
    });
  }
  return batches;
}

function settingsErrors(s: Settings): string[] {
  const positive = (n: number): boolean => Number.isFinite(n) && n > 0;
  const errors: string[] = [];
  if (!positive(s.email.requestsPerMinute)) errors.push('email.requestsPerMinute must be positive');
  if (!Number.isSafeInteger(s.email.concurrency) || s.email.concurrency < 1) errors.push('email.concurrency must be a positive integer');
  if (!positive(s.email.timeoutMs)) errors.push('email.timeoutMs must be positive');
  if (!Number.isFinite(s.maps.minGapMs) || s.maps.minGapMs < 0) errors.push('maps.minGapMs must be zero or more');
  if (!Number.isSafeInteger(s.maps.concurrency) || s.maps.concurrency < 1) errors.push('maps.concurrency must be a positive integer');
  if (!Number.isSafeInteger(s.reviews.perPlace) || s.reviews.perPlace < 1) errors.push('reviews.perPlace must be a positive integer');
  return errors;
}

/** The domain is the site's identity, without `www.`. The visit keeps `www.`: some sites answer only there. */
function normalizeHost(raw: string): { readonly host: string; readonly visit: string } | null {
  const text = raw.trim().toLowerCase();
  if (text === '') return null;
  let visit: string;
  try {
    visit = new URL(text.includes('://') ? text : `https://${text}`).hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
  const host = hostWithoutWww(visit);
  return HOST.test(host) ? { host, visit } : null;
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}
