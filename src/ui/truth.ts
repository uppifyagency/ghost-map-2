// The one place that decides what the panel says about the work, and the one action it offers.
// Every sentence here is read from the snapshot: run status, attention, tallies. Never a panel flag.
import type { UiLanguage } from '../contract';
import { BLOCKED_OUTCOMES, type Command, type JobKind, type JobTally, type RunKind, type RunView, type Snapshot } from '../contract';
import type { IconName } from './icons';
import type { Sheet } from './state';
import { formatFor } from './format';

export type Blocked = (typeof BLOCKED_OUTCOMES)[number];
const isBlocked = (o: string): o is Blocked => (BLOCKED_OUTCOMES as readonly string[]).includes(o);

export type Truth =
  | { readonly tag: 'needs-you'; readonly cause: Blocked }
  | { readonly tag: 'no-network' }
  /** Running, but holding back: the network is down, or Google limits requests. It goes on by itself. */
  | { readonly tag: 'waiting'; readonly cause: 'network' | 'google'; readonly until: number }
  | { readonly tag: 'working' }
  | { readonly tag: 'paused' }
  /** `retryable` leaves out pages that changed shape: searching them again gives the same answer. */
  | { readonly tag: 'incomplete'; readonly missing: number; readonly retryable: number }
  | { readonly tag: 'finished' }
  | { readonly tag: 'stopped' };

export type Tone = 'live' | 'warn' | 'ok' | 'neutral';

export type Tally = JobTally & { readonly total: number; readonly finished: number };
export type Action =
    | { readonly kind: 'command'; readonly command: Command }
    | { readonly kind: 'sheet'; readonly sheet: Sheet }
    | { readonly kind: 'start-area' };
export type Primary = { readonly label: string; readonly icon: IconName; readonly tint: boolean; readonly action: Action };
export type NextAction = { readonly id: string; readonly label: string; readonly icon: IconName; readonly action: Action };

