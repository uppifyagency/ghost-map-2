// Every export format, each built on the one selection.
import type { PlaceKey } from '../contract/ids';
import type { Annotation } from '../contract/annotations';
import type { PlaceChange } from '../contract/changes';
import type { Place, Review } from '../contract/model';
import type { CountSource, Exporter, ExportSource } from '../contract/ports';
import type { ExportCounts, ExportFile, ExportFormat } from '../contract/protocol';
import { contactsFor } from '../email/contacts';
import { backupText } from './backup';
import { csvDocument, escapeCsv, isoOrEmpty, phoneCell, excelText } from './cells';
import { chosenColumns, cidOf, placesCsvRows, type AnnotationOf } from './places-csv';
import { selection } from './selection';

const collect = async <T>(items: AsyncIterable<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const item of items) out.push(item);
  return out;
};

const day = (now: number): string => new Date(now).toISOString().slice(0, 10);

const CSV_MIME = 'text/csv;charset=utf-8';
const NDJSON_MIME = 'application/x-ndjson';

type Split = { readonly included: readonly Place[]; readonly outOfRadius: number };

const split = (places: readonly Place[]): Split => {
  const included = places.filter((p) => selection.includes(p));
  return { included, outOfRadius: places.length - included.length };
};

function placesCsv(places: readonly Place[], annotationOf: AnnotationOf, now: number, chosen: readonly string[] | undefined): ExportFile {
  const { included, outOfRadius } = split(places);
  const columns = chosenColumns(chosen);
  const text = csvDocument(
    columns.map((c) => c.header),
    placesCsvRows(included, columns, annotationOf),
  );
  return { fileName: `ghost_map_export_${now}.csv`, mime: CSV_MIME, text, rows: included.length, outOfRadius };
}

/** The lines of emails-md: every address of an included place, once. */
const distinctEmails = (included: readonly Place[]): string[] => [...new Set(included.flatMap((p) => selection.emailsOf(p)))].sort();

/** Zero addresses is a valid file with `rows: 0`: the caller says "no emails". */
function emailsMd(places: readonly Place[], now: number): ExportFile {
  const { included, outOfRadius } = split(places);
  const emails = distinctEmails(included);
  return {
    fileName: `ghost_map_emails_${now}.md`,
    mime: 'text/markdown;charset=utf-8',
    text: emails.join('\n'),
    rows: emails.length,
    outOfRadius,
  };
}

function placesJson(places: readonly Place[], annotationOf: AnnotationOf, now: number): ExportFile {
  const { included, outOfRadius } = split(places);
  const rows = included.map((p) => {
    const emails = selection.emailsOf(p);
    const pec = selection.pecOf(p);
    const sources = new Map(p.emailContacts?.map((c) => [c.address, c.sourceUrl]));
    const a = annotationOf(p.key);
    return { ...p, emails, pec, emailContacts: contactsFor(emails, pec, sources), contactStatus: a?.status ?? null, note: a?.note ?? '', tags: a?.tags ?? [] };
  });
  const text = JSON.stringify({ exportedAt: new Date(now).toISOString(), count: rows.length, outOfRadius, places: rows }, null, 2);
  return { fileName: `ghost_map_export_${now}.json`, mime: 'application/json', text, rows: rows.length, outOfRadius };
}

type Failure = { readonly category: string; readonly reason: string };

/** Why the email check gave nothing usable, or null when it did not fail. */
function failureOf(p: Place): Failure | null {
  switch (p.emailStatus) {
    case 'none':
      return null;
    case 'blocked':
      return { category: 'Blocked', reason: 'The site refused the request' };
    case 'error':
      return { category: 'Error/Timeout', reason: 'The site could not be read' };
    case 'no_email':
      return { category: 'No Email Found', reason: 'Scraped but no email found' };
    case 'found':
      return selection.emailsOf(p).length === 0 && selection.pecOf(p).length === 0
        ? { category: 'No Email Found', reason: 'Only filtered addresses found' }
        : null;
  }
}

function failedCsv(places: readonly Place[], now: number): ExportFile {
  const { included, outOfRadius } = split(places);
  const rows = included.flatMap((p) => {
    const f = failureOf(p);
    if (f === null) return [];
    return [[escapeCsv(p.title), escapeCsv(p.website), phoneCell(p.phone, p.countryCode), escapeCsv(f.category), escapeCsv(f.reason), escapeCsv(p.googleMapsUrl)]];
  });
  const text = csvDocument(['Business Name', 'Website', 'Phone', 'Category', 'Error Reason', 'Google Maps URL'], rows);
  return { fileName: `ghost_map_failed_${day(now)}.csv`, mime: CSV_MIME, text, rows: rows.length, outOfRadius };
}

type ReviewRow = { readonly review: Review; readonly place: Place | null };

/** Reviews of a place the selection leaves out are left out with it. A review whose place is gone stays. */
const reviewIncluded = (place: Place | null): boolean => place === null || selection.includes(place);

