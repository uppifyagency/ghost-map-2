// The durable ledger. Every mutation is a named function that runs in ONE IndexedDB
// transaction. Nothing outside this file writes to the database.
import { outsideShape } from '../export/selection';
import type { Cooldown } from './gate';
import { areaCells } from './plan';
import { changesBetween, isNewValue } from './changes';
import { sameSite, siteDomain } from './site-identity';
import {
  AUTO_BACKUP_KEY,
  CLAIM_MS,
  applyEdit,
  autoBackupView,
  initialAutoBackup,
  isBlank,
  isEmptyMark,
  markText,
  mayClaim,
  restoredWins,
  type ArchiveMark,
  type AutoBackupRow,
} from './annotations';
import {
  ANNOTATION_LIMITS,
  DEFAULT_MAPS_LOCALE,
  DEFAULT_SETTINGS,
  BLOCKED_OUTCOMES,
  epoch as toEpoch,
  life as toLife,
  parsePlaceKey,
  type Activity,
  type ActivityDraft,
  type Annotation,
  type AnnotationEdit,
  CHANGE_LIMITS,
  TRACKED_FIELDS,
  type PlaceChange,
  type AutoBackup,
  type AutoBackupEvery,
  type AreaConfig,
  type CsvColumnChoice,
  type QueueOutcome,
  type QueuedSearch,
  type SavedSearch,
  type AreaResults,
  type AreaShape,
  type CommandError,
  type EmailStatus,
  type Epoch,
  type Job,
  type JobId,
  type JobInput,
  type JobKind,
  type Life,
  type Outcome,
  type Place,
  type PlaceFields,
  type PlaceKey,
  type PlacePatch,
  type Review,
  type ReviewDraft,
  type ReviewId,
  type Run,
  type RunConfig,
  type RunId,
  type RunStatus,
  type SearchStamp,
  type MapsLocale,
  type Settings,
  type Step,
  jobId,
  runId as toRunId,
} from '../contract';

// ---- Rows -------------------------------------------------------------------

export type MetaRow = { readonly k: 'meta'; readonly epoch: Epoch; readonly life: number; readonly seq: number };

/** A Job plus fields derived in the same transaction as the row. */
export type JobRow = Job & {
  /** Identity of the current lease. A commit must present it. */
  readonly lease: string | null;
  readonly lastOutcome: Outcome | null;
  /**
   * Units the steps of this job handed in, saved or already known. `yielded` counts only the new ones.
   * A job's limit is measured against this: a reviews pass over stored reviews still stops at its limit.
   */
  readonly carried: number;
};

/** Older rows can lack either the Maps locale or the panel language. */
type StoredSettings = Omit<Settings, 'maps' | 'uiLanguage'> & Partial<Pick<Settings, 'uiLanguage'>> & {
  readonly maps: Omit<Settings['maps'], 'language' | 'country'> & Partial<MapsLocale>;
};
type SettingsRow = { readonly k: 'settings'; readonly value: StoredSettings };

/** Places whose reviews one read transaction holds: at most 500 reviews each. */
const REVIEW_READ_PLACES = 20;
const STORES = ['meta', 'runs', 'jobs', 'places', 'reviews', 'activity', 'settings', 'observations', 'annotations', 'changes'] as const;
type StoreName = (typeof STORES)[number];

/**
 * 1: first release. 2: area configs and search stamps carry a `shape` instead of a flat `center` and `radiusKm`.
 * 3: every place a cell of an area run hands in is observed for that run, known places included.
 * 4: hand-written data in `annotations`, one row per place key; `changes`, empty, for the history of a place.
 */
const DB_VERSION = 4;

/** One place seen by one area run, once. A place found again by the same run keeps its first time. */
type ObservationRow = { readonly runId: RunId; readonly placeKey: PlaceKey; readonly observedAt: number };

type RunRow = Run & { readonly tracksObservations?: true };

// ---- Place merge ------------------------------------------------------------

const PLACE_FIELDS = [
  'title', 'category', 'phone', 'website', 'websiteDomain', 'address', 'addressFormatted', 'postcode', 'city',
  'province', 'countryCode', 'timezone', 'adminRegions', 'latitude', 'longitude', 'rating', 'reviewCount',
  'reviewDistribution', 'reviewThemes', 'reviewSnippet', 'openingHours', 'hoursWeekly', 'openStatusShort',
  'openStatusFull', 'description', 'claimStatus', 'lastUpdatedByOwner', 'googleMapsUrl', 'placeId', 'featureId',
  'knowledgeGraphId', 'categoryNames', 'categoryCodes', 'searchResultType', 'priceRange', 'priceHistogram',
  'reservationUrl', 'reservationDomain', 'primaryPhotoUrl', 'ownerName', 'ownerId', 'ownerPhotoUrl',
  'serviceOptions', 'emails', 'pec', 'social', 'partitaIva', 'codiceFiscale',
] as const satisfies readonly (keyof PlaceFields)[];
type Unlisted = Exclude<keyof PlaceFields, (typeof PLACE_FIELDS)[number]>;
const everyFieldListed: [Unlisted] extends [never] ? true : never = true;
void everyFieldListed;

type FillField = Exclude<(typeof PLACE_FIELDS)[number], 'emails' | 'pec'>;

function emptyFields(): PlaceFields {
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

function fill<K extends FillField>(target: PlaceFields, patch: Partial<Readonly<PlaceFields>>, k: K, refresh: boolean): boolean {
  const v = patch[k];
  if (v === undefined || v === null || (!refresh && target[k] !== null)) return false;
  if (refresh && ((typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length) || v === target[k])) return false;
  target[k] = v;
  return true;
}

function union(known: readonly string[] | null, incoming: readonly string[] | null | undefined): { list: readonly string[] | null; added: number } {
  if (incoming === undefined || incoming === null || incoming.length === 0) return { list: known, added: 0 };
  const seen = new Set((known ?? []).map((e) => e.trim().toLowerCase()));
  const list = [...(known ?? [])];
  for (const raw of incoming) {
    const e = raw.trim().toLowerCase();
    if (e === '' || seen.has(e)) continue;
    seen.add(e);
    list.push(e);
  }
  return { list, added: list.length - (known?.length ?? 0) };
}

/**
 * The email result a patch brings, or null when it brings none that should count. A check made now
 * (no time) always counts. A dated result from a backup counts only when it is newer than the one
 * already known. A backup's "not checked yet" without a time is no result at all.
 */
function emailResultOf(patch: PlacePatch, existing: Place | null, now: number): { status: EmailStatus; at: number | null } | null {
  const status = patch.emailStatus;
  if (status === undefined) return null;
  const at = patch.emailCheckedAt;
  if (at === undefined) {
    if (status !== 'none') return { status, at: now };
    return existing === null ? { status, at: null } : null;
  }
  const known = existing?.emailCheckedAt ?? null;
  return known !== null && at <= known ? null : { status, at };
}

export type MergeResult = {
  readonly place: Place;
  readonly changed: boolean;
  readonly created: boolean;
  readonly newEmails: number;
  /** Tracked fields of a saved place that now hold a different value. Empty for a new place. */
  readonly changes: readonly PlaceChange[];
};

function withoutSite(patch: PlacePatch): PlacePatch {
  const {
    website, websiteDomain, emails, pec, social, partitaIva, codiceFiscale,
    emailContacts, emailStatus, emailCheckedAt, ...independent
  } = patch;
  return independent;
}

/**
 * Default fill-only merge. A patch fills null fields and never overwrites a known value.
 * Exceptions: `emailStatus` replaces, `emails` and `pec` are unioned, `stamp` is set if absent and
 * replaced only by one whose area contains the place when the current one does not.
 */
export function mergePlace(existing: Place | null, patch: PlacePatch, epoch: Epoch, now: number, refresh = false, fresh = false): MergeResult {
  const fields: PlaceFields = existing === null ? emptyFields() : pickFields(existing);
  const current = siteDomain(fields.website) ?? siteDomain(fields.websiteDomain);
  const website = siteDomain(patch.website);
  const incoming = website ?? siteDomain(patch.websiteDomain);
  const domain = refresh ? website : null;
  // Only a refresh with a usable URL can move the place to a different host.
  if (domain === null && current !== null && incoming !== null && current !== incoming) {
    patch = withoutSite(patch);
  }
  const switched = domain !== null && (current !== null || fields.website !== null) && current !== domain;
  if (switched) {
    fields.emails = null;
    fields.pec = null;
    fields.social = null;
    fields.partitaIva = null;
    fields.codiceFiscale = null;
  }
  let changed = existing === null;
  for (const k of PLACE_FIELDS) {
    if (k === 'emails' || k === 'pec') continue;
    if (refresh && (k === 'websiteDomain' || (k === 'website' && domain === null))) continue;
    if (fill(fields, patch, k, refresh)) changed = true;
  }
  if (fresh && !refresh && freshen(fields, patch)) changed = true;
  if (domain !== null && fields.websiteDomain !== domain) {
    fields.websiteDomain = domain;
    changed = true;
  }
  const emails = union(fields.emails, patch.emails);
  const pec = union(fields.pec, patch.pec);
  fields.emails = emails.list;
  fields.pec = pec.list;
  if (emails.added > 0 || pec.added > 0) changed = true;

  let emailContacts = switched ? undefined : existing?.emailContacts;
  if (patch.emailContacts?.length) {
    const contacts = new Map(emailContacts?.map((c) => [c.address, c]));
    const retained = new Set([...(fields.emails ?? []), ...(fields.pec ?? [])]);
    for (const contact of patch.emailContacts) {
      if (!retained.has(contact.address)) continue;
      const previous = contacts.get(contact.address);
      if (previous && (previous.sourceUrl !== null || contact.sourceUrl === null)) continue;
      contacts.set(contact.address, contact);
      changed = true;
    }
    if (contacts.size) emailContacts = [...contacts.values()];
  }

  const kept = existing?.stamp ?? null;
  const offered = patch.stamp ?? null;
  const contains = (s: SearchStamp): boolean => outsideShape(s.shape, fields.latitude, fields.longitude) === false;
  const stamp = kept === null || (offered !== null && !contains(kept) && contains(offered)) ? offered : kept;
  if (existing !== null && stamp !== kept) changed = true;
  const result = emailResultOf(patch, switched ? null : existing, now);
  const emailStatus = result?.status ?? (switched ? 'none' : existing?.emailStatus) ?? 'none';
  const emailCheckedAt = result !== null ? result.at : switched ? null : (existing?.emailCheckedAt ?? null);
  if (result !== null) changed = true;
  // A restored place whose backup stopped above a gap keeps the gap, so the next download fills it.
  const reviewsGap = existing?.reviewsGap === true || patch.reviewsGap === true;
  if (existing !== null && reviewsGap && existing.reviewsGap !== true) changed = true;

  const place: Place = {
    ...fields,
    key: patch.key,
    epoch,
    source: existing?.source ?? patch.source,
    firstSeenAt: existing?.firstSeenAt ?? patch.firstSeenAt ?? now,
    updatedAt: changed ? now : (existing?.updatedAt ?? now),
    stamp,
    ...(emailContacts ? { emailContacts } : {}),
    emailStatus,
    emailCheckedAt,
    reviewsFetched: existing?.reviewsFetched ?? 0,
    newestReviewId: existing?.newestReviewId ?? null,
    ...(reviewsGap ? { reviewsGap: true } : {}),
  };
  const changes = existing === null ? [] : changesBetween(place.key, existing, place, now);
  return { place, changed, created: existing === null, newEmails: emails.added, changes };
}

/**
 * A new Maps answer replaces title, rating, review count and phone when its value is a real change,
 * and the open state when the business opened or closed for good or for now, not when the hour moved.
 */
function freshen(fields: PlaceFields, patch: PlacePatch): boolean {
  let changed = false;
  if (isNewValue('title', fields.title, patch.title) && patch.title) {
    fields.title = patch.title;
    changed = true;
  }
  if (isNewValue('phone', fields.phone, patch.phone) && patch.phone) {
    fields.phone = patch.phone;
    changed = true;
  }
  if (isNewValue('rating', fields.rating, patch.rating) && typeof patch.rating === 'number') {
    fields.rating = patch.rating;
    changed = true;
  }
  if (isNewValue('reviewCount', fields.reviewCount, patch.reviewCount) && typeof patch.reviewCount === 'number') {
    fields.reviewCount = patch.reviewCount;
    changed = true;
  }
  if (isNewValue('openStatus', fields.openStatusShort, patch.openStatusShort) && patch.openStatusShort) {
    fields.openStatusShort = patch.openStatusShort;
    fields.openStatusFull = patch.openStatusFull ?? null;
    changed = true;
  }
  return changed;
}

function pickFields(p: Place): PlaceFields {
  const f = emptyFields();
  for (const k of PLACE_FIELDS) copyField(f, p, k);
  return f;
}
function copyField<K extends keyof PlaceFields>(target: PlaceFields, src: Readonly<PlaceFields>, k: K): void {
  target[k] = src[k];
}

// ---- IndexedDB plumbing -----------------------------------------------------

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('request failed'));
  });
}

