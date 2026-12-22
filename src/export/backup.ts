// Backup file (JSON Lines) and its reader.
//
//   line 1   { format, formatVersion, createdAt, places, reviews, annotations }
//   line 2…  { type: 'place', place }, { type: 'review', review }, { type: 'annotation', annotation }
//            or { type: 'change', change }, epoch left out
//
// One record per line: a damaged line costs that record, not the file.
//
// Hand-written rows (0.3) are a new kind of line in format version 1, and the header counts them
// apart. A reader from before 0.3 restores the places and reviews of such a file, finds nothing
// missing, and skips the annotation lines without saying so: it rejects a line of unknown type.
// This reader counts and names the rows and fields it does not know instead.
//
// History rows (0.3, entry 10) follow the same rule: `change` lines, counted apart in the header.
// A reader that only knows annotations declares them as skipped and restores everything else.
import { sourceUrl } from '../email/contacts';
import { parseFeatureId, parsePlaceKey, reviewId, runId } from '../contract/ids';
import { CONTACT_STATUSES, type Annotation, type BackupSkipped } from '../contract/annotations';
import { TRACKED_FIELDS, type PlaceChange } from '../contract/changes';
import type { AreaShape, LatLon, Place, PlaceFields, PlacePatch, Review, ReviewDraft, SearchStamp } from '../contract/model';
import type { BackupContent, BackupReader } from '../contract/ports';
import type { CommandError } from '../contract/protocol';
import {
  ParseFail,
  type Parser,
  arrayOf,
  branded,
  int,
  isRecord,
  nonEmpty,
  nullable,
  num,
  object,
  oneOf,
  str,
} from './parse';

export const BACKUP_FORMAT = 'ghost-map-2-backup';
export const BACKUP_FORMAT_VERSION = 1;
const LEGACY_FORMAT = 'ghost-map-pro-archive';

export class BackupError extends Error implements CommandError {
  readonly code: CommandError['code'] = 'invalid';
}

export function backupText(
  places: readonly Place[], reviews: readonly Review[], now: number, annotations: readonly Annotation[] = [], changes: readonly PlaceChange[] = [],
): string {
  const header = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: new Date(now).toISOString(),
    places: places.length,
    reviews: reviews.length,
    annotations: annotations.length,
    ...(changes.length > 0 ? { changes: changes.length } : {}),
  };
  const lines = [
    JSON.stringify(header),
    ...places.map(({ epoch: _epoch, ...place }) => JSON.stringify({ type: 'place', place })),
    ...reviews.map(({ epoch: _epoch, ...review }) => JSON.stringify({ type: 'review', review })),
    ...annotations.map((annotation) => JSON.stringify({ type: 'annotation', annotation })),
    ...changes.map((change) => JSON.stringify({ type: 'change', change })),
  ];
  return `${lines.join('\n')}\n`;
}

// ---- Parsers ----------------------------------------------------------------

const optStr = nullable(str);
const optNum = nullable(num);
const strList = nullable(arrayOf(str));

const FIELD_PARSERS: { readonly [K in keyof PlaceFields]: Parser<PlaceFields[K]> } = {
  title: optStr,
  category: optStr,
  phone: optStr,
  website: optStr,
  websiteDomain: optStr,
  address: optStr,
  addressFormatted: optStr,
  postcode: optStr,
  city: optStr,
  province: optStr,
  countryCode: optStr,
  timezone: optStr,
  adminRegions: strList,
  latitude: optNum,
  longitude: optNum,
  rating: optNum,
  reviewCount: optNum,
  reviewDistribution: nullable(object({ '1': num, '2': num, '3': num, '4': num, '5': num })),
  reviewThemes: nullable(arrayOf(object({ label: str, count: num }))),
  reviewSnippet: optStr,
  openingHours: optStr,
  hoursWeekly: nullable(arrayOf(object({ day: str, hours: str }))),
  openStatusShort: optStr,
  openStatusFull: optStr,
  description: optStr,
  claimStatus: optStr,
  lastUpdatedByOwner: optStr,
  googleMapsUrl: optStr,
  placeId: optStr,
  featureId: nullable(branded(parseFeatureId)),
  knowledgeGraphId: optStr,
  categoryNames: strList,
  categoryCodes: strList,
  searchResultType: optStr,
  priceRange: optStr,
  priceHistogram: nullable(arrayOf(object({ bucket: str, reviewCount: optNum, ratio: num }))),
  reservationUrl: optStr,
  reservationDomain: optStr,
  primaryPhotoUrl: optStr,
  ownerName: optStr,
  ownerId: optStr,
  ownerPhotoUrl: optStr,
  serviceOptions: nullable(arrayOf(object({ category: str, name: str }))),
  emails: strList,
  pec: strList,
  social: nullable(object({ facebook: optStr, instagram: optStr, twitter: optStr, linkedin: optStr })),
  partitaIva: optStr,
  codiceFiscale: optStr,
};

