// The boundary between chrome.runtime messages and the core: an `unknown` message
// becomes an Envelope here, or a reason it is not one. Nothing past this file
// sees an unchecked message.
import {
  epoch,
  parsePlaceKey,
  runId,
  type Command,
  type InsightScope,
  type Envelope,
  type Epoch,
  type ExportFormat,
  type PlacePatch,
  type RunConfig,
  MAPS_COUNTRIES,
  MAPS_LANGUAGES,
  type Settings,
} from '../contract';
import { parseAreaShape, parsePlacePatch } from '../export/backup';
import { ParseFail, arrayOf, nullable, int, isRecord, keyOf, nonEmpty, num, object, oneOf, str, type Parser } from '../export/parse';

const fail = (what: string): never => {
  throw new ParseFail(what);
};

const bool: Parser<boolean> = (v) => (typeof v === 'boolean' ? v : fail('expected boolean'));
const id = (v: unknown) => runId(nonEmpty(v));
const parseEpoch: Parser<Epoch> = (v) => {
  const n = int(v);
  return epoch(n);
};
const latLon = object({ lat: num, lon: num });

const keywords: Parser<readonly [string, ...string[]]> = (v) => {
  const list = arrayOf(str)(v);
  const [first, ...rest] = list;
  return first === undefined ? fail('expected at least one keyword') : [first, ...rest];
};

const parseRunConfig: Parser<RunConfig> = (v) => {
  if (!isRecord(v)) return fail('expected object');
  switch (v['kind']) {
    case 'manual':
      return { kind: 'manual' };
    case 'area': {
      const a = object({ label: str, shape: parseAreaShape, spacingKm: num, keywords })(v);
      return { kind: 'area', ...a };
    }
    case 'enrich':
      return { kind: 'enrich', scope: oneOf('missing-phone-or-website', 'refresh')(v['scope']) };
    case 'reviews':
      return { kind: 'reviews', perPlace: int(v['perPlace']), scope: oneOf('all', 'without-reviews', 'history')(v['scope']) };
    case 'email':
      return { kind: 'email', scope: oneOf('pending', 'retry-failed', 'recheck')(v['scope']) };
    case 'restore':
      return { kind: 'restore', fileName: str(v['fileName']), declaredRows: int(v['declaredRows']) };
    default:
      return fail('unknown run kind');
  }
};

const settingsFields = object({
  uiLanguage: oneOf('en', 'it'),
  email: object({ requestsPerMinute: num, concurrency: num, timeoutMs: num }),
  maps: object({ minGapMs: num, concurrency: num, language: keyOf(MAPS_LANGUAGES), country: keyOf(MAPS_COUNTRIES) }),
  reviews: object({ perPlace: num, collectAuthorName: bool }),
});

const libraryFilter = object({
  area: nullable(id), query: str, source: oneOf('all', 'maps', 'import'),
  email: oneOf('all', 'with', 'without'), phone: bool, website: bool, reviews: bool,
});
const insightScope: Parser<InsightScope> = (v) => {
  if (!isRecord(v)) return fail('expected a scope');
  if (v['tag'] === 'library') return { tag: 'library', filter: libraryFilter(v['filter']) };
  const placeKey = v['tag'] === 'place' ? parsePlaceKey(v['placeKey']) : null;
  return placeKey === null ? fail('expected a place key or a library filter') : { tag: 'place', placeKey };
};
const parseSettings: Parser<Settings> = (v) =>
  settingsFields(isRecord(v) && !Object.hasOwn(v, 'uiLanguage') ? { ...v, uiLanguage: 'en' } : v);

const FORMATS = ['places-csv', 'emails-md', 'places-json', 'reviews-csv', 'reviews-jsonl', 'failed-csv', 'backup-jsonl'] as const satisfies readonly ExportFormat[];

/** A sighting may not carry the times only a restore sets. */
const sighting: Parser<PlacePatch> = (v) => {
  const { firstSeenAt: _f, emailCheckedAt: _e, ...patch } = parsePlacePatch(v);
  return patch;
};

