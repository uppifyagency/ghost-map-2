// Backup file (JSON Lines) and its reader.
//
//   line 1   { format, formatVersion, createdAt, places, reviews }
//   line 2…  { type: 'place', place } or { type: 'review', review }, epoch left out
//
// One record per line: a damaged line costs that record, not the file.
import { sourceUrl } from '../email/contacts';
import { parseFeatureId, parsePlaceKey, reviewId, runId } from '../contract/ids';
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

export function backupText(places: readonly Place[], reviews: readonly Review[], now: number): string {
  const header = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: new Date(now).toISOString(),
    places: places.length,
    reviews: reviews.length,
  };
  const lines = [
    JSON.stringify(header),
    ...places.map(({ epoch: _epoch, ...place }) => JSON.stringify({ type: 'place', place })),
    ...reviews.map(({ epoch: _epoch, ...review }) => JSON.stringify({ type: 'review', review })),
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
  return {
    ...(fields as Partial<PlaceFields>),
    key: branded(parsePlaceKey)(v['key']),
    source: parseSource(v['source']),
    ...(v['emailContacts'] === undefined ? {} : { emailContacts: parseContacts(v['emailContacts']) }),
    ...(stamp === null ? {} : { stamp }),
    ...(emailStatus === null ? {} : { emailStatus }),
    ...(firstSeenAt === null ? {} : { firstSeenAt }),
    ...(emailCheckedAt === null ? {} : { emailCheckedAt }),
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

const parseLine = (line: string): { type: 'place'; value: PlacePatch } | { type: 'review'; value: ReviewDraft } => {
  const v: unknown = JSON.parse(line);
  if (!isRecord(v)) throw new ParseFail('expected object');
  if (v['type'] === 'place') return { type: 'place', value: parsePlacePatch(v['place']) };
  if (v['type'] === 'review') return { type: 'review', value: parseReviewDraft(v['review']) };
  throw new ParseFail('unknown line type');
};

function parseHeader(line: string): number {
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
  try {
    return int(v['places']) + int(v['reviews']);
  } catch {
    throw new BackupError('Damaged backup: missing row counts.');
  }
}

export const backupReader: BackupReader = {
  read(text: string): BackupContent {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    const first = lines.findIndex((l) => l.trim() !== '');
    if (first === -1) throw new BackupError('Not a Ghost Map 2 backup: the file is empty.');
    const declaredRows = parseHeader(lines[first] ?? '');
    const places: PlacePatch[] = [];
    const reviews: ReviewDraft[] = [];
    let rejected = 0;
    for (const line of lines.slice(first + 1)) {
      if (line.trim() === '') continue;
      try {
        const parsed = parseLine(line);
        if (parsed.type === 'place') places.push(parsed.value);
        else reviews.push(parsed.value);
      } catch (e) {
        if (!(e instanceof ParseFail) && !(e instanceof SyntaxError)) throw e;
        rejected += 1;
      }
    }
    return { declaredRows, places, reviews, rejected };
  },
};