const parseLatLon: Parser<LatLon> = object({ lat: num, lon: num });

/** The shape of an area run or stamp. Shared with the message boundary. */
export const parseAreaShape: Parser<AreaShape> = (v) => {
  if (!isRecord(v)) throw new ParseFail('expected object');
  switch (v['kind']) {
    case 'circle':
      return { kind: 'circle', ...object({ center: parseLatLon, radiusKm: num })(v) };
    case 'rect':
      return { kind: 'rect', bounds: object({ south: num, west: num, north: num, east: num })(v['bounds']) };
    default:
      throw new ParseFail('unknown area shape');
  }
};

/** A stamp as written now, `{runId, shape}`, or as written before shapes, `{runId, center, radiusKm}`, which was a circle. */
const parseStamp: Parser<SearchStamp> = (v) => {
  if (!isRecord(v)) throw new ParseFail('expected object');
  const id = runId(nonEmpty(v['runId']));
  if (Object.hasOwn(v, 'shape')) return { runId: id, shape: parseAreaShape(v['shape']) };
  return { runId: id, shape: { kind: 'circle', ...object({ center: parseLatLon, radiusKm: num })(v) } };
};
const parseContacts = arrayOf(object({
  address: (v) => {
    const address = str(v).trim().toLowerCase();
    if (!/^[^@,;\s]+@[^@,;\s]+$/.test(address)) throw new ParseFail('invalid contact address');
    return address;
  },
  kind: oneOf('generic', 'likely_personal', 'pec', 'uncertain'),
  sourceUrl: nullable(branded((v) => sourceUrl(str(v)))),
}));
const parseEmailStatus = oneOf('none', 'found', 'no_email', 'error', 'blocked');
const parseSource = oneOf('maps', 'import');

/** Fields absent from the line stay absent from the patch, so a restore never blanks a known value. */
export function parsePlacePatch(v: unknown): PlacePatch {
  if (!isRecord(v)) throw new ParseFail('expected object');
  const fields: Record<string, unknown> = {};
  for (const [k, parse] of Object.entries(FIELD_PARSERS)) {
    if (Object.hasOwn(v, k)) fields[k] = parse(v[k]);
  }
  const stamp = v['stamp'] === undefined || v['stamp'] === null ? null : parseStamp(v['stamp']);
  const emailStatus = v['emailStatus'] === undefined ? null : parseEmailStatus(v['emailStatus']);
  const firstSeenAt = optionalTime(v['firstSeenAt']);
  const emailCheckedAt = optionalTime(v['emailCheckedAt']);
  const reviewsGap = v['reviewsGap'] === true;
  return {
    ...(fields as Partial<PlaceFields>),
    key: branded(parsePlaceKey)(v['key']),
    source: parseSource(v['source']),
    ...(v['emailContacts'] === undefined ? {} : { emailContacts: parseContacts(v['emailContacts']) }),
    ...(stamp === null ? {} : { stamp }),
    ...(emailStatus === null ? {} : { emailStatus }),
    ...(firstSeenAt === null ? {} : { firstSeenAt }),
    ...(emailCheckedAt === null ? {} : { emailCheckedAt }),
    ...(reviewsGap ? { reviewsGap } : {}),
  };
}