/** One parser per Command type. The mapped type makes a missing command a compile error. */
const COMMANDS: { readonly [T in Command['type']]: (v: Record<string, unknown>) => Extract<Command, { type: T }> } = {
  snapshot: () => ({ type: 'snapshot' }),
  'start-run': (v) => ({ type: 'start-run', config: parseRunConfig(v['config']) }),
  'pause-run': (v) => ({ type: 'pause-run', runId: id(v['runId']) }),
  'resume-run': (v) => ({ type: 'resume-run', runId: id(v['runId']) }),
  'stop-run': (v) => ({ type: 'stop-run', runId: id(v['runId']) }),
  'retry-missing-cells': (v) => ({ type: 'retry-missing-cells', runId: id(v['runId']) }),
  'open-maps-tab': () => ({ type: 'open-maps-tab' }),
  'read-map-view': () => ({ type: 'read-map-view' }),
  'watch-state': () => ({ type: 'watch-state' }),
  geocode: (v) => ({ type: 'geocode', query: str(v['query']) }),
  'import-websites': (v) => ({ type: 'import-websites', fileName: str(v['fileName']), hosts: arrayOf(str)(v['hosts']) }),
  library: (v) => ({ type: 'library', filter: libraryFilter(v['filter']), page: int(v['page']) }),
  export: (v) => ({
    type: 'export', format: oneOf(...FORMATS)(v['format']),
    ...(v['filter'] === undefined ? {} : { filter: libraryFilter(v['filter']) }),
  }),
  'review-insights': (v) => ({ type: 'review-insights', scope: insightScope(v['scope']) }),
  'restore-backup': (v) => ({ type: 'restore-backup', fileName: str(v['fileName']), text: str(v['text']) }),
  'save-settings': (v) => ({ type: 'save-settings', settings: parseSettings(v['settings']) }),
  cleanup: (v) => ({ type: 'cleanup', olderThanDays: num(v['olderThanDays']), onlyWithEmail: bool(v['onlyWithEmail']) }),
  'delete-all': () => ({ type: 'delete-all' }),
  'factory-reset': () => ({ type: 'factory-reset' }),
  sightings: (v) => ({ type: 'sightings', epoch: parseEpoch(v['epoch']), runId: id(v['runId']), places: arrayOf(sighting)(v['places']) }),
};

const isCommandType = (t: unknown): t is Command['type'] => typeof t === 'string' && Object.hasOwn(COMMANDS, t);

function parseCommand<T extends Command['type']>(type: T, v: Record<string, unknown>): Command {
  const parse: (v: Record<string, unknown>) => Command = COMMANDS[type];
  return parse(v);
}

export type Parsed = { readonly ok: true; readonly envelope: Envelope } | { readonly ok: false; readonly message: string };

export function parseEnvelope(raw: unknown): Parsed {
  if (!isRecord(raw) || raw['gm2'] !== 1) return { ok: false, message: 'not a Ghost Map 2 envelope' };
  const c = raw['command'];
  if (!isRecord(c) || !isCommandType(c['type'])) return { ok: false, message: 'unknown command' };
  try {
    return { ok: true, envelope: { gm2: 1, command: parseCommand(c['type'], c) } };
  } catch (e) {
    if (e instanceof ParseFail || e instanceof RangeError) return { ok: false, message: `bad ${c['type']}: ${e.message}` };
    throw e;
  }
}

// ---- senders ----------------------------------------------------------------

/** What the content script on Maps may ask. Everything else is for the extension's own pages. */
const CONTENT_SCRIPT_COMMANDS: ReadonlySet<Command['type']> = new Set<Command['type']>(['watch-state', 'sightings']);

export type Sender = { readonly id?: string | undefined; readonly url?: string | undefined; readonly tab?: unknown };

/** Null when this sender may send this command, otherwise why not. */
export function senderRefusal(sender: Sender, command: Command, extensionId: string): string | null {
  if (sender.id !== extensionId) return 'message from another extension';
  const url = parseUrl(sender.url);
  if (url === null) return 'sender without a url';
  if (url.protocol === 'chrome-extension:' && url.host === extensionId) return null;
  const onMaps = url.protocol === 'https:' && url.hostname === 'www.google.com' && url.pathname.startsWith('/maps');
  if (!onMaps || sender.tab === undefined) return 'sender is not an extension page or the Maps content script';
  return CONTENT_SCRIPT_COMMANDS.has(command.type) ? null : `the content script may not send ${command.type}`;
}

function parseUrl(s: string | undefined): URL | null {
  if (s === undefined) return null;
  try {
    return new URL(s);
  } catch {
    return null;
  }
}