type Tx = {
  readonly raw: IDBTransaction;
  store(name: StoreName): IDBObjectStore;
  /** The IDBKeyRange of the same implementation as the database. */
  readonly range: typeof IDBKeyRange;
};

/** Thrown inside a transaction to abort it and reply with a typed error. */
export class LedgerRefusal extends Error {
  constructor(readonly error: CommandError) {
    super(error.message);
  }
}

export type Changed = { readonly seq: number; readonly epoch: Epoch };
export type Listener = (change: Changed) => void;

export type RunAction = 'pause' | 'resume' | 'stop';

export type Decision =
  | { readonly tag: 'done' }
  | { readonly tag: 'continue'; readonly cursor: string }
  | { readonly tag: 'retry'; readonly notBefore: number; readonly attempt: number }
  | { readonly tag: 'fail'; readonly retryable: boolean; readonly attempt: number }
  | { readonly tag: 'pause-run' };

export type CommitPolicy = {
  decide(job: JobRow, step: Step, now: number): Decision;
  /** True when the run of `job` should pause because nothing but blocks came back so far. */
  stalled(job: JobRow, lastOutcomes: readonly Outcome[]): boolean;
};

export type CommitRequest = {
  readonly life: Life;
  readonly lease: string;
  readonly epoch: Epoch;
  readonly jobId: JobId;
  readonly step: Step;
  readonly now: number;
  readonly host: string;
  readonly policy: CommitPolicy;
};

export type CommitResult =
  | { readonly tag: 'committed'; readonly seq: number; readonly runStatus: RunStatus }
  | { readonly tag: 'refused'; readonly reason: 'epoch' | 'lease' | 'run' };

export type LeaseRequest = {
  readonly life: Life;
  readonly now: number;
  /** Given the settings read in the same transaction, a function that takes a slot for a kind if one is free. */
  slots(settings: Settings): (kind: JobKind) => boolean;
  token(): string;
  until(kind: JobKind, settings: Settings): number;
};

export type LeaseResult = {
  readonly epoch: Epoch;
  readonly settings: Settings;
  readonly jobs: readonly JobRow[];
  /** Earliest future `notBefore` among pending jobs of running runs, for the next wake. */
  readonly nextAt: number | null;
};

export type PlanInput = { readonly places: readonly Place[]; readonly jobs: readonly JobRow[]; readonly settings: Settings };
export type Planner = (input: PlanInput) => readonly JobInput[];

export type SnapshotRows = {
  readonly meta: MetaRow;
  readonly runs: readonly Run[];
  readonly jobs: readonly JobRow[];
  readonly places: readonly Place[];
  /** Reviews per place key. A review is saved only for a place row and removed with it. */
  readonly reviewsByPlace: ReadonlyMap<PlaceKey, number>;
  readonly reviewCount: number;
  readonly activity: readonly Activity[];
  readonly settings: Settings;
  /** The open circuit of Google, kept across worker lives, or null. */
  readonly mapsCooldown: Cooldown | null;
  /** Places with a status, a note or a tag. */
  readonly annotated: number;
  /** Hand-written rows, cleared ones included: the rows a backup carries. */
  readonly annotationRows: number;
  readonly autoBackup: AutoBackup;
  /** History rows, counted without reading them: the backup carries them all. */
  readonly changeRows: number;
};

const CREATING_KINDS: ReadonlySet<JobKind> = new Set<JobKind>(['cell', 'restore-batch']);
const ACTIVE_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['running', 'paused']);
const BLOCKED: ReadonlySet<Outcome> = new Set<Outcome>(BLOCKED_OUTCOMES);
const MAPS_HOST = 'www.google.com';

export const jobHost = (input: JobInput): string => {
  if (input.kind !== 'site-email') return MAPS_HOST;
  try {
    return new URL(input.website).hostname;
  } catch {
    return input.website;
  }
};

export const jobSubject = (input: JobInput): string => {
  switch (input.kind) {
    case 'cell':
      return `${input.keyword} @ cell ${input.cell}`;
    case 'place':
    case 'reviews':
      return input.placeKey;
    case 'site-email':
      return jobHost(input);
    case 'restore-batch':
      return `${input.places.length} places, ${input.reviews.length} reviews`;
  }
};

function createStores(db: IDBDatabase): void {
  db.createObjectStore('meta', { keyPath: 'k' });
  db.createObjectStore('runs', { keyPath: 'id' }).createIndex('status', 'status');
  const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
  jobs.createIndex('byRun', 'runId');
  jobs.createIndex('byTag', 'state.tag');
  jobs.createIndex('byRunTag', ['runId', 'state.tag']);
  db.createObjectStore('places', { keyPath: 'key' });
  db.createObjectStore('reviews', { keyPath: ['placeKey', 'reviewId'] }).createIndex('byPlace', 'placeKey');
  db.createObjectStore('activity', { autoIncrement: true });
  db.createObjectStore('settings', { keyPath: 'k' });
}

/**
 * `annotations` is keyed by place key: one row per business, read without the place row.
 * `changes` is keyed by [place key, time, field], so one place's changes are one key range, oldest first.
 * Both start empty: version 3 rows are not touched.
 */
function createHandWritten(db: IDBDatabase): void {
  db.createObjectStore('annotations', { keyPath: 'placeKey' });
  db.createObjectStore('changes', { keyPath: ['placeKey', 'at', 'field'] });
}

function createObservations(db: IDBDatabase): void {
  const s = db.createObjectStore('observations', { keyPath: ['runId', 'placeKey'] });
  s.createIndex('byRun', 'runId');
  s.createIndex('byPlace', 'placeKey');
}

