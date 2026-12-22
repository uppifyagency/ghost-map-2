import { sameSite } from './site-identity';
// The Snapshot is a pure reading of the ledger rows. The only stored count it reads is each
// place's reviewsFetched, written in the transaction that saves or removes its reviews.
import type {
  ActiveDetail,
  CellView,
  Exporter,
  JobInput,
  JobKind,
  JobTally,
  MissingCell,
  Outcome,
  Place,
  PlaceKey,
  Run,
  RunId,
  RunKind,
  RunView,
  Snapshot,
  Totals,
} from '../contract';
import { MAPS_HOST, type Cooldown } from './gate';
import { jobHost, jobSubject, type JobRow, type Ledger, type SnapshotRows } from './ledger';
import { effectiveSpacing, emailStates, recheckable } from './plan';
import { areaCoverage, areaGrid } from './geo';

export type StorageEstimate = () => Promise<{ usedBytes: number; quotaBytes: number }>;

const ACTIVITY_LIMIT = 50;
const PROGRESS: ReadonlySet<Outcome> = new Set<Outcome>(['ok', 'empty', 'saturated']);

/** The export counters ask the exporter, so each equals the rows of its file. */
export type Counter = Pick<Exporter, 'count'>;

export async function buildSnapshot(ledger: Ledger, counter: Counter, storage: StorageEstimate): Promise<Snapshot> {
  const [rows, estimate] = await Promise.all([ledger.snapshotRows(ACTIVITY_LIMIT), storage()]);
  return fromRows(rows, counter, estimate);
}

export function fromRows(rows: SnapshotRows, counter: Counter, storage: { usedBytes: number; quotaBytes: number }): Snapshot {
  const jobsByRun = new Map<RunId, JobRow[]>();
  for (const j of rows.jobs) {
    const list = jobsByRun.get(j.runId);
    if (list === undefined) jobsByRun.set(j.runId, [j]);
    else list.push(j);
  }
  const states = emailStates(rows.places, rows.jobs);
  const byKey = new Map(rows.places.map((p) => [p.key, p]));
  const latestFail = new Map<string, JobRow>();
  for (const j of rows.jobs) {
    if (j.input.kind !== 'site-email' || j.state.tag !== 'failed') continue;
    if (!sameSite(byKey.get(j.input.placeKey)?.website ?? null, j.input.website)) continue;
    const s = states.get(j.input.placeKey);
    if (s !== 'failed' && s !== 'failed-retryable') continue;
    const prev = latestFail.get(j.input.placeKey);
    if (prev === undefined || j.updatedAt >= prev.updatedAt) latestFail.set(j.input.placeKey, j);
  }
  const failures = [...latestFail.values()].flatMap((j) => {
    if (j.input.kind !== 'site-email' || j.state.tag !== 'failed') return [];
    const p = byKey.get(j.input.placeKey);
    if (p === undefined) return [];
    return [{ placeKey: p.key, title: p.title ?? p.key, website: p.website, phone: p.phone, outcome: j.state.outcome, retryable: j.state.retryable }];
  });

  const title = (key: PlaceKey): string | null => byKey.get(key)?.title ?? null;
  return {
    epoch: rows.meta.epoch,
    seq: rows.meta.seq,
    totals: totals(rows, counter, states),
    runs: visibleRuns(rows.runs).map((run) => runView(run, jobsByRun.get(run.id) ?? [], title, rows.mapsCooldown)),
    activity: rows.activity,
    settings: rows.settings,
    storage,
    failures,
    autoBackup: rows.autoBackup,
  };
}

