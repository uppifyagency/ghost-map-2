// The seam between the engine and the code that does the work.
//
// A handler never touches the ledger. It receives a job, talks to the outside
// through the gate, and returns a Step. The engine saves the Step and the job's
// new state in ONE transaction that re-checks the epoch, the lease and the run
// status. Stop, epoch fencing, atomic commit and honest counts therefore live in
// one place, for every kind of job.
import type {
  ActivityDraft,
  Job,
  JobInput,
  JobKind,
  LatLon,
  MapsLocale,
  Outcome,
  Place,
  PlacePatch,
  ReviewDraft,
  Settings,
} from './model';
import type { Annotation } from './annotations';
import type { PlaceChange } from './changes';
import type { FeatureId, PlaceKey } from './ids';

export type StepNext =
  | { readonly tag: 'done' }
  | { readonly tag: 'continue'; readonly cursor: string }
  | { readonly tag: 'retry'; readonly afterMs: number }
  | { readonly tag: 'fail'; readonly retryable: boolean };

export type Step = {
  readonly outcome: Outcome;
  readonly places: readonly PlacePatch[];
  readonly reviews: readonly ReviewDraft[];
  /** New jobs in the same run, for example the four children of a saturated cell. */
  readonly spawn: readonly JobInput[];
  readonly events: readonly ActivityDraft[];
  readonly next: StepNext;
  /** Hand-written rows a restore brings. The later edit of each row wins. */
  readonly annotations?: readonly Annotation[];
  /** History rows a restore brings. A row already saved, or of a place not saved, changes nothing. */
  readonly changes?: readonly PlaceChange[];
};

export type StepContext = {
  readonly gate: Gate;
  /** Aborted on Stop, Pause, "Delete all", lease loss and the job's own deadline. */
  readonly signal: AbortSignal;
  readonly settings: Settings;
  now(): number;
  /** Read-only lookup. Writes go through the returned Step. */
  place(key: PlaceKey): Promise<Place | null>;
};

export interface KindHandler<K extends JobKind = JobKind> {
  readonly kind: K;
  /** One step of the job: one page, one site. It must be safe to run twice. */
  run(job: Job<K>, ctx: StepContext): Promise<Step>;
}

export type HandlerTable = { readonly [K in JobKind]: KindHandler<K> };

// ---- Gate: the only way out to the network -----------------------------------

export type Refusal = {
  readonly outcome: Exclude<Outcome, 'ok' | 'empty' | 'saturated'>;
  readonly retryAfterMs: number | null;
  readonly detail: string;
};
export type GateResult<T> = { readonly ok: true; readonly value: T } | ({ readonly ok: false } & Refusal);

export type SitePage = { readonly url: string; readonly finalUrl: string; readonly status: number; readonly body: string };

export type SearchPage = {
  readonly places: readonly PlacePatch[];
  /** Cursor of the next page, or null at the end of the list. */
  readonly next: string | null;
  /** True when the source stopped at its cap instead of at the end. */
  readonly saturated: boolean;
};

export type ReviewsPage = { readonly reviews: readonly ReviewDraft[]; readonly next: string | null };

export type SearchQuery = {
  readonly keyword: string;
  readonly center: LatLon;
  readonly zoom: number;
  readonly cursor: string | null;
  readonly locale: MapsLocale;
};
export type ReviewsQuery = {
  readonly placeKey: PlaceKey;
  readonly featureId: FeatureId;
  readonly cursor: string | null;
  readonly collectAuthorName: boolean;
};

/**
 * Every request goes through here. The gate checks, in this order and on every
 * call: the abort signal, the deadline, the circuit of the host, the pace of the
 * host. It classifies the answer before returning it.
 */
export interface Gate {
  /**
   * `deadlineAt` does not count the wait for the host's pace: the gate moves it by that wait,
   * and tells `onPace` how long the wait is before it starts.
   */
  site(req: {
    readonly url: string;
    readonly signal: AbortSignal;
    readonly deadlineAt: number;
    readonly onPace?: (waitMs: number) => void;
  }): Promise<GateResult<SitePage>>;
  search(query: SearchQuery, signal: AbortSignal): Promise<GateResult<SearchPage>>;
  place(target: { readonly placeKey: PlaceKey; readonly hint: Place; readonly locale: MapsLocale }, signal: AbortSignal): Promise<GateResult<PlacePatch>>;
  reviews(query: ReviewsQuery, signal: AbortSignal): Promise<GateResult<ReviewsPage>>;
}

/**
 * What the gate drives. `MapsTransport` runs inside the Maps work tab, `SiteTransport`
 * in the worker. They do no pacing and no policy: they perform one request and
 * classify the raw answer.
 */
export interface MapsTransport {
  search(query: SearchQuery, signal: AbortSignal): Promise<GateResult<SearchPage>>;
  place(target: { readonly placeKey: PlaceKey; readonly hint: Place; readonly locale: MapsLocale }, signal: AbortSignal): Promise<GateResult<PlacePatch>>;
  reviews(query: ReviewsQuery, signal: AbortSignal): Promise<GateResult<ReviewsPage>>;
}

export interface SiteTransport {
  fetch(req: { readonly url: string; readonly signal: AbortSignal; readonly timeoutMs: number }): Promise<GateResult<SitePage>>;
}
