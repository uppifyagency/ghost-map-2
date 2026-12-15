// The one place that decides what the panel says about the work, and the one action it offers.
// Every sentence here is read from the snapshot: run status, attention, tallies. Never a panel flag.
import { BLOCKED_OUTCOMES, type Command, type JobKind, type JobTally, type RunKind, type RunView, type Snapshot } from '../contract';
import type { IconName } from './icons';
import type { Sheet } from './state';
import { JOB_UNIT, KIND_NAME, count, plural } from './format';

export type Blocked = (typeof BLOCKED_OUTCOMES)[number];
const isBlocked = (o: string): o is Blocked => (BLOCKED_OUTCOMES as readonly string[]).includes(o);

export type Truth =
  | { readonly tag: 'needs-you'; readonly cause: Blocked }
  | { readonly tag: 'no-network' }
  | { readonly tag: 'working' }
  | { readonly tag: 'paused' }
  /** `retryable` leaves out pages that changed shape: searching them again gives the same answer. */
  | { readonly tag: 'incomplete'; readonly missing: number; readonly retryable: number }
  | { readonly tag: 'finished' }
  | { readonly tag: 'stopped' };

export type Tone = 'live' | 'warn' | 'ok' | 'neutral';

export const TRUTH_LOOK: Readonly<Record<Truth['tag'], { readonly label: string; readonly tone: Tone; readonly rank: number }>> = {
  'needs-you': { label: 'Needs you', tone: 'warn', rank: 0 },
  'no-network': { label: 'No network', tone: 'warn', rank: 1 },
  working: { label: 'Working', tone: 'live', rank: 2 },
  paused: { label: 'Paused', tone: 'neutral', rank: 3 },
  incomplete: { label: 'Finished, incomplete', tone: 'warn', rank: 4 },
  finished: { label: 'Finished', tone: 'ok', rank: 5 },
  stopped: { label: 'Stopped', tone: 'neutral', rank: 5 },
};

export const isLive = (rv: RunView): boolean => rv.run.status === 'running' || rv.run.status === 'paused';

/**
 * The worker pauses a run itself when it is blocked, and fills `attention` for every run that is not
 * running. A pause by the person and a pause by the worker look the same in the contract, so the most
 * frequent reason (`attention[0]`) decides.
 */
export function runTruth(rv: RunView): Truth {
  switch (rv.run.status) {
    case 'done':
      return rv.missingCells.length > 0
        ? { tag: 'incomplete', missing: rv.missingCells.length, retryable: rv.missingCells.filter((m) => m.outcome !== 'parse_error').length }
        : { tag: 'finished' };
    case 'stopped':
      return { tag: 'stopped' };
    case 'running':
      return { tag: 'working' };
    case 'paused': {
      const why = rv.attention[0];
      if (why !== undefined && isBlocked(why)) return { tag: 'needs-you', cause: why };
      return why === 'network' ? { tag: 'no-network' } : { tag: 'paused' };
    }
  }
}

/** What a blocked run asks of the person, in the order they do it. */
export const BLOCKED_TEXT: Readonly<Record<Blocked, { readonly headline: string; readonly todo: string }>> = {
  captcha: {
    headline: 'Google is asking for a CAPTCHA',
    todo: 'Nothing is being searched. Solve the check in the Maps tab, then press Resume.',
  },
  consent: {
    headline: 'Google is showing a consent page',
    todo: 'Nothing is being searched. Accept or close the page in the Maps tab, then press Resume.',
  },
  rate_limited: {
    headline: 'Google is limiting requests',
    todo: 'Nothing is being searched. Wait a few minutes, then press Resume.',
  },
};

export type Tally = JobTally & { readonly total: number; readonly finished: number };

const MAIN_JOB: Readonly<Record<RunKind, JobKind | null>> = {
  manual: null,
  area: 'cell',
  enrich: 'place',
  reviews: 'reviews',
  email: 'site-email',
  restore: 'restore-batch',
};