function makeTruth(language: UiLanguage) {
  const { tr, it, count, plural, JOB_UNIT, KIND_NAME, areaLabel } = formatFor(language);
  const TRUTH_LOOK: Readonly<Record<Truth['tag'], { readonly label: string; readonly tone: Tone; readonly rank: number }>> = {
    'needs-you': { label: tr('Needs you'), tone: 'warn', rank: 0 },
    'no-network': { label: tr('No network'), tone: 'warn', rank: 1 },
    waiting: { label: tr('Waiting'), tone: 'warn', rank: 1 },
    working: { label: tr('Working'), tone: 'live', rank: 2 },
    paused: { label: tr('Paused'), tone: 'neutral', rank: 3 },
    incomplete: { label: tr('Finished, incomplete'), tone: 'warn', rank: 4 },
    finished: { label: tr('Finished'), tone: 'ok', rank: 5 },
    stopped: { label: tr('Stopped'), tone: 'neutral', rank: 5 },
  };

  const isLive = (rv: RunView): boolean => rv.run.status === 'running' || rv.run.status === 'paused';

  /**
   * The worker pauses a run itself when it is blocked, and fills `attention` for every run that is not
   * running. A pause by the person and a pause by the worker look the same in the contract, so the most
   * frequent reason (`attention[0]`) decides.
   */
  function runTruth(rv: RunView): Truth {
    switch (rv.run.status) {
      case 'done':
        return rv.missingCells.length > 0
          ? { tag: 'incomplete', missing: rv.missingCells.length, retryable: rv.missingCells.filter((m) => m.outcome !== 'parse_error').length }
          : { tag: 'finished' };
      case 'stopped':
        return { tag: 'stopped' };
      case 'running': {
        const held = rv.held ?? null;
        if (held === null) return { tag: 'working' };
        return { tag: 'waiting', cause: held.outcome === 'network' || held.outcome === 'deadline' ? 'network' : 'google', until: held.until };
      }
      case 'paused': {
        const why = rv.attention[0];
        if (why !== undefined && isBlocked(why)) return { tag: 'needs-you', cause: why };
        return why === 'network' ? { tag: 'no-network' } : { tag: 'paused' };
      }
    }
  }

  /** What a blocked run asks of the person, in the order they do it. */
  const BLOCKED_TEXT: Readonly<Record<Blocked, { readonly headline: string; readonly todo: string }>> = {
    captcha: {
      headline: tr('Google is asking for a CAPTCHA'),
      todo: tr('Nothing is being searched. Solve the check in the Maps tab, then press Resume.'),
    },
    consent: {
      headline: tr('Google is showing a consent page'),
      todo: tr('Nothing is being searched. Accept or close the page in the Maps tab, then press Resume.'),
    },
    rate_limited: {
      headline: tr('Google is limiting requests'),
      todo: tr('Nothing is being searched. Wait a few minutes, then press Resume.'),
    },
  };

  const MAIN_JOB: Readonly<Record<RunKind, JobKind | null>> = {
    manual: null,
    area: 'cell',
    enrich: 'place',
    reviews: 'reviews',
    email: 'site-email',
    restore: 'restore-batch',
  };

  /** The tally of the jobs that measure a run's progress: searches for an area, sites for email. */
  function mainTally(rv: RunView): { readonly kind: JobKind; readonly tally: Tally } | null {
    const kind = MAIN_JOB[rv.run.config.kind];
    if (kind === null) return null;
    const t = rv.jobs[kind] ?? { pending: 0, leased: 0, done: 0, failed: 0, retryable: 0 };
    return { kind, tally: { ...t, total: t.pending + t.leased + t.done + t.failed, finished: t.done + t.failed } };
  }

  /** "68 of 111 searches done". Only successes count: a failure is not progress. */
  function progressLine(rv: RunView): string | null {
    const m = mainTally(rv);
    if (m === null) return null;
    const [, many] = JOB_UNIT[m.kind];
    if (it) return `${many[0]?.toUpperCase()}${many.slice(1)} ${m.kind === 'cell' || m.kind === 'reviews' ? 'completate' : 'completati'}: ${count(m.tally.done)} su ${count(m.tally.total)}`;
    return `${count(m.tally.done)} of ${count(m.tally.total)} ${many} done`;
  }

  const runName = (rv: RunView): string => {
    const c = rv.run.config;
    return c.kind === 'area' ? `${KIND_NAME.area} · ${areaLabel(c)}` : KIND_NAME[c.kind];
  };

  /** A finished run stays in "Now" this long, then lives in Activity and in "Next". */
  const RECENT_MS = 10 * 60_000;

  /** Runs for the "Now" section, most urgent first. */
  function nowRuns(snapshot: Snapshot, now: number): RunView[] {
    return snapshot.runs
      .filter((rv) => isLive(rv) || (rv.run.endedAt !== null && now - rv.run.endedAt < RECENT_MS))
      .map((rv, i) => ({ rv, i, rank: TRUTH_LOOK[runTruth(rv).tag].rank }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((x) => x.rv);
  }

  const isLibraryEmpty = (s: Snapshot): boolean => s.totals.places === 0 && s.totals.reviews === 0 && s.runs.length === 0;

  /** The single primary action of the home page. Tint means "it is your turn". */
  function primaryFor(snapshot: Snapshot, now: number): Primary {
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
            ? { label: named(tr('Resume'), top), icon: 'play', tint: true, action: { kind: 'command', command: { type: 'resume-run', runId: id } } }
            : { label: tr('Open the Maps tab'), icon: 'globe', tint: true, action: { kind: 'command', command: { type: 'open-maps-tab' } } };
        case 'paused':
        case 'no-network':
          return { label: named(tr('Resume'), top), icon: 'play', tint: true, action: { kind: 'command', command: { type: 'resume-run', runId: id } } };
        case 'working':
        case 'waiting':
          return { label: named(tr('Pause'), top), icon: 'pause', tint: false, action: { kind: 'command', command: { type: 'pause-run', runId: id } } };
        case 'incomplete':
          if (truth.retryable === 0) break;
          return {
            label: `${it ? 'Riprova' : 'Retry'} ${plural(truth.missing, 'missing search', 'missing searches')}`,
            icon: 'refresh',
            tint: true,
            action: { kind: 'command', command: { type: 'retry-missing-cells', runId: id } },
          };
        case 'finished':
        case 'stopped':
          break;
      }
    }
    if (isLibraryEmpty(snapshot)) return { label: tr('Start area search'), icon: 'search', tint: true, action: { kind: 'start-area' } };
    return { label: tr('Export'), icon: 'download', tint: true, action: { kind: 'sheet', sheet: { kind: 'export' } } };
  }

  /** Follow-up work the library allows, for the "Next" section. Hidden while a run of the same kind is live. */
  function nextActions(snapshot: Snapshot, now: number): NextAction[] {
    const shown = new Set(nowRuns(snapshot, now).map((rv) => rv.run.id));
    const liveKinds = new Set(snapshot.runs.filter(isLive).map((rv) => rv.run.config.kind));
    const t = snapshot.totals;
    const out: NextAction[] = [];
    for (const rv of snapshot.runs) {
      const c = rv.run.config;
      const truth = runTruth(rv);
      if (c.kind !== 'area' || liveKinds.has('area')) continue;
      if (truth.tag !== 'stopped' && (truth.tag !== 'incomplete' || shown.has(rv.run.id))) continue;
      if (!rv.missingCells.some(cell => cell.outcome !== 'parse_error')) continue;
      out.push({
        id: `retry-${rv.run.id}`,
        label: `${it ? 'Riprova' : 'Retry'} ${plural(rv.missingCells.length, 'missing search', 'missing searches')}${it ? ' · ' : ' in '}${areaLabel(c)}`,
        icon: 'refresh',
        action: { kind: 'command', command: { type: 'retry-missing-cells', runId: rv.run.id } },
      });
    }
    if (!liveKinds.has('email')) {
      if (t.emailPending > 0) out.push({ id: 'email', label: `${it ? 'Cerca email su' : 'Find emails on'} ${plural(t.emailPending, 'site')}`, icon: 'mail', action: { kind: 'sheet', sheet: { kind: 'email' } } });
      const cardOffersRetry = snapshot.runs.some((rv) => shown.has(rv.run.id) && rv.run.config.kind === 'email' && (rv.jobs['site-email']?.retryable ?? 0) > 0);
      if (t.emailRetryable > 0 && !cardOffersRetry)
        out.push({
          id: 'email-retry',
          label: `${it ? 'Ricontrolla' : 'Retry'} ${plural(t.emailRetryable, 'site')} ${it ? 'senza email' : 'that gave no email'}`,
          icon: 'refresh',
          action: { kind: 'command', command: { type: 'start-run', config: { kind: 'email', scope: 'retry-failed' } } },
        });
    }
    if (!liveKinds.has('reviews') && t.places > 0) out.push({ id: 'reviews', label: tr('Download reviews'), icon: 'star', action: { kind: 'sheet', sheet: { kind: 'reviews' } } });
    if (t.places > 0) out.push({ id: 'area', label: tr('Search another area'), icon: 'hex', action: { kind: 'sheet', sheet: { kind: 'area' } } });
    return out;
  }

  const SHORT_NAME: Readonly<Record<RunKind, string>> = {
    manual: it ? 'Monitoraggio' : tr('Watching Maps'),
    area: tr('Area search'),
    enrich: tr('Updating places'),
    reviews: tr('Reviews'),
    email: tr('Emails'),
    restore: tr('Restoring'),
  };

  /** The overall state for the header, most urgent first. */
  function headerStatus(snapshot: Snapshot): { readonly text: string; readonly tone: Tone } {
    const live = snapshot.runs.filter(isLive);
    if (live.some((rv) => runTruth(rv).tag === 'needs-you')) return { text: tr('Needs you'), tone: 'warn' };
    const working = live.filter((rv) => runTruth(rv).tag === 'working');
    if (working.length > 1) return { text: `${working.length} ${it ? 'attività in corso' : 'runs working'}`, tone: 'live' };
    const one = working[0];
    if (one !== undefined) return { text: SHORT_NAME[one.run.config.kind], tone: 'live' };
    const first = live[0];
    if (first !== undefined) return { text: TRUTH_LOOK[runTruth(first).tag].label, tone: 'neutral' };
    return { text: snapshot.totals.places > 0 ? plural(snapshot.totals.places, 'place') : tr('Ready'), tone: 'neutral' };
  }

  /** Sentences for the live region when a run changes state between two snapshots. */
  function announcements(before: Snapshot | null, after: Snapshot): string[] {
    const prev = new Map((before?.runs ?? []).map((rv) => [rv.run.id, runTruth(rv).tag]));
    const out: string[] = [];
    for (const rv of after.runs) {
      const truth = runTruth(rv);
      const was = prev.get(rv.run.id);
      if (was === truth.tag || (was === undefined && before === null)) continue;
      const detail = truth.tag === 'needs-you' ? ` ${BLOCKED_TEXT[truth.cause].headline}.` : '';
      const label = was === undefined && truth.tag === 'working' ? tr('started') : TRUTH_LOOK[truth.tag].label.toLowerCase();
      out.push(`${runName(rv)}: ${label}.${detail}`);
    }
    return out;
  }

  return { TRUTH_LOOK, BLOCKED_TEXT, isLive, runTruth, mainTally, progressLine, runName, RECENT_MS, nowRuns, isLibraryEmpty, primaryFor, nextActions, headerStatus, announcements };
}

const variants = { en: makeTruth('en'), it: makeTruth('it') };
export const truthFor = (language: UiLanguage) => variants[language];
export const { TRUTH_LOOK, BLOCKED_TEXT, isLive, runTruth, mainTally, progressLine, runName, RECENT_MS, nowRuns, isLibraryEmpty, primaryFor, nextActions, headerStatus, announcements } = variants.en;

/** Older snapshots can report full geometric coverage with missing searches. */
export function displayedCoverage(rv: RunView): number {
  const pct = rv.coveragePct ?? 0;
  return rv.missingCells.length > 0 ? Math.min(99.9, pct) : pct;
}

export function saturatedLeaves(rv: RunView): number {
  const parents = new Set<string>();
  for (const c of rv.cells) {
    const dot = c.cell.lastIndexOf('.');
    if (dot >= 0) parents.add(c.cell.slice(0, dot) + ':' + c.keyword);
  }
  return rv.cells.filter(c => c.state === 'done' && c.outcome === 'saturated' && !parents.has(c.cell + ':' + c.keyword)).length;
}