// ---- Migration 1 -> 2 ---------------------------------------------------------

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `{center, radiusKm, ...}` written before shapes, which was always a circle, as `{shape, ...}`. Null when there is nothing to change. */
function withCircleShape(v: unknown): Record<string, unknown> | null {
  if (!isObject(v) || Object.hasOwn(v, 'shape') || !Object.hasOwn(v, 'center')) return null;
  const { center, radiusKm, ...rest } = v;
  return { ...rest, shape: { kind: 'circle', center, radiusKm } };
}

const placeWithShape = (place: unknown): Record<string, unknown> | null => {
  if (!isObject(place)) return null;
  const stamp = withCircleShape(place['stamp']);
  return stamp === null ? null : { ...place, stamp };
};

/** The row as version 2 stores it, or null when it is already in that form. Pure, so running it twice changes nothing. */
function shapedRow(store: 'runs' | 'places' | 'jobs', row: unknown): Record<string, unknown> | null {
  if (!isObject(row)) return null;
  switch (store) {
    case 'runs': {
      const config = row['config'];
      if (!isObject(config) || config['kind'] !== 'area') return null;
      const shaped = withCircleShape(config);
      return shaped === null ? null : { ...row, config: shaped };
    }
    case 'places':
      return placeWithShape(row);
    case 'jobs': {
      const input = row['input'];
      if (!isObject(input) || input['kind'] !== 'restore-batch' || !Array.isArray(input['places'])) return null;
      const places: unknown[] = input['places'];
      const shaped = places.map((p) => placeWithShape(p));
      if (shaped.every((p) => p === null)) return null;
      return { ...row, input: { ...input, places: places.map((p, i) => shaped[i] ?? p) } };
    }
  }
}

/** Runs inside the upgrade transaction, so an interrupted upgrade leaves version 1 untouched. */
function migrateToShapes(tx: IDBTransaction): void {
  for (const store of ['runs', 'places', 'jobs'] as const) {
    const cursor = tx.objectStore(store).openCursor();
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (c === null) return;
      const next = shapedRow(store, c.value);
      if (next !== null) c.update(next);
      c.continue();
    };
  }
}

export class Ledger {
  private readonly listeners = new Set<Listener>();

  private constructor(
    private readonly db: IDBDatabase,
    private readonly keyRange: typeof IDBKeyRange,
  ) {}

  /** `keyRange` is the IDBKeyRange of the same implementation as `factory`. */
  static async open(name: string, factory: IDBFactory, keyRange: typeof IDBKeyRange): Promise<Ledger> {
    const request = factory.open(name, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (event.oldVersion < 1) createStores(db);
      if (event.oldVersion < 3) createObservations(db);
      if (event.oldVersion < 4) createHandWritten(db);
      const tx = request.transaction;
      if (event.oldVersion < 2 && event.oldVersion >= 1 && tx !== null) migrateToShapes(tx);
    };
    const db = await req(request);
    const ledger = new Ledger(db, keyRange);
    await ledger.run(['meta'], 'readwrite', async (tx) => {
      const meta = await readMeta(tx);
      if (meta === undefined) await req(tx.store('meta').put(initialMeta()));
    });
    return ledger;
  }

