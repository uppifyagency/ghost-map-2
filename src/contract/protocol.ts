// What the panel, the content script and the CLI say to the worker, and what they get back.
//
// The panel holds no state of its own beyond unsaved form drafts. It sends a
// Command, and it redraws from a Snapshot every time the worker says "changed".
import type { Annotation, AnnotationEdit, AutoBackup, AutoBackupEvery, BackupSkipped } from './annotations';
import type { PlaceChange } from './changes';
import type { Epoch, PlaceKey, RunId } from './ids';
import type { InsightScope, ReviewInsights } from './insights';
import type { LibraryFilter, LibraryPage } from './library';
import type { Activity, Bounds, JobKind, LatLon, Outcome, PlacePatch, Run, RunConfig, Settings } from './model';
import type { AreaConfig, CsvColumnChoice, QueueOutcome, SavedSearch, SearchPlans } from './plans';

// ---- Commands ----------------------------------------------------------------

export type ExportFormat = 'places-csv' | 'emails-md' | 'places-json' | 'reviews-csv' | 'reviews-jsonl' | 'failed-csv' | 'backup-jsonl';

export type Command =
  | { readonly type: 'library'; readonly filter: LibraryFilter; readonly page: number }
  | { readonly type: 'snapshot' }
  | { readonly type: 'start-run'; readonly config: RunConfig }
  | { readonly type: 'pause-run'; readonly runId: RunId }
  | { readonly type: 'resume-run'; readonly runId: RunId }
  | { readonly type: 'stop-run'; readonly runId: RunId }
  /** Puts the failed and unvisited cells of an area run back in the queue, in the same run. */
  | { readonly type: 'retry-missing-cells'; readonly runId: RunId }
  /** Brings the Maps work tab to the front so the user can clear a consent wall or CAPTCHA. */
  | { readonly type: 'open-maps-tab' }
  /** Reads the map the user has open in a Google Maps tab, from the tab's URL and size. Sends no request. */
  | { readonly type: 'read-map-view' }
  /** Asked by the content script: should the page watch, and with which epoch does it stamp? */
  | { readonly type: 'watch-state' }
  | { readonly type: 'geocode'; readonly query: string }
  | { readonly type: 'import-websites'; readonly fileName: string; readonly hosts: readonly string[] }
  | { readonly type: 'export'; readonly format: ExportFormat; readonly filter?: LibraryFilter }
  /** Reads the saved reviews of a business or of the filtered library. Only when the user asks: it reads every review. */
  | { readonly type: 'review-insights'; readonly scope: InsightScope }
  | { readonly type: 'restore-backup'; readonly fileName: string; readonly text: string }
  | { readonly type: 'save-settings'; readonly settings: Settings }
  /**
   * Removes old places. Places with hand-written data stay unless `keepAnnotated` is false.
   * Absent means true, so a sender that does not know about hand-written data never removes it.
   */
  | { readonly type: 'cleanup'; readonly olderThanDays: number; readonly onlyWithEmail: boolean; readonly keepAnnotated?: boolean }
  /** What `cleanup` with the same choices would remove, without removing anything. */
  | { readonly type: 'cleanup-preview'; readonly olderThanDays: number; readonly onlyWithEmail: boolean }
  /** The hand-written rows of these places. A place without one is left out. */
  | { readonly type: 'annotations'; readonly placeKeys: readonly PlaceKey[] }
  /** Changes the hand-written rows of saved places, in one transaction. */
  | { readonly type: 'annotate'; readonly placeKeys: readonly PlaceKey[]; readonly edit: AnnotationEdit }
  | { readonly type: 'auto-backup'; readonly every: AutoBackupEvery }
  /**
   * Asked by an open panel. A token when an automatic backup is due and no other panel is saving one;
   * the panel then saves the backup and reports with `auto-backup-done`.
   */
  | { readonly type: 'auto-backup-claim' }
  /** `saved` is false when the backup could not be made or saved: it does not count, and stays due. */
  | { readonly type: 'auto-backup-done'; readonly token: string; readonly saved: boolean }
  | { readonly type: 'delete-all' }
  | { readonly type: 'factory-reset' }
  /** From the content script while a manual run is on. Stamped with the epoch the page was told. */
  | { readonly type: 'sightings'; readonly epoch: Epoch; readonly runId: RunId; readonly places: readonly PlacePatch[] }
  /** Starts an area search, or queues it behind the area search that is running or paused. */
  | { readonly type: 'queue-search'; readonly config: RunConfig }
  | { readonly type: 'unqueue-search'; readonly id: string }
  /** Refused with `conflict` when another saved search has the name, unless `replace`. */
  | { readonly type: 'save-search'; readonly name: string; readonly config: AreaConfig; readonly replace: boolean }
  | { readonly type: 'rename-search'; readonly id: string; readonly name: string }
  | { readonly type: 'delete-search'; readonly id: string }
  /** The places CSV columns, by header and in order. Null goes back to every column. */
  | { readonly type: 'save-csv-columns'; readonly chosen: readonly string[] | null }
  /** The saved history of one business, newest first: at most `CHANGE_LIMITS.perPlace` rows. */
  | { readonly type: 'place-changes'; readonly placeKey: PlaceKey };

