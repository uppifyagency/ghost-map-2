// How numbers, times and outcomes read in the panel. Pure, so the tests and every view agree.
import type { JobKind, Outcome, RunKind, RunView } from '../contract';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const count = (n: number): string => n.toLocaleString('en-US');

/** Whole percent of `part` in `whole`, 0 when there is no whole. */
export const percent = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export const plural = (n: number, one: string, many: string = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

export function bytes(b: number): string {
  if (b < 1_000) return `${b} B`;
  if (b < 1_000_000) return `${(b / 1_000).toFixed(0)} KB`;
  if (b < 1_000_000_000) return `${(b / 1_000_000).toFixed(1)} MB`;
  return `${(b / 1_000_000_000).toFixed(1)} GB`;
}

/** A duration as people say it: "38 min", "1 h 10 min", "less than a minute". */
export function duration(ms: number): string {
  if (ms < MINUTE) return 'less than a minute';
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** The ETA line. Always says it is an estimate, because the worker only extrapolates the pace so far. */
export function eta(ms: number | null): string | null {
  if (ms === null) return null;
  return `about ${duration(ms)} left (estimate)`;
}

/** Short age for a time column: "now", "4 min", "2 h", "Dec 12". */
export function age(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE) return 'now';
  if (d < HOUR) return `${Math.floor(d / MINUTE)} min`;
  if (d < DAY) return `${Math.floor(d / HOUR)} h`;
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Age in a sentence: "just now", "4 min ago". */
export function ago(at: number, now: number): string {
  const d = Math.max(0, now - at);
  if (d < MINUTE) return 'just now';
  return d < DAY ? `${age(at, now)} ago` : `on ${age(at, now)}`;
}

/** A job in flight, as the snapshot sends it. */
export type ActiveJob = RunView['active'][number];

/**
 * How the "Working on" list names a job: "Cell 4.2 · idraulico" for a search, the business for a place or its
 * reviews, the domain for an email check, the size for a restore batch. A place key (`cid:...`, `import:...`) is
 * never shown: a business with no name yet reads as "A business not named yet".
 */
export function activeLabel(a: ActiveJob): string {
  const d = a.detail;
  if (d === undefined) return /^(cid|import):/.test(a.subject) ? UNNAMED : a.subject;
  switch (d.kind) {
    case 'cell':
      return `Cell ${d.cell} · ${d.keyword}`;
    case 'place':
    case 'reviews':
      return named(d.title) ?? UNNAMED;
    case 'site-email':
      return d.host;
    case 'restore-batch':
      return `${plural(d.places, 'place')}, ${plural(d.reviews, 'review')}`;
  }
}

const UNNAMED = 'A business not named yet';
const named = (t: string | null): string | null => (t === null || t.trim() === '' ? null : t.trim());

/** A page of search results saved: the count first, so it does not read as one business with that many places. */
export function placesFoundLine(title: string, n: number): string {
  return n > 1 ? `${count(n)} places saved, including ${title}` : `${title}: saved`;
}

export const OUTCOME_TEXT: Readonly<Record<Outcome | 'not_visited', string>> = {
  ok: 'OK',
  empty: 'No results',
  saturated: 'Hit the list cap',
  consent: 'Consent page',
  rate_limited: 'Rate limited',
  captcha: 'CAPTCHA',
  html: 'Unexpected page',
  parse_error: 'Page changed shape',
  network: 'Network error',
  deadline: 'Timed out',
  breaker_open: 'Site paused after errors',
  forbidden: 'Site refused',
  not_found: 'Not found',
  not_visited: 'Not visited',
};

export const KIND_NAME: Readonly<Record<RunKind, string>> = {
  manual: 'Watching Maps',
  area: 'Area search',
  enrich: 'Phone and website',
  reviews: 'Reviews download',
  email: 'Email search',
  restore: 'Restore backup',
};

/** What one job of a run is called, singular and plural. */
export const JOB_UNIT: Readonly<Record<JobKind, readonly [string, string]>> = {
  cell: ['search', 'searches'],
  place: ['place', 'places'],
  reviews: ['business', 'businesses'],
  'site-email': ['site', 'sites'],
  'restore-batch': ['batch', 'batches'],
};

/** What a run saves, singular and plural. */
export const YIELD_UNIT: Readonly<Record<RunKind, readonly [string, string]>> = {
  manual: ['place', 'places'],
  area: ['place', 'places'],
  enrich: ['place updated', 'places updated'],
  reviews: ['review', 'reviews'],
  email: ['email', 'emails'],
  restore: ['row', 'rows'],
};