/** A restore time: absent, null or a number. Restored rows keep their original times. */
const optionalTime = (v: unknown): number | null => (v === undefined || v === null ? null : num(v));

const parseReviewFields = object({
  placeKey: branded(parsePlaceKey),
  reviewId: (v) => reviewId(nonEmpty(v)),
  rating: oneOf(1, 2, 3, 4, 5),
  text: str,
  language: optStr,
  publishedAt: optNum,
  editedAt: optNum,
  ownerReply: nullable(object({ text: str, at: optNum })),
  author: nullable(object({ name: str })),
});

export const parseReviewDraft: Parser<ReviewDraft> = (v) => {
  const draft = parseReviewFields(v);
  const fetchedAt = isRecord(v) ? optionalTime(v['fetchedAt']) : null;
  return fetchedAt === null ? draft : { ...draft, fetchedAt };
};

const tag: Parser<string> = (v) => {
  const t = str(v).trim().replace(/\s+/g, ' ');
  if (t === '') throw new ParseFail('empty tag');
  return t;
};

export const parseAnnotation: Parser<Annotation> = (v) => {
  const a = object({
    placeKey: branded(parsePlaceKey),
    status: nullable(oneOf(...CONTACT_STATUSES)),
    note: str,
    tags: arrayOf(tag),
    editedAt: num,
  })(v);
  return { ...a, note: a.note.trim() };
};

const historyText: Parser<string> = (v) => {
  const t = str(v).trim();
  if (t === '') throw new ParseFail('empty value');
  return t;
};
const historyNumber: Parser<number> = (v) => {
  const n = num(v);
  if (n < 0) throw new ParseFail('negative value');
  return n;
};

/** A history row whose values have the type of their field. An empty value is not a change. */
export const parseChange: Parser<PlaceChange> = (v) => {
  const head = object({ placeKey: branded(parsePlaceKey), at: historyNumber, field: oneOf(...TRACKED_FIELDS) })(v);
  if (!isRecord(v)) throw new ParseFail('expected object');
  switch (head.field) {
    case 'rating':
    case 'reviewCount':
      return { placeKey: head.placeKey, at: head.at, field: head.field, from: historyNumber(v['from']), to: historyNumber(v['to']) };
    case 'title':
    case 'phone':
    case 'website':
    case 'openStatus':
      return { placeKey: head.placeKey, at: head.at, field: head.field, from: historyText(v['from']), to: historyText(v['to']) };
  }
};

/** The fields each record of this version writes or reads. Any other field is a newer version's. */
const KNOWN_FIELDS = {
  header: new Set(['format', 'formatVersion', 'createdAt', 'places', 'reviews', 'annotations', 'changes']),
  line: new Set(['type', 'place', 'review', 'annotation', 'change']),
  place: new Set([
    ...Object.keys(FIELD_PARSERS), 'key', 'epoch', 'source', 'firstSeenAt', 'updatedAt', 'stamp', 'emailContacts', 'emailStatus',
    'emailCheckedAt', 'reviewsFetched', 'newestReviewId', 'reviewsGap',
  ]),
  review: new Set(['placeKey', 'reviewId', 'epoch', 'rating', 'text', 'language', 'publishedAt', 'editedAt', 'ownerReply', 'author', 'fetchedAt']),
  annotation: new Set(['placeKey', 'status', 'note', 'tags', 'editedAt']),
  change: new Set(['placeKey', 'at', 'field', 'from', 'to']),
} as const;

/** Unknown rows and fields as they turn up, each field named once. */
class Skipped {
  rows = 0;
  private readonly kinds = new Set<string>();
  private readonly fields = new Set<string>();
  kind(type: string): void {
    this.rows++;
    this.kinds.add(type);
  }
  fieldsOf(where: keyof typeof KNOWN_FIELDS, v: unknown): void {
    if (!isRecord(v)) return;
    for (const k of Object.keys(v)) if (!KNOWN_FIELDS[where].has(k)) this.fields.add(`${where}.${k}`);
  }
  value(): BackupSkipped {
    return { rows: this.rows, kinds: [...this.kinds].sort(), fields: [...this.fields].sort() };
  }
}