/** The rectangle a Google Maps tab shows, with what it was computed from. */
export type MapView = {
  readonly bounds: Bounds;
  readonly center: LatLon;
  readonly zoom: number;
  readonly widthPx: number;
  readonly heightPx: number;
};

/** A view, or why there is none. The panel owns the sentences. */
export type MapViewReading =
  | { readonly tag: 'view'; readonly view: MapView }
  /** No tab on https://www.google.com/maps. */
  | { readonly tag: 'no-maps-tab' }
  /** The URL has no `@lat,lon,<zoom>z`: a page just opened, satellite (`...m`) or Street View. */
  | { readonly tag: 'no-position' }
  /** Chrome did not report the tab's width and height. */
  | { readonly tag: 'no-size' }
  /** The rectangle crosses the date line or goes past 85 degrees of latitude. */
  | { readonly tag: 'out-of-range' };

export type CommandError = {
  readonly code: 'invalid' | 'stale_epoch' | 'not_found' | 'conflict' | 'busy' | 'internal';
  readonly message: string;
};

export type Reply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: CommandError };

export type ExportFile = {
  readonly fileName: string;
  readonly mime: string;
  readonly text: string;
  readonly rows: number;
  /** Rows the strict area filter left out. The panel says so. */
  readonly outOfRadius: number;
};

export type CommandResult = {
  snapshot: Snapshot;
  library: LibraryPage;
  'start-run': { runId: RunId };
  'pause-run': { status: Run['status'] };
  'resume-run': { status: Run['status'] };
  'stop-run': { status: Run['status'] };
  'retry-missing-cells': { requeued: number };
  'open-maps-tab': { opened: boolean };
  'read-map-view': MapViewReading;
  'watch-state': { epoch: Epoch; runId: RunId | null };
  geocode: { center: LatLon; label: string };
  'import-websites': { added: number; duplicates: number; rejected: number };
  export: ExportFile;
  'review-insights': ReviewInsights;
  /**
   * `missingRows`: rows the header declares that the file did not hold whole.
   * `skipped`: rows and fields of a newer version that this one does not know. Absent before 0.3.
   */
  'restore-backup': { runId: RunId; declaredRows: number; missingRows: number; skipped?: BackupSkipped };
  'save-settings': { settings: Settings };
  /** `kept`: places that matched but stayed for their hand-written data. Absent before 0.3. */
  cleanup: { removed: number; kept?: number };
  /** `places`: what cleanup would remove keeping hand-written data. `annotated`: matching places with some. */
  'cleanup-preview': { places: number; annotated: number };
  annotations: { annotations: readonly Annotation[] };
  annotate: { updated: number };
  'auto-backup': AutoBackup;
  'auto-backup-claim': { token: string | null };
  'auto-backup-done': AutoBackup;
  'delete-all': { epoch: Epoch };
  'factory-reset': { epoch: Epoch };
  sightings: { accepted: number };
  'queue-search': QueueOutcome;
  'unqueue-search': { removed: boolean };
  'save-search': { search: SavedSearch };
  'rename-search': { search: SavedSearch };
  'delete-search': { removed: boolean };
  'save-csv-columns': { choice: CsvColumnChoice | null };
  'place-changes': { changes: readonly PlaceChange[] };
};

