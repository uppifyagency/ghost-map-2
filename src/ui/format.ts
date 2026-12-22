// How numbers, times and outcomes read in the panel. Pure, so the tests and every view agree.
import type { JobKind, Outcome, RunConfig, RunKind, RunView, UiLanguage } from '../contract';
import { translator, useLanguage } from './i18n';

const units = new Map<string, readonly [string, string]>([
  ['match', ['risultato', 'risultati']],
  ['place', ['luogo', 'luoghi']], ['business', ['attività', 'attività']], ['site', ['sito', 'siti']],
  ['website', ['sito web', 'siti web']], ['line', ['riga', 'righe']], ['row', ['riga', 'righe']],
  ['email', ['email', 'email']], ['review', ['recensione', 'recensioni']], ['page', ['pagina', 'pagine']],
  ['search', ['ricerca', 'ricerche']], ['missing search', ['ricerca mancante', 'ricerche mancanti']],
]);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type ActiveJob = RunView['active'][number];

function makeFormat(language: UiLanguage) {
  const tr = translator(language);
  const it = language === 'it';
  const areaLabel = (c: Extract<RunConfig, { kind: 'area' }>): string =>
    it && c.shape.kind === 'rect' ? c.label.replace(/^Map view (?=-?\d)/, 'Vista mappa ') : c.label;
  const locale = it ? 'it-IT' : 'en-US';
  const date = (ms: number) => new Date(ms).toLocaleString(locale);
  const coordinates = (lat: number | null, lon: number | null, digits?: number) => {
    if (lat === null || lon === null) return null;
    const decimal = (n: number) => (digits === undefined ? String(n) : n.toFixed(digits)).replace('.', it ? ',' : '.');
    return [decimal(lat), decimal(lon)].join(it ? ' · ' : ', ');
  };
  const nextPage = it ? 'Avanti' : 'Next';
  const count = (n: number): string => n.toLocaleString(locale);

  /** Whole percent of `part` in `whole`, 0 when there is no whole. */
  const percent = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 100) : 0);

  const plural = (n: number, one: string, many: string = `${one}s`): string => {
    const pair = it ? units.get(one) : undefined;
    return `${count(n)} ${n === 1 ? pair?.[0] ?? one : pair?.[1] ?? many}`;
  };

  function bytes(b: number): string {
    if (b < 1_000) return `${b} B`;
    if (b < 1_000_000) return `${(b / 1_000).toFixed(0)} KB`;
    if (b < 1_000_000_000) return `${(b / 1_000_000).toFixed(1).replace('.', it ? ',' : '.')} MB`;
    return `${(b / 1_000_000_000).toFixed(1).replace('.', it ? ',' : '.')} GB`;
  }

  /** A duration as people say it: "38 min", "1 h 10 min", "less than a minute". */
  function duration(ms: number): string {
    if (ms < MINUTE) return tr('less than a minute');
    const minutes = Math.round(ms / MINUTE);
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
  }

  /** The ETA line. Always says it is an estimate, because the worker only extrapolates the pace so far. */
  function eta(ms: number | null): string | null {
    if (ms === null) return null;
    return it ? `Tempo residuo stimato: ${duration(ms)}` : `about ${duration(ms)} left (estimate)`;
  }

  /** Short age for a time column: "now", "4 min", "2 h", "Dec 12". */
  function age(at: number, now: number): string {
    const d = Math.max(0, now - at);
    if (d < MINUTE) return tr('now');
    if (d < HOUR) return `${Math.floor(d / MINUTE)} min`;
    if (d < DAY) return `${Math.floor(d / HOUR)} h`;
    return new Date(at).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  }

  /** Age in a sentence: "just now", "4 min ago". */
  function ago(at: number, now: number): string {
    const d = Math.max(0, now - at);
    if (d < MINUTE) return tr('just now');
    if (it) return d < DAY ? `${age(at, now)} fa` : `il ${age(at, now)}`;
    return d < DAY ? `${age(at, now)} ago` : `on ${age(at, now)}`;
  }

  /** The ledger still supplies preformatted subjects for failures and legacy snapshots. */
  function jobLabel(kind: JobKind, subject: string): string {
    if (!it) return subject;
    if (kind === 'cell') return subject.replace(/ @ cell ([\d.]+)$/, ' · cella $1');
    if (kind === 'restore-batch') return subject.replace(/^(\d+) places, (\d+) reviews$/, (_, places: string, reviews: string) =>
      `${plural(Number(places), 'place')}, ${plural(Number(reviews), 'review')}`);
    return subject;
  }

  function activeLabel(a: ActiveJob): string {
    const d = a.detail;
    if (d === undefined) return /^(cid|import):/.test(a.subject) ? UNNAMED : jobLabel(a.kind, a.subject);
    switch (d.kind) {
      case 'cell':
        return `${it ? 'Cella' : 'Cell'} ${d.cell} · ${d.keyword}`;
      case 'place':
      case 'reviews':
        return named(d.title) ?? UNNAMED;
      case 'site-email':
        return d.host;
      case 'restore-batch':
        return `${plural(d.places, 'place')}, ${plural(d.reviews, 'review')}`;
    }
  }

  const UNNAMED = tr('A business not named yet');
  const named = (t: string | null): string | null => (t === null || t.trim() === '' ? null : t.trim());

  /** A page of search results saved: the count first, so it does not read as one business with that many places. */
  function placesFoundLine(title: string, n: number): string {
    if (it) return n > 1 ? `${count(n)} luoghi salvati, tra cui ${title}` : `${title}: salvataggio completato`;
    return n > 1 ? `${count(n)} places saved, including ${title}` : `${title}: saved`;
  }

  const OUTCOME_TEXT: Readonly<Record<Outcome | 'not_visited', string>> = {
    ok: 'OK',
    empty: tr('No results'),
    saturated: tr('Hit the list cap'),
    consent: tr('Consent page'),
    rate_limited: tr('Rate limited'),
    captcha: 'CAPTCHA',
    html: tr('Unexpected page'),
    parse_error: tr('Page changed shape'),
    network: tr('Network error'),
    deadline: tr('Timed out'),
    breaker_open: tr('Site paused after errors'),
    forbidden: tr('Site refused'),
    not_found: tr('Not found'),
    not_visited: tr('Not visited'),
  };

  const KIND_NAME: Readonly<Record<RunKind, string>> = {
    manual: tr('Watching Maps'),
    area: tr('Area search'),
    enrich: it ? 'Dettagli Maps' : 'Maps details',
    reviews: tr('Reviews download'),
    email: tr('Email search'),
    restore: tr('Restore backup'),
  };

  /** What one job of a run is called, singular and plural. */
  const JOB_UNIT: Readonly<Record<JobKind, readonly [string, string]>> = it ? {
    cell: ['ricerca', 'ricerche'], place: ['luogo', 'luoghi'], reviews: ['attività', 'attività'],
    'site-email': ['sito', 'siti'], 'restore-batch': ['lotto', 'lotti'],
  } : {
    cell: ['search', 'searches'],
    place: ['place', 'places'],
    reviews: ['business', 'businesses'],
    'site-email': ['site', 'sites'],
    'restore-batch': ['batch', 'batches'],
  };

  /** What a run saves, singular and plural. */
  const YIELD_UNIT: Readonly<Record<RunKind, readonly [string, string]>> = it ? {
    manual: ['luogo', 'Luoghi salvati'], area: ['luogo', 'Luoghi salvati'], enrich: ['luogo', 'Luoghi aggiornati'],
    reviews: ['recensione', 'Recensioni salvate'], email: ['email', 'Email salvate'], restore: ['riga', 'Righe salvate'],
  } : {
    manual: ['place', 'places'],
    area: ['place', 'places'],
    enrich: ['place updated', 'places updated'],
    reviews: ['review', 'reviews'],
    email: ['email', 'emails'],
    restore: ['row', 'rows'],
  };

  return { tr, it, date, coordinates, nextPage, areaLabel, count, percent, plural, bytes, duration, eta, age, ago, jobLabel, activeLabel, placesFoundLine, OUTCOME_TEXT, KIND_NAME, JOB_UNIT, YIELD_UNIT };
}

const variants = { en: makeFormat('en'), it: makeFormat('it') };
export const formatFor = (language: UiLanguage) => variants[language];
export const { tr, it, areaLabel, count, percent, plural, bytes, duration, eta, age, ago, jobLabel, activeLabel, placesFoundLine, OUTCOME_TEXT, KIND_NAME, JOB_UNIT, YIELD_UNIT } = variants.en;
export const useFormat = () => formatFor(useLanguage());

/** The backup's header declares more rows than the file held whole. */
export function missingText(lang: UiLanguage, missingRows: number, declaredRows: number): string {
  const { count } = formatFor(lang);
  return lang === 'it'
    ? `File incompleto: mancano ${count(missingRows)} righe su ${count(declaredRows)} dichiarate. Le altre sono ripristinate.`
    : `Incomplete file: ${count(missingRows)} of the ${count(declaredRows)} rows it declares are missing or damaged. The others are restored.`;
}