/** The tally of the jobs that measure a run's progress: searches for an area, sites for email. */
export function mainTally(rv: RunView): { readonly kind: JobKind; readonly tally: Tally } | null {
  const kind = MAIN_JOB[rv.run.config.kind];
  if (kind === null) return null;
  const t = rv.jobs[kind] ?? { pending: 0, leased: 0, done: 0, failed: 0, retryable: 0 };
  return { kind, tally: { ...t, total: t.pending + t.leased + t.done + t.failed, finished: t.done + t.failed } };
}

/** "68 of 111 searches done". Only successes count: a failure is not progress. */
export function progressLine(rv: RunView): string | null {
  const m = mainTally(rv);
  if (m === null) return null;
  const [, many] = JOB_UNIT[m.kind];
  return `${count(m.tally.done)} of ${count(m.tally.total)} ${many} done`;
}

export const runName = (rv: RunView): string => {
  const c = rv.run.config;
  return c.kind === 'area' ? `${KIND_NAME.area} · ${c.label}` : KIND_NAME[c.kind];
};

/** A finished run stays in "Now" this long, then lives in Activity and in "Next". */
export const RECENT_MS = 10 * 60_000;

/** Runs for the "Now" section, most urgent first. */
export function nowRuns(snapshot: Snapshot, now: number): RunView[] {
  return snapshot.runs
    .filter((rv) => isLive(rv) || (rv.run.endedAt !== null && now - rv.run.endedAt < RECENT_MS))
    .map((rv, i) => ({ rv, i, rank: TRUTH_LOOK[runTruth(rv).tag].rank }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.rv);
}

export const isLibraryEmpty = (s: Snapshot): boolean => s.totals.places === 0 && s.totals.reviews === 0 && s.runs.length === 0;

export type Action =
  | { readonly kind: 'command'; readonly command: Command }
  | { readonly kind: 'sheet'; readonly sheet: Sheet }
  | { readonly kind: 'start-area' };

export type Primary = { readonly label: string; readonly icon: IconName; readonly tint: boolean; readonly action: Action };

/** The single primary action of the home page. Tint means "it is your turn". */
export function primaryFor(snapshot: Snapshot, now: number): Primary {
  const runs = nowRuns(snapshot, now);
  const live = runs.filter(isLive);
  const named = (verb: string, rv: RunView): string => (live.length > 1 ? `${verb} ${KIND_NAME[rv.run.config.kind].toLowerCase()}` : verb);
  const top = runs[0];
  if (top !== undefined) {
    const truth = runTruth(top);
    const id = top.run.id;
    switch (truth.tag) {
      case 'needs-you':
        return truth.cause === 'rate_limited'
          ? { label: named('Resume', top), icon: 'play', tint: true, action: { kind: 'command', command: { type: 'resume-run', runId: id } } }
          : { label: 'Open the Maps tab', icon: 'globe', tint: true, action: { kind: 'command', command: { type: 'open-maps-tab' } } };
      case 'paused':
      case 'no-network':
        return { label: named('Resume', top), icon: 'play', tint: true, action: { kind: 'command', command: { type: 'resume-run', runId: id } } };
      case 'working':
        return { label: named('Pause', top), icon: 'pause', tint: false, action: { kind: 'command', command: { type: 'pause-run', runId: id } } };
      case 'incomplete':
        if (truth.retryable === 0) break;
        return {
          label: `Retry ${plural(truth.retryable, 'missing search', 'missing searches')}`,
          icon: 'refresh',
          tint: true,
          action: { kind: 'command', command: { type: 'retry-missing-cells', runId: id } },
        };
      case 'finished':
      case 'stopped':
        break;
    }
  }
  if (isLibraryEmpty(snapshot)) return { label: 'Start area search', icon: 'search', tint: true, action: { kind: 'start-area' } };
  return { label: 'Export', icon: 'download', tint: true, action: { kind: 'sheet', sheet: { kind: 'export' } } };
}

export type NextAction = { readonly id: string; readonly label: string; readonly icon: IconName; readonly action: Action };

/** Follow-up work the library allows, for the "Next" section. Hidden while a run of the same kind is live. */
export function nextActions(snapshot: Snapshot, now: number): NextAction[] {
  const shown = new Set(nowRuns(snapshot, now).map((rv) => rv.run.id));
  const liveKinds = new Set(snapshot.runs.filter(isLive).map((rv) => rv.run.config.kind));
  const t = snapshot.totals;
  const out: NextAction[] = [];
  for (const rv of snapshot.runs) {
    const c = rv.run.config;
    const truth = runTruth(rv);
    if (c.kind !== 'area' || shown.has(rv.run.id) || truth.tag !== 'incomplete' || truth.retryable === 0) continue;
    out.push({
      id: `retry-${rv.run.id}`,
      label: `Retry ${plural(truth.retryable, 'missing search', 'missing searches')} in ${c.label}`,
      icon: 'refresh',
      action: { kind: 'command', command: { type: 'retry-missing-cells', runId: rv.run.id } },
    });
  }
  if (!liveKinds.has('email')) {
    if (t.emailPending > 0) out.push({ id: 'email', label: `Find emails on ${plural(t.emailPending, 'site')}`, icon: 'mail', action: { kind: 'sheet', sheet: { kind: 'email' } } });
    const cardOffersRetry = snapshot.runs.some((rv) => shown.has(rv.run.id) && rv.run.config.kind === 'email' && (rv.jobs['site-email']?.retryable ?? 0) > 0);
    if (t.emailRetryable > 0 && !cardOffersRetry)
      out.push({
        id: 'email-retry',
        label: `Retry ${plural(t.emailRetryable, 'site')} that gave no email`,
        icon: 'refresh',
        action: { kind: 'command', command: { type: 'start-run', config: { kind: 'email', scope: 'retry-failed' } } },
      });
  }
  if (!liveKinds.has('reviews') && t.places > 0) out.push({ id: 'reviews', label: 'Download reviews', icon: 'star', action: { kind: 'sheet', sheet: { kind: 'reviews' } } });
  if (t.places > 0) out.push({ id: 'area', label: 'Search another area', icon: 'hex', action: { kind: 'sheet', sheet: { kind: 'area' } } });
  return out;
}

const SHORT_NAME: Readonly<Record<RunKind, string>> = {
  manual: 'Watching Maps',
  area: 'Area search',
  enrich: 'Updating places',
  reviews: 'Reviews',
  email: 'Emails',
  restore: 'Restoring',
};

/** The overall state for the header, most urgent first. */
export function headerStatus(snapshot: Snapshot): { readonly text: string; readonly tone: Tone } {
  const live = snapshot.runs.filter(isLive);
  if (live.some((rv) => runTruth(rv).tag === 'needs-you')) return { text: 'Needs you', tone: 'warn' };
  const working = live.filter((rv) => runTruth(rv).tag === 'working');
  if (working.length > 1) return { text: `${working.length} runs working`, tone: 'live' };
  const one = working[0];
  if (one !== undefined) return { text: SHORT_NAME[one.run.config.kind], tone: 'live' };
  const first = live[0];
  if (first !== undefined) return { text: TRUTH_LOOK[runTruth(first).tag].label, tone: 'neutral' };
  return { text: snapshot.totals.places > 0 ? plural(snapshot.totals.places, 'place') : 'Ready', tone: 'neutral' };
}

/** Sentences for the live region when a run changes state between two snapshots. */
export function announcements(before: Snapshot | null, after: Snapshot): string[] {
  const prev = new Map((before?.runs ?? []).map((rv) => [rv.run.id, runTruth(rv).tag]));
  const out: string[] = [];
  for (const rv of after.runs) {
    const truth = runTruth(rv);
    const was = prev.get(rv.run.id);
    if (was === truth.tag || (was === undefined && before === null)) continue;
    const detail = truth.tag === 'needs-you' ? ` ${BLOCKED_TEXT[truth.cause].headline}.` : '';
    const label = was === undefined && truth.tag === 'working' ? 'started' : TRUTH_LOOK[truth.tag].label.toLowerCase();
    out.push(`${runName(rv)}: ${label}.${detail}`);
  }
  return out;
}