export type ReplyOf<C extends Command> = Reply<CommandResult[C['type']]>;

// ---- Snapshot ----------------------------------------------------------------

export type JobTally = {
  readonly pending: number;
  readonly leased: number;
  readonly done: number;
  readonly failed: number;
  readonly retryable: number;
};

export type MissingCell = { readonly cell: string; readonly keyword: string; readonly center: LatLon; readonly outcome: Outcome | 'not_visited' };

/** One cell of an area run, for the map. `working` means a job on it is leased right now. */
export type CellView = {
  readonly cell: string;
  readonly keyword: string;
  readonly center: LatLon;
  readonly state: 'waiting' | 'working' | 'done' | 'retrying' | 'failed';
  readonly outcome: Outcome | null;
  readonly yielded: number;
};

/** What a job in flight is doing, as data the panel formats. `title` is null while the place has no name. */
export type ActiveDetail =
  | { readonly kind: 'cell'; readonly keyword: string; readonly cell: string }
  | { readonly kind: 'place'; readonly placeKey: PlaceKey; readonly title: string | null }
  | { readonly kind: 'reviews'; readonly placeKey: PlaceKey; readonly title: string | null }
  | { readonly kind: 'site-email'; readonly placeKey: PlaceKey; readonly host: string; readonly title: string | null }
  | { readonly kind: 'restore-batch'; readonly places: number; readonly reviews: number };

/** A run with everything the panel shows about it. All numbers are read from the ledger, none is a counter. */
export type RunView = {
  readonly run: Run;
  readonly jobs: Readonly<Partial<Record<JobKind, JobTally>>>;
  /** Units saved by this run: places, reviews, emails. */
  readonly yielded: number;
  readonly outcomes: Readonly<Partial<Record<Outcome, number>>>;
  /**
   * Jobs in flight right now, for the "working on" list. `subject` is preformatted text.
   * `detail` is always set by the worker; it is optional only so older snapshots still type-check.
   */
  readonly active: readonly { readonly kind: JobKind; readonly subject: string; readonly detail?: ActiveDetail }[];
  /** Area runs only. */
  readonly coveragePct: number | null;
  readonly missingCells: readonly MissingCell[];
  /** Area runs only, every planned cell including the children of a split. Empty for other kinds. */
  readonly cells: readonly CellView[];
  /** An estimate from the pace so far, or null when there is nothing to base it on. The panel labels it as an estimate. */
  readonly etaMs: number | null;
  /** Why the run stopped moving, in the order the panel should explain it. Empty while it works. */
  readonly attention: readonly Outcome[];
  /**
   * A running run that asks Google, while Google cannot be reached or limits requests: the outcome that
   * made the worker hold back, and when the next try may leave. Null or absent while requests flow.
   */
  readonly held?: { readonly outcome: Outcome; readonly until: number } | null;
};

export type Totals = {
  readonly places: number;
  readonly withPhone: number;
  readonly withWebsite: number;
  readonly withEmail: number;
  readonly emailPending: number;
  readonly emailFailed: number;
  readonly emailRetryable: number;
  /** Sites that gave no email, or answered 404 or 403: what an email run with scope `recheck` would ask. Absent in older snapshots. */
  readonly emailRecheckable?: number;
  readonly reviews: number;
  readonly placesWithReviews: number;
  /** What the exports would contain right now, after the strict area filter. Rows of places-csv. */
  readonly exportablePlaces: number;
  /** Rows of emails-md: distinct addresses, not places. Businesses with an email are `withEmail`. */
  readonly exportableEmails: number;
  readonly outOfRadius: number;
  /**
   * Rows each export would have right now, equal to `ExportFile.rows` of an export made now.
   * Always set by the worker; optional only so older snapshots still type-check.
   */
  readonly exportRows?: ExportCounts;
  /** Places with a status, a note or a tag. Absent before 0.3. */
  readonly annotated?: number;
};