function totals(rows: SnapshotRows, counter: Counter, states: ReadonlyMap<string, string>): Totals {
  let withPhone = 0;
  let withWebsite = 0;
  let withEmail = 0;
  for (const p of rows.places) {
    if (p.phone !== null) withPhone++;
    if (p.website !== null) withWebsite++;
    if (hasEmail(p)) withEmail++;
  }
  const exportRows = counter.count({ places: rows.places, reviewsByPlace: rows.reviewsByPlace, annotations: rows.annotationRows, changes: rows.changeRows });
  const count = (s: string): number => [...states.values()].filter((v) => v === s).length;
  return {
    places: rows.places.length,
    withPhone,
    withWebsite,
    withEmail,
    emailPending: count('unchecked'),
    emailFailed: count('failed') + count('failed-retryable'),
    emailRetryable: count('failed-retryable'),
    emailRecheckable: recheckable(rows.places, rows.jobs).size,
    reviews: rows.reviewCount,
    placesWithReviews: rows.reviewsByPlace.size,
    exportablePlaces: exportRows['places-csv'],
    exportableEmails: exportRows['emails-md'],
    outOfRadius: rows.places.length - exportRows['places-csv'],
    exportRows,
    annotated: rows.annotated,
  };
}

const hasEmail = (p: Place): boolean => p.emails !== null && p.emails.length > 0;

/** Running and paused runs newest first, then the last finished run of each kind. */
function visibleRuns(runs: readonly Run[]): Run[] {
  const newest = [...runs].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  const live = newest.filter((r) => r.status === 'running' || r.status === 'paused');
  const lastEnded = new Map<RunKind, Run>();
  for (const r of newest) if (r.status !== 'running' && r.status !== 'paused' && !lastEnded.has(r.config.kind)) lastEnded.set(r.config.kind, r);
  return [...live, ...lastEnded.values()];
}

const emptyTally = (): { pending: number; leased: number; done: number; failed: number; retryable: number } => ({
  pending: 0,
  leased: 0,
  done: 0,
  failed: 0,
  retryable: 0,
});

/** What a job in flight is doing, as fields. Titles come from the place rows. */
function activeDetail(input: JobInput, title: (key: PlaceKey) => string | null): ActiveDetail {
  switch (input.kind) {
    case 'cell':
      return { kind: 'cell', keyword: input.keyword, cell: input.cell };
    case 'place':
      return { kind: 'place', placeKey: input.placeKey, title: title(input.placeKey) };
    case 'reviews':
      return { kind: 'reviews', placeKey: input.placeKey, title: title(input.placeKey) };
    case 'site-email':
      return { kind: 'site-email', placeKey: input.placeKey, host: jobHost(input), title: title(input.placeKey) };
    case 'restore-batch':
      return { kind: 'restore-batch', places: input.places.length, reviews: input.reviews.length };
  }
}

export function runView(
  run: Run,
  jobs: readonly JobRow[],
  title: (key: PlaceKey) => string | null = () => null,
  mapsCooldown: Cooldown | null = null,
): RunView {
  const tallies = new Map<JobKind, ReturnType<typeof emptyTally>>();
  const outcomes = new Map<Outcome, number>();
  let yielded = 0;
  const active: { kind: JobKind; subject: string; detail: ActiveDetail }[] = [];
  for (const j of jobs) {
    const t = tallies.get(j.input.kind) ?? emptyTally();
    tallies.set(j.input.kind, t);
    yielded += j.yielded;
    switch (j.state.tag) {
      case 'pending':
        t.pending++;
        break;
      case 'leased':
        t.leased++;
        if (run.status === 'running') active.push({ kind: j.input.kind, subject: jobSubject(j.input), detail: activeDetail(j.input, title) });
        break;
      case 'done':
        t.done++;
        break;
      case 'failed':
        t.failed++;
        if (j.state.retryable) t.retryable++;
        break;
    }
    const o = finishedOutcome(j);
    if (o !== null) outcomes.set(o, (outcomes.get(o) ?? 0) + 1);
  }
  const jobTallies: Partial<Record<JobKind, JobTally>> = Object.fromEntries(tallies);
  const outcomeCounts: Partial<Record<Outcome, number>> = Object.fromEntries(outcomes);
  const area = run.config.kind === 'area' ? run.config : null;
  return {
    run,
    jobs: jobTallies,
    yielded,
    outcomes: outcomeCounts,
    active,
    coveragePct: area === null ? null : coverage(area, jobs),
    missingCells: area === null ? [] : missingCells(jobs),
    cells: area === null ? [] : cellViews(run, jobs),
    etaMs: eta(run, jobs),
    attention: run.status === 'running' ? [] : attention(jobs),
    held: run.status === 'running' && mapsCooldown !== null && jobs.some((j) => jobHost(j.input) === MAPS_HOST) ? { outcome: mapsCooldown.outcome, until: mapsCooldown.until } : null,
  };
}