function selectReviews(places: readonly Place[], reviews: readonly Review[]): { rows: ReviewRow[]; outOfRadius: number } {
  const byKey = new Map(places.map((p) => [p.key, p]));
  const rows: ReviewRow[] = [];
  for (const review of reviews) {
    const place = byKey.get(review.placeKey) ?? null;
    if (reviewIncluded(place)) rows.push({ review, place });
  }
  return { rows, outOfRadius: reviews.length - rows.length };
}

function reviewsCsv(places: readonly Place[], reviews: readonly Review[], now: number): ExportFile {
  const { rows, outOfRadius } = selectReviews(places, reviews);
  const headers = ['CID', 'Business Title', 'Rating', 'Published At', 'Language', 'Text', 'Owner Reply', 'Owner Reply At', 'Author Name'];
  const cells = rows.map(({ review: r, place }) => [
    excelText(cidOf({ key: r.placeKey })),
    escapeCsv(place?.title),
    String(r.rating),
    isoOrEmpty(r.publishedAt),
    escapeCsv(r.language),
    escapeCsv(r.text),
    escapeCsv(r.ownerReply?.text),
    isoOrEmpty(r.ownerReply?.at ?? null),
    escapeCsv(r.author?.name),
  ]);
  return { fileName: `ghost_map_reviews_${now}.csv`, mime: CSV_MIME, text: csvDocument(headers, cells), rows: rows.length, outOfRadius };
}

const isoOrNull = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function reviewsJsonl(places: readonly Place[], reviews: readonly Review[], now: number): ExportFile {
  const { rows, outOfRadius } = selectReviews(places, reviews);
  const text = rows
    .map(({ review: r, place }) =>
      JSON.stringify({
        cid: cidOf({ key: r.placeKey }),
        placeKey: r.placeKey,
        title: place?.title ?? null,
        reviewId: r.reviewId,
        rating: r.rating,
        text: r.text,
        language: r.language,
        publishedAt: isoOrNull(r.publishedAt),
        editedAt: isoOrNull(r.editedAt),
        ownerReply: r.ownerReply === null ? null : { text: r.ownerReply.text, at: isoOrNull(r.ownerReply.at) },
        author: r.author,
      }),
    )
    .map((line) => `${line}\n`)
    .join('');
  return { fileName: `ghost_map_reviews_${now}.jsonl`, mime: NDJSON_MIME, text, rows: rows.length, outOfRadius };
}

/** Everything, unfiltered: a backup that drops rows is not a backup. */
function backupJsonl(places: readonly Place[], reviews: readonly Review[], annotations: readonly Annotation[], changes: readonly PlaceChange[], now: number): ExportFile {
  return {
    fileName: `ghost_map_2_backup_${day(now)}.jsonl`,
    mime: NDJSON_MIME,
    text: backupText(places, reviews, now, annotations, changes),
    rows: places.length + reviews.length + annotations.length + changes.length,
    outOfRadius: 0,
  };
}

/** The `rows` every format reports, from the same rules the formats apply. */
function count({ places, reviewsByPlace, annotations = 0, changes = 0 }: CountSource): ExportCounts {
  const { included } = split(places);
  const byKey = new Map<PlaceKey, Place>(places.map((p) => [p.key, p]));
  let reviews = 0;
  let allReviews = 0;
  for (const [key, n] of reviewsByPlace) {
    allReviews += n;
    if (reviewIncluded(byKey.get(key) ?? null)) reviews += n;
  }
  return {
    'places-csv': included.length,
    'places-json': included.length,
    'emails-md': distinctEmails(included).length,
    'failed-csv': included.filter((p) => failureOf(p) !== null).length,
    'reviews-csv': reviews,
    'reviews-jsonl': reviews,
    'backup-jsonl': places.length + allReviews + annotations + changes,
  };
}

async function annotationsBy(source: ExportSource): Promise<AnnotationOf> {
  if (!source.annotations) return () => undefined;
  const byKey = new Map<PlaceKey, Annotation>();
  for await (const a of source.annotations()) byKey.set(a.placeKey, a);
  return (key) => byKey.get(key);
}

export const exporter: Exporter = {
  count,
  async run({ format, source, now, columns }: { readonly format: ExportFormat; readonly source: ExportSource; readonly now: number; readonly columns?: readonly string[] }) {
    const places = await collect(source.places());
    switch (format) {
      case 'places-csv':
        return placesCsv(places, await annotationsBy(source), now, columns);
      case 'emails-md':
        return emailsMd(places, now);
      case 'places-json':
        return placesJson(places, await annotationsBy(source), now);
      case 'failed-csv':
        return failedCsv(places, now);
      case 'reviews-csv':
        return reviewsCsv(places, await collect(source.reviews()), now);
      case 'reviews-jsonl':
        return reviewsJsonl(places, await collect(source.reviews()), now);
      case 'backup-jsonl':
        return backupJsonl(
          places, await collect(source.reviews()), source.annotations ? await collect(source.annotations()) : [],
          source.changes ? await collect(source.changes()) : [], now,
        );
      default: {
        const unhandled: never = format;
        throw new Error(`unhandled export format ${String(unhandled)}`);
      }
    }
  },
};