/** Rows of each export format. */
export type ExportCounts = Readonly<Record<ExportFormat, number>>;

export type Snapshot = {
  readonly epoch: Epoch;
  /** Goes up on every committed change. The panel ignores a snapshot older than the one it shows. */
  readonly seq: number;
  readonly totals: Totals;
  /** Runs that are running or paused, newest first, then the last finished run of each kind. */
  readonly runs: readonly RunView[];
  readonly activity: readonly Activity[];
  readonly settings: Settings;
  readonly storage: { readonly usedBytes: number; readonly quotaBytes: number };
  /** Absent before 0.3. */
  readonly autoBackup?: AutoBackup;
  /** Saved searches, the queue and the CSV columns. Always set by the worker; optional so older snapshots still type-check. */
  readonly plans?: SearchPlans;
  readonly failures: readonly { readonly placeKey: PlaceKey; readonly title: string; readonly website: string | null; readonly phone: string | null; readonly outcome: Outcome; readonly retryable: boolean }[];
};

// ---- Change notice -------------------------------------------------------------

/** Broadcast by the worker after a commit. It carries no data: the receiver asks for a snapshot. */
export type Changed = { readonly type: 'changed'; readonly seq: number; readonly epoch: Epoch };

/** Sent to the content script so the page knows whether to watch, and with which epoch to stamp. */
export type WatchState = { readonly type: 'watch'; readonly epoch: Epoch; readonly runId: RunId | null };

// ---- Transport ---------------------------------------------------------------------

/** Every context sends `chrome.runtime.sendMessage({ gm2: 1, command })` and gets a Reply. */
export type Envelope = { readonly gm2: 1; readonly command: Command };
/** Every context may `chrome.runtime.connect({ name: PORT_NAME })` and is then sent `Changed` after each commit. */
export const PORT_NAME = 'gm2';

// ---- Files of any size ---------------------------------------------------------------

/**
 * An export or a backup moves between the panel and the worker on a port of this name, in
 * pieces: one Chrome message stops at 64 MiB. One transfer per port. Nothing is stored on the
 * way, so a worker that dies mid-transfer leaves nothing behind and the panel sees the port close.
 */
export const TRANSFER_PORT_NAME = 'gm2-transfer';

/**
 * Characters per piece, far under Chrome's limit even at six bytes a character once escaped.
 * Small enough that each piece is short-lived garbage: with 4 MiB pieces the panel's heap peaked
 * about 240 MB above its start while restoring a 111 MB backup, with 64 KiB pieces about 20 MB.
 */
export const TRANSFER_PIECE_CHARS = 64 * 1024;

/** The panel opens with `export`, or with `restore` then every piece of the file and `end`. */
export type TransferUp =
  | { readonly type: 'export'; readonly format: ExportFormat; readonly filter?: LibraryFilter }
  | { readonly type: 'restore'; readonly fileName: string }
  | { readonly type: 'piece'; readonly text: string }
  | { readonly type: 'end' };

/** An export file without its text, which travels in pieces before it. */
export type ExportMeta = Omit<ExportFile, 'text'>;

/** The worker answers an export with its pieces then `exported`, a restore with `restored`. */
export type TransferDown =
  | { readonly type: 'piece'; readonly text: string }
  /** A restore piece arrived: the panel reads the next one only then, so it never holds more than one. */
  | { readonly type: 'ack' }
  | { readonly type: 'exported'; readonly reply: Reply<ExportMeta> }
  | { readonly type: 'restored'; readonly reply: Reply<CommandResult['restore-backup']> };