  close(): void {
    this.db.close();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- transactions ---------------------------------------------------------

  private async run<T>(stores: readonly StoreName[], mode: IDBTransactionMode, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const raw = this.db.transaction([...stores], mode);
    const finished = new Promise<void>((resolve, reject) => {
      raw.oncomplete = () => resolve();
      raw.onabort = () => reject(raw.error ?? new Error('transaction aborted'));
    });
    const tx: Tx = { raw, store: (name) => raw.objectStore(name), range: this.keyRange };
    let value: T;
    try {
      value = await fn(tx);
    } catch (e) {
      try {
        raw.abort();
      } catch {
        // already finished
      }
      await finished.catch(() => undefined);
      throw e;
    }
    await finished;
    return value;
  }

  /** A transaction that bumps `seq` when `fn` reports a change, and tells listeners after it commits. */
  private async mutate<T>(
    stores: readonly StoreName[],
    fn: (tx: Tx, meta: MetaRow) => Promise<{ value: T; changed: boolean; epoch?: Epoch; life?: number }>,
  ): Promise<T> {
    const all: StoreName[] = stores.includes('meta') ? [...stores] : ['meta', ...stores];
    let notice: Changed | null = null;
    const value = await this.run(all, 'readwrite', async (tx) => {
      const meta = await mustMeta(tx);
      const out = await fn(tx, meta);
      if (out.changed) {
        const next: MetaRow = { ...meta, epoch: out.epoch ?? meta.epoch, life: out.life ?? meta.life, seq: meta.seq + 1 };
        await req(tx.store('meta').put(next));
        notice = { seq: next.seq, epoch: next.epoch };
      }
      return out.value;
    });
    const sent: Changed | null = notice;
    if (sent !== null) for (const l of this.listeners) l(sent);
    return value;
  }

  // ---- reads ----------------------------------------------------------------

  meta(): Promise<MetaRow> {
    return this.run(['meta'], 'readonly', mustMeta);
  }

  place(key: PlaceKey): Promise<Place | null> {
    return this.run(['places'], 'readonly', async (tx) => (await req<Place | undefined>(tx.store('places').get(key))) ?? null);
  }

  /** The epoch and the running manual run, read together, for the content script. */
  watchState(): Promise<{ epoch: Epoch; runId: RunId | null }> {
    return this.run(['meta', 'runs'], 'readonly', async (tx) => {
      const meta = await mustMeta(tx);
      const running = await req<Run[]>(tx.store('runs').index('status').getAll('running'));
      return { epoch: meta.epoch, runId: running.find((r) => r.config.kind === 'manual')?.id ?? null };
    });
  }

  /** Runs that are running and runs that are paused, for the worker's alarm and the Maps tab. */
  liveRuns(): Promise<{ running: number; paused: number }> {
    return this.run(['runs'], 'readonly', async (tx) => {
      const status = tx.store('runs').index('status');
      const [running, paused] = await Promise.all([req(status.count('running')), req(status.count('paused'))]);
      return { running, paused };
    });
  }

  settings(): Promise<Settings> {
    return this.run(['settings'], 'readonly', readSettings);
  }

  async *places(): AsyncIterable<Place> {
    yield* this.chunks<Place>('places');
  }

  async *reviews(): AsyncIterable<Review> {
    yield* this.chunks<Review>('reviews');
  }

  /** Reviews of these places, a few places per transaction, so no read holds them all at once. */
  async *reviewsOf(keys: readonly PlaceKey[]): AsyncIterable<Review> {
    for (let i = 0; i < keys.length; i += REVIEW_READ_PLACES) {
      const slice = keys.slice(i, i + REVIEW_READ_PLACES);
      const groups = await this.run(['reviews'], 'readonly', (tx) => {
        const index = tx.store('reviews').index('byPlace');
        return Promise.all(slice.map((key) => req<Review[]>(index.getAll(key))));
      });
      for (const group of groups) yield* group;
    }
  }

  async *annotations(): AsyncIterable<Annotation> {
    yield* this.chunks<Annotation>('annotations');
  }

  async *changes(): AsyncIterable<PlaceChange> {
    yield* this.chunks<PlaceChange>('changes');
  }

  /** The history of one place, newest first. */
  placeChanges(key: PlaceKey): Promise<PlaceChange[]> {
    return this.run(['changes'], 'readonly', async (tx) => {
      const rows = await req<PlaceChange[]>(tx.store('changes').getAll(placeRange(tx, key)));
      return rows.sort((a, b) => b.at - a.at || TRACKED_FIELDS.indexOf(a.field) - TRACKED_FIELDS.indexOf(b.field));
    });
  }

  private async *chunks<T>(store: 'places' | 'reviews' | 'annotations' | 'changes'): AsyncIterable<T> {
    let after: IDBValidKey | null = null;
    for (;;) {
      const from: IDBValidKey | null = after;
      const page: { values: T[]; keys: IDBValidKey[] } = await this.run([store], 'readonly', async (tx) => {
        const range: IDBKeyRange | null = from === null ? null : this.keyRange.lowerBound(from, true);
        const s = tx.store(store);
        const [values, keys] = await Promise.all([req<T[]>(s.getAll(range, 500)), req<IDBValidKey[]>(s.getAllKeys(range, 500))]);
        return { values, keys };
      });
      yield* page.values;
      const last = page.keys[page.keys.length - 1];
      if (page.keys.length < 500 || last === undefined) return;
      after = last;
    }
  }

  /** Everything the snapshot needs, read in one transaction so the numbers agree. */
  snapshotRows(activityLimit: number): Promise<SnapshotRows> {
    return this.run(STORES, 'readonly', async (tx) => {
      const meta = await mustMeta(tx);
      const [runs, jobs, places, settings] = await Promise.all([
        req<Run[]>(tx.store('runs').getAll()),
        req<JobRow[]>(tx.store('jobs').getAll()),
        req<Place[]>(tx.store('places').getAll()),
        readSettings(tx),
      ]);
      // Each place keeps the count of its reviews, written in the transaction that saves or removes them.
      const reviewsByPlace = new Map<PlaceKey, number>();
      for (const p of places) if (p.reviewsFetched > 0) reviewsByPlace.set(p.key, p.reviewsFetched);
      const activity: Activity[] = [];
      await eachCursor(tx.store('activity').openCursor(null, 'prev'), (c) => {
        activity.push(c.value);
        return activity.length < activityLimit;
      });
      const reviewCount = [...reviewsByPlace.values()].reduce((a, b) => a + b, 0);
      const mapsCooldown = await readCooldown(tx, MAPS_HOST);
      const notes = await req<Annotation[]>(tx.store('annotations').getAll());
      const annotated = notes.filter((a) => !isBlank(a)).length;
      const autoBackup = autoBackupView(await readAutoBackup(tx));
      const changeRows = await req(tx.store('changes').count());
      return { meta, runs, jobs, places, reviewsByPlace, reviewCount, activity, settings, mapsCooldown, annotated, annotationRows: notes.length, autoBackup, changeRows };
    });
  }

  /**
   * History, matching places and optional review bodies all come from one revision.
   * `changedSince`: only places with a history row at or after this time.
   */
  libraryRows(area: RunId | null, matches: (p: Place, a: Annotation | undefined) => boolean, withReviews: boolean, changedSince: number | null = null) {
    return this.run(['runs', 'places', 'observations', 'reviews', 'annotations', 'changes'], 'readonly', async (tx) => {
      const runs = await req<RunRow[]>(tx.store('runs').getAll());
      const history = runs.filter(r => r.config.kind === 'area')
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(run => ({ run, tracked: !!run.tracksObservations }));
      let candidates: readonly { place: Place; observedAt: number | null }[];
      if (area === null) {
        candidates = (await req<Place[]>(tx.store('places').getAll())).map(place => ({ place, observedAt: null }));
      } else {
        const run = runs.find(r => r.id === area);
        if (!run) throw new LedgerRefusal({ code: 'not_found', message: 'Search no longer available' });
        if (run.config.kind !== 'area' || !run.tracksObservations) {
          throw new LedgerRefusal({ code: 'invalid', message: 'No observations tracked for this run' });
        }
        candidates = await observedPlaces(tx, area, run.config.shape);
      }
      const annotations = new Map<PlaceKey, Annotation>();
      for (const a of await req<Annotation[]>(tx.store('annotations').getAll())) if (!isBlank(a)) annotations.set(a.placeKey, a);
      const recent = changedSince === null ? null : await changedAfter(tx, changedSince);
      const rows = candidates.filter(row => (recent === null || recent.has(row.place.key)) && matches(row.place, annotations.get(row.place.key)));
      const reviews: Review[] = [];
      if (withReviews) {
        const index = tx.store('reviews').index('byPlace');
        const groups = await Promise.all(rows.map(({ place }) => req<Review[]>(index.getAll(place.key))));
        for (const group of groups) for (const review of group) reviews.push(review);
      }
      return { history, rows, reviews, annotations };
    });
  }

  /** The requested shape applies only to this read. Manual exports keep the original stamp. */
  areaResults(id: RunId): Promise<AreaResults> {
    return this.run(['runs', 'jobs', 'places', 'observations'], 'readonly', async (tx) => {
      const run = await req<RunRow | undefined>(tx.store('runs').get(id));
      if (run === undefined) throw new LedgerRefusal({ code: 'not_found', message: `no run ${id}` });
      if (run.config.kind !== 'area') throw new LedgerRefusal({ code: 'invalid', message: `run ${id} is not an area run` });
      if (ACTIVE_STATUSES.has(run.status)) throw new LedgerRefusal({ code: 'conflict', message: `run ${id} is still ${run.status}` });
      if (!run.tracksObservations) {
        throw new LedgerRefusal({ code: 'invalid', message: `run ${id} ran before results were tracked per search` });
      }
      const [found, failed] = await Promise.all([
        observedPlaces(tx, id, run.config.shape),
        req(tx.store('jobs').index('byRunTag').count([id, 'failed'])),
      ]);
      const status = run.status === 'stopped' ? 'stopped' : failed > 0 ? 'incomplete' : 'done';
      return { status, places: found };
    });
  }

  // ---- engine lifecycle -----------------------------------------------------

  /** A new incarnation: life goes up, and every lease of an older life returns to pending. */
  startLife(now: number): Promise<{ life: Life; epoch: Epoch }> {
    return this.mutate(['jobs'], async (tx, meta) => {
      const next = toLife(meta.life + 1);
      const leased = await req<JobRow[]>(tx.store('jobs').index('byTag').getAll('leased'));
      for (const job of leased) {
        if (job.state.tag === 'leased' && job.state.life < next) await req(tx.store('jobs').put(toPending(job, now)));
      }
      return { value: { life: next, epoch: meta.epoch }, changed: true, life: next };
    });
  }

  /** The open circuit of a host that an earlier worker life kept. */
  cooldown(host: string): Promise<Cooldown | null> {
    return this.run(['meta'], 'readonly', (tx) => readCooldown(tx, host));
  }

  /** Keeps or forgets the open circuit of a host. The panel is told, so it can say what the run waits for. */
  saveCooldown(host: string, cooldown: Cooldown | null): Promise<void> {
    return this.mutate(['meta'], async (tx) => {
      const store = tx.store('meta');
      if (cooldown === null) await req(store.delete(cooldownKey(host)));
      else await req(store.put({ k: cooldownKey(host), ...cooldown }));
      return { value: undefined, changed: true };
    });
  }

  /** Leases pending jobs of running runs, up to the free slots of their kind. */
  lease(r: LeaseRequest): Promise<LeaseResult> {
    return this.mutate(['runs', 'jobs', 'settings'], async (tx, meta) => {
      const settings = await readSettings(tx);
      if (meta.life !== r.life) return { value: { epoch: meta.epoch, settings, jobs: [], nextAt: null }, changed: false };
      const running = new Set((await req<Run[]>(tx.store('runs').index('status').getAll('running'))).map((run) => run.id));
      const free = r.slots(settings);
      const pending = await req<JobRow[]>(tx.store('jobs').index('byTag').getAll('pending'));
      const jobs: JobRow[] = [];
      let nextAt: number | null = null;
      for (const job of pending) {
        if (job.state.tag !== 'pending' || !running.has(job.runId) || job.epoch !== meta.epoch) continue;
        if (job.state.notBefore > r.now) {
          nextAt = nextAt === null ? job.state.notBefore : Math.min(nextAt, job.state.notBefore);
          continue;
        }
        if (!free(job.input.kind)) continue;
        const leased: JobRow = {
          ...job,
          lease: r.token(),
          state: { tag: 'leased', life: r.life, until: r.until(job.input.kind, settings) },
          updatedAt: r.now,
        };
        await req(tx.store('jobs').put(leased));
        jobs.push(leased);
      }
      return { value: { epoch: meta.epoch, settings, jobs, nextAt }, changed: jobs.length > 0 };
    });
  }

  /**
   * Saves a Step and the job's new state in ONE transaction, after re-reading the
   * epoch, the lease and the run status. If any check fails nothing is written.
   */
  commit(c: CommitRequest): Promise<CommitResult> {
    return this.mutate(['runs', 'jobs', 'places', 'reviews', 'activity', 'observations', 'annotations', 'changes'], async (tx, meta) => {
      if (meta.epoch !== c.epoch) return refused('epoch');
      const job = await req<JobRow | undefined>(tx.store('jobs').get(c.jobId));
      if (job === undefined || job.state.tag !== 'leased' || job.state.life !== c.life || job.lease !== c.lease) return refused('lease');
      const run = await req<Run | undefined>(tx.store('runs').get(job.runId));
      if (run === undefined || run.status !== 'running') return refused('run');

      const seq = meta.seq + 1;
      const log = activityWriter(tx, seq, meta.epoch, c.now);
      const mayCreate = CREATING_KINDS.has(job.input.kind);
      const stamp = areaStamp(run, job.input.kind);
      const refresh = job.input.kind === 'place' && run.config.kind === 'enrich' && run.config.scope === 'refresh';
      const fresh = job.input.kind === 'cell' || job.input.kind === 'place';
      const staleSite = job.input.kind === 'site-email' && !sameSite(
        (await req<Place | undefined>(tx.store('places').get(job.input.placeKey)))?.website ?? null, job.input.website,
      );
      const step: Step = staleSite
        ? { outcome: 'empty', next: { tag: 'done' }, places: [], reviews: [], spawn: [], events: [] }
        : c.step;
      let yielded = 0;
      let firstNewTitle: string | null = null;
      // A place listed twice in one answer is one observation: the first listing is the fresh one.
      const listed = new Set<PlaceKey>();
      for (const found of step.places) {
        const patch = stamp === null ? found : { ...found, stamp };
        const r = await upsertPlace(tx, patch, meta.epoch, c.now, mayCreate, refresh, fresh && !listed.has(found.key));
        listed.add(found.key);
        if (refresh) {
          yielded += Number(r.changed);
          continue;
        }
        if (r.created) {
          yielded++;
          firstNewTitle ??= r.place.title;
        }
        if (stamp === null) yielded += r.newEmails;
      }
      if (stamp !== null) await observe(tx, run.id, step.places, c.now);
      yielded += await saveReviews(tx, step.reviews, meta.epoch, c.now);
      await restoreAnnotations(tx, step.annotations ?? []);
      await restoreChanges(tx, step.changes ?? []);

      for (const [i, input] of step.spawn.entries()) {
        await req(tx.store('jobs').add(newJob(jobId(`${job.id}.${seq}.${i}`), job.runId, meta.epoch, input, c.now)));
      }
      for (const e of step.events) {
        if (stamp !== null && e.type === 'place-found') {
          if (firstNewTitle !== null) await log({ ...e, title: firstNewTitle, count: yielded });
        } else if (e.type === 'reviews-saved' && job.input.kind === 'reviews') {
          if (yielded > 0) await log({ ...e, count: yielded });
        } else await log(e);
      }

      const decision = c.policy.decide(job, step, c.now);
      const carried = step.places.length + step.reviews.length;
      const updated = applyDecision(job, decision, step.outcome, { yielded, carried }, c.now);
      if (job.input.kind === 'reviews' && job.input.history && decision.tag === 'continue') {
        const historyProgress = {
          ids: [...(job.historyProgress?.ids ?? []), ...step.reviews.map((r) => r.reviewId)],
          cursors: [...(job.historyProgress?.cursors ?? []), decision.cursor],
        };
        await req(tx.store('jobs').put({ ...updated, historyProgress }));
      } else if (job.historyProgress && (decision.tag === 'done' || decision.tag === 'fail')) {
        const { historyProgress, ...finished } = updated;
        await req(tx.store('jobs').put(finished));
      } else await req(tx.store('jobs').put(updated));
      if (job.input.kind === 'reviews' && (decision.tag === 'continue' || decision.tag === 'done')) {
        await markReviewsGap(tx, job.input.placeKey, decision.tag === 'continue');
      }
      if (decision.tag === 'fail') {
        // Exhausted throttling retries and engine timeouts can end without a handler patch.
        if (!staleSite && job.input.kind === 'site-email' && step.places.length === 0) {
          const key = job.input.placeKey;
          await upsertPlace(tx, {
            key, source: key.startsWith('import:') ? 'import' : 'maps',
            emailStatus: BLOCKED.has(step.outcome) || step.outcome === 'forbidden' ? 'blocked' : 'error',
          }, meta.epoch, c.now, false);
        }
        await log({ type: 'job-failed', jobKind: job.input.kind, subject: jobSubject(job.input), outcome: step.outcome });
      }

      let status: RunStatus = 'running';
      const blockedNow = BLOCKED.has(step.outcome);
      const stalled =
        blockedNow &&
        c.policy.stalled(
          job,
          (await req<JobRow[]>(tx.store('jobs').index('byRun').getAll(job.runId))).flatMap((j) => (j.lastOutcome === null ? [] : [j.lastOutcome])),
        );
      if (decision.tag === 'pause-run' || stalled) {
        status = 'paused';
        await log({ type: 'blocked', outcome: step.outcome, host: c.host });
      } else if ((await openJobs(tx, job.runId)) === 0) {
        status = 'done';
        await log({ type: 'run-ended', runKind: run.config.kind, status });
      }
      if (status !== 'running') await req(tx.store('runs').put({ ...run, status, endedAt: status === 'done' ? c.now : null }));
      if (status === 'done' && run.config.kind === 'area') await startNextQueued(tx, meta.epoch, seq, c.now);
      return { value: { tag: 'committed', seq, runStatus: status }, changed: true };
    });
  }

  // ---- commands -------------------------------------------------------------

  /** Creates a run and its planned jobs. At most one running or paused run per kind. */
  createRun(config: RunConfig, now: number, plan: Planner): Promise<RunId> {
    return this.mutate(['runs', 'jobs', 'places', 'settings', 'activity'], async (tx, meta) => {
      const active = (await req<Run[]>(tx.store('runs').getAll())).find((r) => r.config.kind === config.kind && ACTIVE_STATUSES.has(r.status));
      if (active !== undefined) throw new LedgerRefusal({ code: 'conflict', message: `a ${config.kind} run is already ${active.status}` });
      const needsRows = config.kind === 'email' || config.kind === 'reviews' || config.kind === 'enrich';
      const [places, jobs, settings] = needsRows
        ? await Promise.all([req<Place[]>(tx.store('places').getAll()), req<JobRow[]>(tx.store('jobs').getAll()), readSettings(tx)])
        : [[], [], await readSettings(tx)];
      const id = await insertRun(tx, meta.epoch, meta.seq + 1, config, now, plan({ places, jobs, settings }));
      return { value: id, changed: true };
    });
  }

  /** Pause, resume or stop. The status is durable before the caller replies. */
  setRunStatus(id: RunId, action: RunAction, now: number): Promise<RunStatus> {
    return this.mutate(['runs', 'jobs', 'activity'], async (tx, meta) => {
      const run = await req<Run | undefined>(tx.store('runs').get(id));
      if (run === undefined) throw new LedgerRefusal({ code: 'not_found', message: `no run ${id}` });
      const target = nextStatus(run.status, action);
      if (target === null) throw new LedgerRefusal({ code: 'conflict', message: `cannot ${action} a ${run.status} run` });
      if (target === run.status) return { value: target, changed: false };
      await req(tx.store('runs').put({ ...run, status: target, endedAt: target === 'stopped' ? now : null }));
      // Pause keeps its leases: the commit's run-status check refuses their late answers.
      // Resume and stop release them, so an answer from before is refused by the lease check too.
      if (action !== 'pause') await releaseLeases(tx, id, now);
      if (target === 'stopped') {
        await activityWriter(tx, meta.seq + 1, meta.epoch, now)({ type: 'run-ended', runKind: run.config.kind, status: target });
        if (run.config.kind === 'area') await startNextQueued(tx, meta.epoch, meta.seq + 1, now);
      }
      return { value: target, changed: true };
    });
  }

  /**
   * Puts the failed and unvisited cell jobs of an area run back to pending and the run
   * back to running, in one transaction. At most one area run is active, as for createRun.
   */
  retryMissingCells(id: RunId, now: number): Promise<number> {
    return this.mutate(['runs', 'jobs'], async (tx) => {
      const run = await req<Run | undefined>(tx.store('runs').get(id));
      if (run === undefined) throw new LedgerRefusal({ code: 'not_found', message: `no run ${id}` });
      if (run.config.kind !== 'area') throw new LedgerRefusal({ code: 'invalid', message: `run ${id} is not an area run` });
      const other = (await req<Run[]>(tx.store('runs').getAll())).find((r) => r.id !== id && r.config.kind === 'area' && ACTIVE_STATUSES.has(r.status));
      if (other !== undefined) throw new LedgerRefusal({ code: 'conflict', message: `another area run is already ${other.status}` });
      // Like resume: leases kept by a pause go back to pending, so an answer from before is refused.
      if (run.status !== 'running') await releaseLeases(tx, id, now);
      const jobs = await req<JobRow[]>(tx.store('jobs').index('byRun').getAll(id));
      let requeued = 0;
      for (const job of jobs) {
        if (job.input.kind !== 'cell') continue;
        if (job.state.tag === 'failed') {
          await req(tx.store('jobs').put({ ...job, attempt: 0, lease: null, state: { tag: 'pending', notBefore: now }, updatedAt: now }));
          requeued++;
        } else if (job.state.tag === 'pending') {
          requeued++;
        }
      }
      if (requeued === 0) return { value: 0, changed: false };
      if (run.status !== 'running') await req(tx.store('runs').put({ ...run, status: 'running', endedAt: null }));
      return { value: requeued, changed: true };
    });
  }

  /** "Delete all": rows, jobs, runs, reviews and activity go, and the epoch goes up, in one transaction. */
  clear(resetSettings: boolean): Promise<Epoch> {
    return this.mutate(['runs', 'jobs', 'places', 'reviews', 'activity', 'settings', 'observations', 'annotations', 'changes'], async (tx, meta) => {
      const stores: StoreName[] = ['runs', 'jobs', 'places', 'reviews', 'activity', 'observations', 'annotations', 'changes'];
      if (resetSettings) stores.push('settings');
      for (const s of stores) await req(tx.store(s).clear());
      if (resetSettings) await req(tx.store('meta').delete(AUTO_BACKUP_KEY));
      await req(tx.store('meta').delete(QUEUE_KEY));
      const next = toEpoch(meta.epoch + 1);
      return { value: next, changed: true, epoch: next };
    });
  }

  /** Places seen by the content script, accepted only for a running manual run of the current epoch. */
  sightings(e: Epoch, id: RunId, patches: readonly PlacePatch[], now: number): Promise<number> {
    return this.mutate(['runs', 'places', 'activity', 'changes'], async (tx, meta) => {
      if (e !== meta.epoch) throw new LedgerRefusal({ code: 'stale_epoch', message: `epoch ${e} is not ${meta.epoch}` });
      const run = await req<Run | undefined>(tx.store('runs').get(id));
      if (run === undefined || run.config.kind !== 'manual' || run.status !== 'running') {
        throw new LedgerRefusal({ code: 'conflict', message: `run ${id} is not a running manual run` });
      }
      let created = 0;
      let firstTitle: string | null = null;
      const listed = new Set<PlaceKey>();
      for (const p of patches) {
        const r = await upsertPlace(tx, p, meta.epoch, now, true, false, !listed.has(p.key));
        listed.add(p.key);
        if (r.created) {
          created++;
          firstTitle ??= r.place.title ?? r.place.key;
        }
      }
      if (firstTitle !== null) {
        await activityWriter(tx, meta.seq + 1, meta.epoch, now)({ type: 'place-found', title: firstTitle, count: created });
      }
      return { value: created, changed: patches.length > 0 };
    });
  }

  /** Adds imported places. Existing keys are duplicates and stay untouched. */
  importPlaces(patches: readonly PlacePatch[], now: number): Promise<{ added: number; duplicates: number }> {
    return this.mutate(['places'], async (tx, meta) => {
      let added = 0;
      let duplicates = 0;
      let corrected = 0;
      for (const p of patches) {
        const known = await req<Place | undefined>(tx.store('places').get(p.key));
        if (known !== undefined) {
          duplicates++;
          if (visitsWwwNow(known, p)) {
            await req(tx.store('places').put({ ...known, website: p.website, updatedAt: now }));
            corrected++;
          }
          continue;
        }
        await req(tx.store('places').add(mergePlace(null, p, meta.epoch, now).place));
        added++;
      }
      return { value: { added, duplicates }, changed: added + corrected > 0 };
    });
  }

  /**
   * Removes places first seen before `cutoff`, with their reviews and observations, and empties
   * the restore jobs that are finished, so no copy of a removed row stays behind in them.
   */
  async cleanup(cutoff: number, onlyWithEmail: boolean): Promise<number> {
    return (await this.cleanupPlaces(cutoff, onlyWithEmail, true)).removed;
  }

  /**
   * Like `cleanup`. A matching place with hand-written data stays when `keepAnnotated`, and is counted
   * in `kept`, absent when none stayed. A removed place takes its hand-written row and its changes with it.
   */
  cleanupPlaces(cutoff: number, onlyWithEmail: boolean, keepAnnotated: boolean): Promise<{ removed: number; kept?: number }> {
    return this.mutate(['places', 'reviews', 'observations', 'jobs', 'annotations', 'changes'], async (tx) => {
      await emptyFinishedRestores(tx);
      const { remove, annotated } = await cleanupTargets(tx, cutoff, onlyWithEmail, keepAnnotated);
      for (const p of remove) {
        await req(tx.store('places').delete(p.key));
        for (const k of await req(tx.store('reviews').index('byPlace').getAllKeys(p.key))) await req(tx.store('reviews').delete(k));
        for (const k of await req(tx.store('observations').index('byPlace').getAllKeys(p.key))) await req(tx.store('observations').delete(k));
        await req(tx.store('annotations').delete(p.key));
        await req(tx.store('changes').delete(this.keyRange.bound([p.key], [p.key, []])));
      }
      const kept = keepAnnotated ? annotated : 0;
      return { value: kept > 0 ? { removed: remove.length, kept } : { removed: remove.length }, changed: remove.length > 0 };
    });
  }

  /** What `cleanupPlaces` keeping hand-written data would remove, and how many matching places have some. */
  cleanupPreview(cutoff: number, onlyWithEmail: boolean): Promise<{ places: number; annotated: number }> {
    return this.run(['places', 'annotations'], 'readonly', async (tx) => {
      const { remove, annotated } = await cleanupTargets(tx, cutoff, onlyWithEmail, true);
      return { places: remove.length, annotated };
    });
  }

  // ---- hand-written data ---------------------------------------------------

  annotationsOf(keys: readonly PlaceKey[]): Promise<Annotation[]> {
    return this.run(['annotations'], 'readonly', async (tx) => {
      const rows = await Promise.all([...new Set(keys)].map((k) => req<Annotation | undefined>(tx.store('annotations').get(k))));
      return rows.filter((a): a is Annotation => a !== undefined);
    });
  }

  /** Applies one edit to the rows of saved places. Any unknown key refuses the whole edit. */
  annotate(keys: readonly PlaceKey[], edit: AnnotationEdit, now: number): Promise<number> {
    return this.mutate(['places', 'annotations'], async (tx) => {
      const unique = [...new Set(keys)];
      for (const k of unique) {
        if ((await req(tx.store('places').count(k))) === 0) throw new LedgerRefusal({ code: 'not_found', message: `no saved place ${k}` });
      }
      let updated = 0;
      for (const k of unique) {
        const current = (await req<Annotation | undefined>(tx.store('annotations').get(k))) ?? null;
        const next = applyEdit(k, current, edit, now);
        if (next === null) continue;
        if (next.tags.length > ANNOTATION_LIMITS.tags) {
          throw new LedgerRefusal({ code: 'invalid', message: `A business can have up to ${ANNOTATION_LIMITS.tags} tags.` });
        }
        await req(tx.store('annotations').put(next));
        updated++;
      }
      return { value: updated, changed: updated > 0 };
    });
  }

  // ---- automatic backup ------------------------------------------------------

  setAutoBackup(every: AutoBackupEvery): Promise<AutoBackup> {
    return this.mutate(['meta'], async (tx) => {
      const row = await readAutoBackup(tx);
      const next: AutoBackupRow = { ...row, every, claim: every === 'off' ? null : row.claim };
      await req(tx.store('meta').put(next));
      return { value: autoBackupView(next), changed: true };
    });
  }

  /**
   * A token when an automatic backup is due: it is on, its period has passed, the archive holds
   * something that changed since the last save that worked, and no other panel holds a live claim.
   */
  claimAutoBackup(token: string, now: number): Promise<string | null> {
    return this.mutate(['meta', 'places', 'reviews', 'annotations', 'changes'], async (tx) => {
      const row = await readAutoBackup(tx);
      if (!mayClaim(row, now)) return { value: null, changed: false };
      const mark = await archiveMark(tx);
      if (isEmptyMark(mark) || markText(mark) === row.lastMark) return { value: null, changed: false };
      await req(tx.store('meta').put({ ...row, claim: { token, until: now + CLAIM_MS, mark: markText(mark) } }));
      return { value: token, changed: false };
    });
  }

  /** Ends a claim. Only a save that worked moves `lastAt`; any other token is refused. */
  finishAutoBackup(token: string, saved: boolean, now: number): Promise<AutoBackup> {
    return this.mutate(['meta'], async (tx) => {
      const row = await readAutoBackup(tx);
      if (row.claim === null || row.claim.token !== token) {
        throw new LedgerRefusal({ code: 'conflict', message: 'This automatic backup is no longer the one in progress.' });
      }
      const next: AutoBackupRow = saved
        ? { ...row, claim: null, lastAt: now, lastMark: row.claim.mark, failedAt: null }
        : { ...row, claim: null, failedAt: now };
      await req(tx.store('meta').put(next));
      return { value: autoBackupView(next), changed: true };
    });
  }

  saveSettings(settings: Settings): Promise<Settings> {
    return this.mutate(['settings'], async (tx) => {
      const row: SettingsRow = { k: 'settings', value: settings };
      await req(tx.store('settings').put(row));
      return { value: settings, changed: true };
    });
  }

  // ---- saved searches, the queue, the CSV columns ----------------------------

  /** Saved searches by name, the queue in start order, and the column choice. */
  plans(): Promise<{ saved: SavedSearch[]; queue: QueuedSearch[]; choice: CsvColumnChoice | null }> {
    return this.run(['meta', 'settings'], 'readonly', async (tx) => {
      const [saved, queue, choice] = await Promise.all([readSaved(tx), readQueue(tx), readChoice(tx)]);
      return { saved: [...saved].sort((a, b) => a.name.localeCompare(b.name)), queue, choice };
    });
  }

  /**
   * Starts an area search, or queues it while another area search is running or paused, in one
   * transaction: two starts at once cannot both run, and a queued search is never lost.
   */
  queueSearch(config: AreaConfig, now: number): Promise<QueueOutcome> {
    return this.mutate<QueueOutcome>(['runs', 'jobs', 'activity'], async (tx, meta) => {
      const seq = meta.seq + 1;
      const queue = await readQueue(tx);
      if (queue.length > 0 || (await activeArea(tx)) !== undefined) {
        const id = `q${seq}`;
        await writeQueue(tx, [...queue, { id, config, queuedAt: now }]);
        return { value: { tag: 'queued', id, position: queue.length + 1 }, changed: true };
      }
      const runId = await insertRun(tx, meta.epoch, seq, config, now, areaCells(config));
      return { value: { tag: 'started', runId }, changed: true };
    });
  }

  unqueueSearch(id: string): Promise<boolean> {
    return this.mutate([], async (tx) => {
      const queue = await readQueue(tx);
      const rest = queue.filter((q) => q.id !== id);
      if (rest.length === queue.length) return { value: false, changed: false };
      await writeQueue(tx, rest);
      return { value: true, changed: true };
    });
  }

  /** Saves under a name no other saved search has, ignoring case, or replaces the one that has it when asked. */
  saveSearch(name: string, config: AreaConfig, replace: boolean, now: number): Promise<SavedSearch> {
    return this.mutate(['settings'], async (tx, meta) => {
      const saved = await readSaved(tx);
      const twin = saved.find((s) => sameName(s.name, name));
      if (twin !== undefined && !replace) throw nameTaken(twin.name);
      const search: SavedSearch = { id: twin?.id ?? `s${meta.seq + 1}`, name, config, savedAt: now };
      await writeSaved(tx, [...saved.filter((s) => s !== twin), search]);
      return { value: search, changed: true };
    });
  }

  renameSearch(id: string, name: string): Promise<SavedSearch> {
    return this.mutate(['settings'], async (tx) => {
      const saved = await readSaved(tx);
      const found = saved.find((s) => s.id === id);
      if (found === undefined) throw new LedgerRefusal({ code: 'not_found', message: 'That saved search is gone.' });
      const twin = saved.find((s) => s.id !== id && sameName(s.name, name));
      if (twin !== undefined) throw nameTaken(twin.name);
      const renamed: SavedSearch = { ...found, name };
      await writeSaved(tx, saved.map((s) => (s.id === id ? renamed : s)));
      return { value: renamed, changed: true };
    });
  }

  deleteSearch(id: string): Promise<boolean> {
    return this.mutate(['settings'], async (tx) => {
      const saved = await readSaved(tx);
      const rest = saved.filter((s) => s.id !== id);
      if (rest.length === saved.length) return { value: false, changed: false };
      await writeSaved(tx, rest);
      return { value: true, changed: true };
    });
  }

  /** Null forgets the choice: the file goes back to every column. */
  saveCsvColumns(choice: CsvColumnChoice | null): Promise<CsvColumnChoice | null> {
    return this.mutate(['settings'], async (tx) => {
      if (choice === null) await req(tx.store('settings').delete(COLUMNS_KEY));
      else await req(tx.store('settings').put({ k: COLUMNS_KEY, value: choice }));
      return { value: choice, changed: true };
    });
  }
}

// ---- helpers inside a transaction -------------------------------------------

async function emptyFinishedRestores(tx: Tx): Promise<void> {
  for (const tag of ['done', 'failed'] as const) {
    for (const job of await req<JobRow[]>(tx.store('jobs').index('byTag').getAll(tag))) {
      if (job.input.kind !== 'restore-batch') continue;
      if (job.input.places.length === 0 && job.input.reviews.length === 0 && !job.input.annotations?.length && !job.input.changes?.length) continue;
      await req(tx.store('jobs').put({ ...job, input: { kind: 'restore-batch', places: [], reviews: [] } }));
    }
  }
}

/** The list now says `www.` for a site that gave no email without it: some sites answer only there. */
function visitsWwwNow(known: Place, patch: PlacePatch): patch is PlacePatch & { readonly website: string } {
  if (known.source !== 'import' || known.emailStatus === 'found' || known.website === null || !patch.website) return false;
  return new URL(patch.website).hostname === `www.${new URL(known.website).hostname}`;
}

const initialMeta = (): MetaRow => ({ k: 'meta', epoch: toEpoch(0), life: 0, seq: 0 });

async function readAutoBackup(tx: Tx): Promise<AutoBackupRow> {
  return (await req<AutoBackupRow | undefined>(tx.store('meta').get(AUTO_BACKUP_KEY))) ?? initialAutoBackup();
}

async function archiveMark(tx: Tx): Promise<ArchiveMark> {
  const [places, reviews, notes, changes] = await Promise.all([
    req<Place[]>(tx.store('places').getAll()),
    req(tx.store('reviews').count()),
    req<Annotation[]>(tx.store('annotations').getAll()),
    req(tx.store('changes').count()),
  ]);
  return {
    places: places.length,
    reviews,
    annotations: notes.length,
    changes,
    placeChange: places.reduce((m, p) => Math.max(m, p.updatedAt), 0),
    edit: notes.reduce((m, a) => Math.max(m, a.editedAt), 0),
  };
}

/** Places first seen before `cutoff` that cleanup removes, and how many matching ones have hand-written data. */
async function cleanupTargets(tx: Tx, cutoff: number, onlyWithEmail: boolean, keepAnnotated: boolean): Promise<{ remove: Place[]; annotated: number }> {
  const [places, notes] = await Promise.all([req<Place[]>(tx.store('places').getAll()), req<Annotation[]>(tx.store('annotations').getAll())]);
  const written = new Set(notes.filter((a) => !isBlank(a)).map((a) => a.placeKey));
  const remove: Place[] = [];
  let annotated = 0;
  for (const p of places) {
    if (p.firstSeenAt >= cutoff) continue;
    if (onlyWithEmail && (p.emails === null || p.emails.length === 0)) continue;
    if (written.has(p.key)) {
      annotated++;
      if (keepAnnotated) continue;
    }
    remove.push(p);
  }
  return { remove, annotated };
}

/** Restored rows of saved places. A row replaces the one there only when it was edited later. */
async function restoreAnnotations(tx: Tx, rows: readonly Annotation[]): Promise<void> {
  for (const row of rows) {
    if ((await req(tx.store('places').count(row.placeKey))) === 0) continue;
    const current = (await req<Annotation | undefined>(tx.store('annotations').get(row.placeKey))) ?? null;
    if (restoredWins(current, row)) await req(tx.store('annotations').put(row));
  }
}

function readMeta(tx: Tx): Promise<MetaRow | undefined> {
  return req<MetaRow | undefined>(tx.store('meta').get('meta'));
}

async function mustMeta(tx: Tx): Promise<MetaRow> {
  return (await readMeta(tx)) ?? initialMeta();
}

const cooldownKey = (host: string): string => `cooldown:${host}`;

async function readCooldown(tx: Tx, host: string): Promise<Cooldown | null> {
  const row = await req<(Cooldown & { readonly k: string }) | undefined>(tx.store('meta').get(cooldownKey(host)));
  return row === undefined ? null : { until: row.until, cooldown: row.cooldown, outcome: row.outcome };
}

async function readSettings(tx: Tx): Promise<Settings> {
  const row = await req<SettingsRow | undefined>(tx.store('settings').get('settings'));
  if (row === undefined) return DEFAULT_SETTINGS;
  return { ...row.value, uiLanguage: row.value.uiLanguage === 'it' ? 'it' : 'en', maps: { ...DEFAULT_MAPS_LOCALE, ...row.value.maps } };
}

/** The queue is state of the archive: "Delete all" empties it. Saved searches and columns are preferences. */
const QUEUE_KEY = 'queue';
const SAVED_KEY = 'saved-searches';
const COLUMNS_KEY = 'csv-columns';

async function readQueue(tx: Tx): Promise<QueuedSearch[]> {
  const row = await req<{ readonly value: QueuedSearch[] } | undefined>(tx.store('meta').get(QUEUE_KEY));
  return row?.value ?? [];
}

async function writeQueue(tx: Tx, queue: readonly QueuedSearch[]): Promise<void> {
  if (queue.length === 0) await req(tx.store('meta').delete(QUEUE_KEY));
  else await req(tx.store('meta').put({ k: QUEUE_KEY, value: queue }));
}

async function readSaved(tx: Tx): Promise<SavedSearch[]> {
  const row = await req<{ readonly value: SavedSearch[] } | undefined>(tx.store('settings').get(SAVED_KEY));
  return row?.value ?? [];
}

async function writeSaved(tx: Tx, saved: readonly SavedSearch[]): Promise<void> {
  await req(tx.store('settings').put({ k: SAVED_KEY, value: saved }));
}

async function readChoice(tx: Tx): Promise<CsvColumnChoice | null> {
  const row = await req<{ readonly value: CsvColumnChoice } | undefined>(tx.store('settings').get(COLUMNS_KEY));
  return row?.value ?? null;
}

const sameName = (a: string, b: string): boolean => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
const nameTaken = (name: string): LedgerRefusal => new LedgerRefusal({ code: 'conflict', message: `A saved search is already called ${name}.` });

async function activeArea(tx: Tx): Promise<Run | undefined> {
  return (await req<Run[]>(tx.store('runs').getAll())).find((r) => r.config.kind === 'area' && ACTIVE_STATUSES.has(r.status));
}

/** Writes a run and its planned jobs. A run with nothing to do, other than manual, is done at once. */
async function insertRun(tx: Tx, e: Epoch, seq: number, config: RunConfig, now: number, inputs: readonly JobInput[]): Promise<RunId> {
  const id = toRunId(`r${seq}`);
  const empty = inputs.length === 0 && config.kind !== 'manual';
  const run: Run = { id, epoch: e, config, status: empty ? 'done' : 'running', createdAt: now, endedAt: empty ? now : null };
  const row: RunRow = config.kind === 'area' ? { ...run, tracksObservations: true } : run;
  await req(tx.store('runs').add(row));
  for (const [i, input] of inputs.entries()) {
    await req(tx.store('jobs').add(newJob(jobId(`${id}.${String(i).padStart(6, '0')}`), id, e, input, now)));
  }
  if (empty) await activityWriter(tx, seq, e, now)({ type: 'run-ended', runKind: config.kind, status: 'done' });
  return id;
}

/**
 * In the transaction that ends an area run: the first queued search becomes a run. The end and the
 * start commit together, so a worker that dies in between starts it neither twice nor never.
 */
async function startNextQueued(tx: Tx, e: Epoch, seq: number, now: number): Promise<void> {
  const [next, ...rest] = await readQueue(tx);
  if (next === undefined || (await activeArea(tx)) !== undefined) return;
  await writeQueue(tx, rest);
  await insertRun(tx, e, seq, next.config, now, areaCells(next.config));
}

function refused(reason: 'epoch' | 'lease' | 'run'): { value: CommitResult; changed: false } {
  return { value: { tag: 'refused', reason }, changed: false };
}

function newJob(id: JobId, run: RunId, e: Epoch, input: JobInput, now: number): JobRow {
  return {
    id,
    runId: run,
    epoch: e,
    input,
    cursor: null,
    attempt: 0,
    yielded: 0,
    state: { tag: 'pending', notBefore: now },
    updatedAt: now,
    lease: null,
    lastOutcome: null,
    carried: 0,
  };
}

/** Where an area run searched, for every place a cell of it finds. The merge keeps the stamp that contains the place. */
function areaStamp(run: Run, kind: JobKind): SearchStamp | null {
  if (kind !== 'cell' || run.config.kind !== 'area') return null;
  return { runId: run.id, shape: run.config.shape };
}

function toPending(job: JobRow, now: number): JobRow {
  return { ...job, lease: null, state: { tag: 'pending', notBefore: now }, updatedAt: now };
}

function applyDecision(job: JobRow, d: Decision, outcome: Outcome, units: { yielded: number; carried: number }, now: number): JobRow {
  const base = { ...job, lease: null, lastOutcome: outcome, yielded: job.yielded + units.yielded, carried: job.carried + units.carried, updatedAt: now };
  switch (d.tag) {
    case 'done':
      return { ...base, attempt: 0, state: { tag: 'done', outcome } };
    case 'continue':
      return { ...base, attempt: 0, cursor: d.cursor, state: { tag: 'pending', notBefore: now } };
    case 'retry':
      return { ...base, attempt: d.attempt, state: { tag: 'pending', notBefore: d.notBefore } };
    case 'fail':
      return { ...base, attempt: d.attempt, state: { tag: 'failed', outcome, retryable: d.retryable } };
    case 'pause-run':
      return { ...base, state: { tag: 'pending', notBefore: now } };
  }
}

function nextStatus(from: RunStatus, action: RunAction): RunStatus | null {
  switch (action) {
    case 'pause':
      return from === 'running' || from === 'paused' ? 'paused' : null;
    case 'resume':
      return from === 'running' || from === 'paused' ? 'running' : null;
    case 'stop':
      return from === 'done' ? 'done' : 'stopped';
  }
}

async function releaseLeases(tx: Tx, id: RunId, now: number): Promise<void> {
  const leased = await req<JobRow[]>(tx.store('jobs').index('byRunTag').getAll([id, 'leased']));
  for (const job of leased) await req(tx.store('jobs').put(toPending(job, now)));
}

async function openJobs(tx: Tx, id: RunId): Promise<number> {
  const idx = tx.store('jobs').index('byRunTag');
  const [pending, leased] = await Promise.all([req(idx.count([id, 'pending'])), req(idx.count([id, 'leased']))]);
  return pending + leased;
}

function activityWriter(tx: Tx, seq: number, e: Epoch, at: number): (draft: ActivityDraft) => Promise<void> {
  return async (draft) => {
    const row: Activity = { ...draft, seq, epoch: e, at };
    await req(tx.store('activity').add(row));
  };
}

async function observe(tx: Tx, run: RunId, patches: readonly PlacePatch[], now: number): Promise<void> {
  const s = tx.store('observations');
  for (const key of new Set(patches.map((p) => p.key))) {
    if ((await req(s.count([run, key]))) > 0) continue;
    const row: ObservationRow = { runId: run, placeKey: key, observedAt: now };
    await req(s.add(row));
  }
}

async function upsertPlace(tx: Tx, patch: PlacePatch, e: Epoch, now: number, mayCreate: boolean, refresh = false, fresh = false): Promise<MergeResult> {
  const existing = (await req<Place | undefined>(tx.store('places').get(patch.key))) ?? null;
  const merged = mergePlace(existing, patch, e, now, refresh, fresh);
  if (existing === null && !mayCreate) return { ...merged, changed: false, created: false, newEmails: 0, changes: [] };
  if (merged.changed) await req(tx.store('places').put(merged.place));
  if (merged.changes.length > 0) await saveChanges(tx, merged.changes);
  return merged;
}

/** Saves history rows, then keeps the newest `CHANGE_LIMITS.perPlace` of each place they touch. */
async function saveChanges(tx: Tx, rows: readonly PlaceChange[]): Promise<void> {
  const store = tx.store('changes');
  for (const row of rows) await req(store.put(row));
  for (const key of new Set(rows.map((r) => r.placeKey))) {
    const range = placeRange(tx, key);
    let extra = (await req(store.count(range))) - CHANGE_LIMITS.perPlace;
    if (extra <= 0) continue;
    await eachCursor(store.openCursor(range), (c) => {
      c.delete();
      return --extra > 0;
    });
  }
}

/**
 * Places whose newest history row is at or after `since`. Walks the keys backwards and jumps from the
 * newest row of a place to the previous place, so it reads one key per place with a history.
 */
function changedAfter(tx: Tx, since: number): Promise<Set<PlaceKey>> {
  return new Promise((resolve, reject) => {
    const found = new Set<PlaceKey>();
    const r = tx.store('changes').openKeyCursor(null, 'prev');
    r.onerror = () => reject(r.error ?? new Error('cursor failed'));
    r.onsuccess = () => {
      const c = r.result;
      if (c === null) return resolve(found);
      const k: readonly unknown[] = Array.isArray(c.key) ? c.key : [];
      const key = parsePlaceKey(k[0]);
      if (key === null) return resolve(found);
      const at = k[1];
      if (typeof at === 'number' && at >= since) found.add(key);
      c.continue([key]);
    };
  });
}

/** Every history row of one place: keys `[placeKey, at, field]`. */
const placeRange = (tx: Tx, key: PlaceKey): IDBKeyRange => tx.range.bound([key], [key, []]);

/** A backup's history rows of saved places. A row already saved is written again, the same. */
async function restoreChanges(tx: Tx, rows: readonly PlaceChange[]): Promise<void> {
  const saved: PlaceChange[] = [];
  for (const row of rows) if ((await req(tx.store('places').count(row.placeKey))) > 0) saved.push(row);
  if (saved.length > 0) await saveChanges(tx, saved);
}

/** Saves new reviews (a known one changes nothing) and refreshes each touched place's review fields. */
async function saveReviews(tx: Tx, drafts: readonly ReviewDraft[], e: Epoch, now: number): Promise<number> {
  const byPlace = new Map<PlaceKey, ReviewDraft[]>();
  for (const d of drafts) byPlace.set(d.placeKey, [...(byPlace.get(d.placeKey) ?? []), d]);
  let inserted = 0;
  for (const [key, list] of byPlace) {
    const place = await req<Place | undefined>(tx.store('places').get(key));
    if (place === undefined) continue;
    let newest: Review | null = place.newestReviewId === null ? null : ((await req<Review | undefined>(tx.store('reviews').get([key, place.newestReviewId]))) ?? null);
    let added = 0;
    for (const d of list) {
      if ((await req(tx.store('reviews').count([d.placeKey, d.reviewId]))) > 0) continue;
      const row: Review = { ...d, epoch: e, fetchedAt: d.fetchedAt ?? now };
      await req(tx.store('reviews').add(row));
      added++;
      if (newest === null || reviewTime(row) > reviewTime(newest)) newest = row;
    }
    if (added === 0) continue;
    inserted += added;
    const count = await req(tx.store('reviews').index('byPlace').count(key));
    const newestId: ReviewId | null = newest?.reviewId ?? null;
    await req(tx.store('places').put({ ...place, reviewsFetched: count, newestReviewId: newestId, updatedAt: now }));
  }
  return inserted;
}

/** A download that will ask for another page leaves a gap until it finishes. */
async function markReviewsGap(tx: Tx, key: PlaceKey, gap: boolean): Promise<void> {
  const place = await req<Place | undefined>(tx.store('places').get(key));
  if (place === undefined || (place.reviewsGap === true) === gap) return;
  const { reviewsGap: _, ...rest } = place;
  await req(tx.store('places').put(gap ? { ...rest, reviewsGap: true } : rest));
}

/** When a review last changed: an edited review may have no publication date. */
const reviewTime = (r: Review): number => Math.max(r.publishedAt ?? -Infinity, r.editedAt ?? -Infinity);

function eachCursor(r: IDBRequest<IDBCursorWithValue | null>, visit: (c: IDBCursorWithValue) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    r.onerror = () => reject(r.error ?? new Error('cursor failed'));
    r.onsuccess = () => {
      const c = r.result;
      if (c === null || !visit(c)) return resolve();
      c.continue();
    };
  });
}

async function observedPlaces(tx: Tx, id: RunId, shape: AreaShape): Promise<AreaResults['places']> {
  const observed = await req<ObservationRow[]>(tx.store('observations').index('byRun').getAll(id));
  const places = tx.store('places');
  const rows = observed.length * 2 >= (await req(places.count()))
    ? await req<Place[]>(places.getAll())
    : await Promise.all(observed.map((o) => req<Place | undefined>(places.get(o.placeKey))));
  const times = new Map(observed.map(o => [o.placeKey, o.observedAt]));
  const stamp: SearchStamp = { runId: id, shape };
  const found: { place: Place; observedAt: number }[] = [];
  for (const place of rows) {
    if (!place) continue;
    const observedAt = times.get(place.key);
    if (observedAt !== undefined) found.push({ place: { ...place, stamp }, observedAt });
  }
  return found;
}