type Line =
  | { type: 'place'; value: PlacePatch }
  | { type: 'review'; value: ReviewDraft }
  | { type: 'annotation'; value: Annotation }
  | { type: 'change'; value: PlaceChange }
  | { type: 'unknown'; kind: string };

const parseLine = (line: string, skipped: Skipped): Line => {
  const v: unknown = JSON.parse(line);
  if (!isRecord(v)) throw new ParseFail('expected object');
  const type = v['type'];
  if (type === 'place' || type === 'review' || type === 'annotation') {
    const value: Line = type === 'place'
      ? { type, value: parsePlacePatch(v[type]) }
      : type === 'review' ? { type, value: parseReviewDraft(v[type]) } : { type, value: parseAnnotation(v[type]) };
    skipped.fieldsOf('line', v);
    skipped.fieldsOf(type, v[type]);
    return value;
  }
  if (type === 'change') {
    const value: Line = { type, value: parseChange(v[type]) };
    skipped.fieldsOf('line', v);
    skipped.fieldsOf(type, v[type]);
    return value;
  }
  if (typeof type === 'string' && type !== '') return { type: 'unknown', kind: type };
  throw new ParseFail('unknown line type');
};

function parseHeader(line: string, skipped: Skipped): number {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    throw new BackupError('Not a Ghost Map 2 backup: the first line is not JSON.');
  }
  if (isRecord(v) && v['format'] === LEGACY_FORMAT) {
    throw new BackupError('This is a Ghost Map Pro backup. Ghost Map 2 cannot restore it.');
  }
  if (!isRecord(v) || v['format'] !== BACKUP_FORMAT) throw new BackupError('Not a Ghost Map 2 backup: unknown file format.');
  const version = v['formatVersion'];
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new BackupError('Damaged backup: missing format version.');
  }
  if (version > BACKUP_FORMAT_VERSION) {
    throw new BackupError(
      `Backup format v${version} comes from a newer Ghost Map 2. This build reads up to v${BACKUP_FORMAT_VERSION}. Update the extension first.`,
    );
  }
  let rows: number;
  try {
    rows = int(v['places']) + int(v['reviews']) + (v['annotations'] === undefined ? 0 : int(v['annotations']))
      + (v['changes'] === undefined ? 0 : int(v['changes']));
  } catch {
    throw new BackupError('Damaged backup: missing row counts.');
  }
  skipped.fieldsOf('header', v);
  return rows;
}

export const backupReader: BackupReader = {
  read(text: string): BackupContent {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    const first = lines.findIndex((l) => l.trim() !== '');
    if (first === -1) throw new BackupError('Not a Ghost Map 2 backup: the file is empty.');
    const skipped = new Skipped();
    const declaredRows = parseHeader(lines[first] ?? '', skipped);
    const places: PlacePatch[] = [];
    const reviews: ReviewDraft[] = [];
    const annotations: Annotation[] = [];
    const changes: PlaceChange[] = [];
    let rejected = 0;
    for (const line of lines.slice(first + 1)) {
      if (line.trim() === '') continue;
      try {
        const parsed = parseLine(line, skipped);
        switch (parsed.type) {
          case 'place':
            places.push(parsed.value);
            break;
          case 'review':
            reviews.push(parsed.value);
            break;
          case 'annotation':
            annotations.push(parsed.value);
            break;
          case 'change':
            changes.push(parsed.value);
            break;
          case 'unknown':
            skipped.kind(parsed.kind);
            break;
        }
      } catch (e) {
        if (!(e instanceof ParseFail) && !(e instanceof SyntaxError)) throw e;
        rejected += 1;
      }
    }
    return { declaredRows, places, reviews, annotations, changes, rejected, skipped: skipped.value() };
  },
};