/** Finished jobs this run needs before its pace says anything. */
export const ETA_MIN_FINISHED = 3;

/** Remaining jobs times the average time per finished job since the run started. An estimate. */
function eta(run: Run, jobs: readonly JobRow[]): number | null {
  if (run.status !== 'running') return null;
  let finished = 0;
  let lastAt = run.createdAt;
  for (const j of jobs) {
    if (j.state.tag !== 'done' && j.state.tag !== 'failed') continue;
    finished++;
    lastAt = Math.max(lastAt, j.updatedAt);
  }
  if (finished < ETA_MIN_FINISHED) return null;
  const remaining = jobs.length - finished;
  if (remaining === 0 || lastAt === run.createdAt) return null;
  return Math.round(((lastAt - run.createdAt) / finished) * remaining);
}

function cellViews(run: Run, jobs: readonly JobRow[]): CellView[] {
  return jobs.flatMap((j): CellView[] => {
    if (j.input.kind !== 'cell') return [];
    const base = { cell: j.input.cell, keyword: j.input.keyword, center: j.input.center, yielded: j.yielded };
    const waiting = (): CellView => ({ ...base, state: j.lastOutcome === null ? 'waiting' : 'retrying', outcome: j.lastOutcome });
    switch (j.state.tag) {
      case 'done':
        return [{ ...base, state: 'done', outcome: j.state.outcome }];
      case 'failed':
        return [{ ...base, state: 'failed', outcome: j.state.outcome }];
      case 'leased':
        return [run.status === 'running' ? { ...base, state: 'working', outcome: j.lastOutcome } : waiting()];
      case 'pending':
        return [waiting()];
    }
  });
}

/** The outcome a job is known by: its final one, or the last one seen while it waits to retry. */
function finishedOutcome(j: JobRow): Outcome | null {
  if (j.state.tag === 'done' || j.state.tag === 'failed') return j.state.outcome;
  return j.lastOutcome;
}

function missingCells(jobs: readonly JobRow[]): MissingCell[] {
  return jobs.flatMap((j): MissingCell[] => {
    if (j.input.kind !== 'cell' || j.state.tag === 'done') return [];
    const outcome: Outcome | 'not_visited' = j.state.tag === 'failed' ? j.state.outcome : (j.lastOutcome ?? 'not_visited');
    return [{ cell: j.input.cell, keyword: j.input.keyword, center: j.input.center, outcome }];
  });
}

/** Share of the area covered by planned cells whose every keyword (and every split child) is done. */
function coverage(config: Extract<Run['config'], { kind: 'area' }>, jobs: readonly JobRow[]): number {
  const open = new Set<string>();
  const seen = new Set<string>();
  for (const j of jobs) {
    if (j.input.kind !== 'cell') continue;
    const root = j.input.cell.split('.')[0] ?? j.input.cell;
    seen.add(root);
    if (j.state.tag !== 'done') open.add(root);
  }
  const grid = areaGrid(config.shape, effectiveSpacing(config.spacingKm));
  const done = grid.filter((_, i) => seen.has(String(i)) && !open.has(String(i)));
  if (done.length === 0) return 0;
  const share = areaCoverage(config.shape, done, 100);
  // Overlap can cover every sample while a keyword or split child is still missing.
  if (share === 1 && done.length === grid.length && open.size === 0) return 100;
  return Math.min(99.9, Math.round(share * 1000) / 10);
}

/** Why the run stopped moving: the non-progress outcomes, most frequent first. */
function attention(jobs: readonly JobRow[]): Outcome[] {
  const counts = new Map<Outcome, number>();
  for (const j of jobs) {
    if (j.state.tag === 'done') continue;
    const o = finishedOutcome(j);
    if (o === null || PROGRESS.has(o)) continue;
    counts.set(o, (counts.get(o) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([o]) => o);
}
