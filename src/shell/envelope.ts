// The boundary between chrome.runtime messages and the core: an `unknown` message
// becomes an Envelope here, or a reason it is not one. Nothing past this file
// sees an unchecked message.
import {
  ANNOTATION_LIMITS,
  CONTACT_STATUSES,
  epoch,
  parsePlaceKey,
  runId,
  type AnnotationEdit,
  type PlaceKey,
  type AreaConfig,
  type Command,
  type InsightScope,
  type LibraryFilter,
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
import { ParseFail, arrayOf, branded, nullable, int, isRecord, keyOf, nonEmpty, num, object, oneOf, str, type Parser } from '../export/parse';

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

const areaConfig: Parser<AreaConfig> = (v) => {
  const config = parseRunConfig(v);
  return config.kind === 'area' ? config : fail('expected an area search');
};

const settingsFields = object({
  uiLanguage: oneOf('en', 'it'),
  email: object({ requestsPerMinute: num, concurrency: num, timeoutMs: num }),
  maps: object({ minGapMs: num, concurrency: num, language: keyOf(MAPS_LANGUAGES), country: keyOf(MAPS_COUNTRIES) }),
  reviews: object({ perPlace: num, collectAuthorName: bool }),
});

const filterFields = object({
  area: nullable(id), query: str, source: oneOf('all', 'maps', 'import'),
  email: oneOf('all', 'with', 'without'), phone: bool, website: bool, reviews: bool,
});
const filterTag: Parser<string> = (v) => {
  const s = str(v);
  return s.trim().length > ANNOTATION_LIMITS.tagChars ? fail(`a tag holds up to ${ANNOTATION_LIMITS.tagChars} characters`) : s;
};
/** `contact`, `tag` and `changed` came later: a sender that leaves them out filters on none of them. */
const libraryFilter: Parser<LibraryFilter> = (v) => {
  const fields = filterFields(v);
  if (!isRecord(v)) return fields;
  const { contact, tag, changed } = v;
  return {
    ...fields,
    ...(contact === undefined ? {} : { contact: oneOf('all', 'none', ...CONTACT_STATUSES)(contact) }),
    ...(tag === undefined ? {} : { tag: filterTag(tag) }),
    ...(changed === undefined ? {} : { changed: bool(changed) }),
  };
};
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
  const { firstSeenAt: _f, emailCheckedAt: _e, reviewsGap: _g, ...patch } = parsePlacePatch(v);
  return patch;
};

const placeKeys: Parser<readonly PlaceKey[]> = (v) => {
  const list = arrayOf(branded(parsePlaceKey))(v);
  return list.length === 0 || list.length > ANNOTATION_LIMITS.places ? fail(`expected 1 to ${ANNOTATION_LIMITS.places} places`) : list;
};

const noteText: Parser<string> = (v) => {
  const s = str(v);
  return s.trim().length > ANNOTATION_LIMITS.noteChars ? fail(`a note holds up to ${ANNOTATION_LIMITS.noteChars} characters`) : s;
};

const tagList: Parser<readonly string[]> = (v) => {
  const list = arrayOf(str)(v);
  if (list.length > ANNOTATION_LIMITS.tags) return fail(`up to ${ANNOTATION_LIMITS.tags} tags`);
  return list.some((t) => t.trim().length > ANNOTATION_LIMITS.tagChars) ? fail(`a tag holds up to ${ANNOTATION_LIMITS.tagChars} characters`) : list;
};

/** Only the fields present are parsed; an edit that names none is refused. */
const annotationEdit: Parser<AnnotationEdit> = (v) => {
  if (!isRecord(v)) return fail('expected object');
  const has = (k: string): boolean => Object.hasOwn(v, k);
  if (!['status', 'note', 'tags', 'addTags', 'removeTags'].some(has)) return fail('an edit changes at least one field');
  return {
    ...(has('status') ? { status: nullable(oneOf(...CONTACT_STATUSES))(v['status']) } : {}),
    ...(has('note') ? { note: noteText(v['note']) } : {}),
    ...(has('tags') ? { tags: tagList(v['tags']) } : {}),
    ...(has('addTags') ? { addTags: tagList(v['addTags']) } : {}),
    ...(has('removeTags') ? { removeTags: tagList(v['removeTags']) } : {}),
  };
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
  cleanup: (v) => ({
    type: 'cleanup', olderThanDays: num(v['olderThanDays']), onlyWithEmail: bool(v['onlyWithEmail']),
    ...(v['keepAnnotated'] === undefined ? {} : { keepAnnotated: bool(v['keepAnnotated']) }),
  }),
  'cleanup-preview': (v) => ({ type: 'cleanup-preview', olderThanDays: num(v['olderThanDays']), onlyWithEmail: bool(v['onlyWithEmail']) }),
  annotations: (v) => ({ type: 'annotations', placeKeys: placeKeys(v['placeKeys']) }),
  annotate: (v) => ({ type: 'annotate', placeKeys: placeKeys(v['placeKeys']), edit: annotationEdit(v['edit']) }),
  'auto-backup': (v) => ({ type: 'auto-backup', every: oneOf('off', 'daily', 'weekly')(v['every']) }),
  'auto-backup-claim': () => ({ type: 'auto-backup-claim' }),
  'auto-backup-done': (v) => ({ type: 'auto-backup-done', token: nonEmpty(v['token']), saved: bool(v['saved']) }),
  'delete-all': () => ({ type: 'delete-all' }),
  'factory-reset': () => ({ type: 'factory-reset' }),
  sightings: (v) => ({ type: 'sightings', epoch: parseEpoch(v['epoch']), runId: id(v['runId']), places: arrayOf(sighting)(v['places']) }),
  'queue-search': (v) => ({ type: 'queue-search', config: parseRunConfig(v['config']) }),
  'unqueue-search': (v) => ({ type: 'unqueue-search', id: nonEmpty(v['id']) }),
  'save-search': (v) => ({ type: 'save-search', name: str(v['name']), config: areaConfig(v['config']), replace: bool(v['replace']) }),
  'rename-search': (v) => ({ type: 'rename-search', id: nonEmpty(v['id']), name: str(v['name']) }),
  'delete-search': (v) => ({ type: 'delete-search', id: nonEmpty(v['id']) }),
  'save-csv-columns': (v) => ({ type: 'save-csv-columns', chosen: nullable(arrayOf(str))(v['chosen']) }),
  'place-changes': (v) => ({ type: 'place-changes', placeKey: branded(parsePlaceKey)(v['placeKey']) }),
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
