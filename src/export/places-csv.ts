// The places CSV: the 58 columns of Ghost Map Pro's FIELDS table (lib/fields.js), same
// headers, order and cell encoding, then the columns Ghost Map 2 adds.
import type { Annotation } from '../contract/annotations';
import type { PlaceKey } from '../contract/ids';
import type { Place, PlaceFields } from '../contract/model';
import { escapeCsv, excelText, isoOrEmpty, phoneCell } from './cells';
import { distanceFromCenterKm, outsideArea, selection } from './selection';

/** `a`: what the user wrote about the business, when there is something. */
type Column = { readonly header: string; readonly cell: (p: Place, a: Annotation | undefined) => string };

const text = (v: string | null): string => escapeCsv(v || '');
const coordinate = (n: number | null): string => (n !== null && Number.isFinite(n) ? n.toFixed(7) : '');
const NOT_CARRIED = (): string => '';

const serialize = {
  reviewDistribution: (d: PlaceFields['reviewDistribution']): string =>
    d ? (['5', '4', '3', '2', '1'] as const).map((b) => `${b}★:${Number(d[b]) || 0}`).join('|') : '',
  reviewThemes: (t: PlaceFields['reviewThemes']): string =>
    (t ?? []).filter((x) => Number.isFinite(x.count)).map((x) => `${x.label.replace(/[|]/g, '/')}: ${x.count}`).join(' | '),
  adminRegions: (a: PlaceFields['adminRegions']): string =>
    (a ?? []).filter((s) => !/^(eurasia|europa)/i.test(s)).slice(0, 6).join(' > '),
  categoryNames: (a: PlaceFields['categoryNames']): string => (a ?? []).map((s) => s.replace(/[|]/g, '/')).join(' | '),
  // The old cell was `code=Display`. The new model keeps the code only, so the display half is empty.
  categoryCodes: (a: PlaceFields['categoryCodes']): string => (a ?? []).map((code) => `${code}=`).join(' | '),
  priceHistogram: (a: PlaceFields['priceHistogram']): string =>
    (a ?? [])
      .filter((b) => b.bucket)
      .map((b) => {
        const reviews = b.reviewCount === null ? '' : `:${b.reviewCount}`;
        return `${b.bucket.replace(/[ ]/g, '')}${reviews}(${(b.ratio * 100).toFixed(1)}%)`;
      })
      .join(' | '),
  hoursWeekly: (a: PlaceFields['hoursWeekly']): string =>
    (a ?? []).map((d) => `${d.day.slice(0, 3)}:${d.hours.split(',').filter(Boolean).join(',') || 'CLOSED'}`).join(' | '),
  serviceOptions: (a: PlaceFields['serviceOptions']): string => {
    const byCategory = new Map<string, string[]>();
    for (const o of a ?? []) {
      const cat = o.category || 'Altri';
      byCategory.set(cat, [...(byCategory.get(cat) ?? []), o.name.replace(/[,;|]/g, ' ')]);
    }
    return [...byCategory].map(([cat, names]) => `${cat}:${names.join(',')}`).join(' ; ');
  },
};

/** The old `scrapeStatus` vocabulary, derived from the new email state. */
export function scrapeStatus(p: Place): 'pending' | 'success' | 'no_website' | 'cloudflare' | 'scrape_failed' | 'no_email' {
  const hasSite = (p.website ?? '').trim() !== '';
  if (hasSite && p.emailStatus === 'none') return 'pending';
  if (selection.emailsOf(p).length > 0 || selection.pecOf(p).length > 0) return 'success';
  if (!hasSite) return 'no_website';
  if (p.emailStatus === 'blocked') return 'cloudflare';
  if (p.emailStatus === 'error') return 'scrape_failed';
  return 'no_email';
}

export const cidOf = (p: Pick<Place, 'key'>): string => (p.key.startsWith('cid:') ? p.key.slice(4) : '');

export const LEGACY_COLUMNS: readonly Column[] = [
  { header: 'Title', cell: (p) => text(p.title) },
  { header: 'Category', cell: (p) => text(p.category) },
  { header: 'Phone', cell: (p) => phoneCell(p.phone, p.countryCode) },
  { header: 'Website', cell: (p) => text(p.website) },
  { header: 'Email', cell: (p) => escapeCsv(selection.emailsOf(p).join(', ')) },
  { header: 'Scrape Status', cell: (p) => text(scrapeStatus(p)) },
  { header: 'Partita IVA', cell: (p) => excelText(p.partitaIva) },
  { header: 'Codice Fiscale', cell: (p) => excelText(p.codiceFiscale) },
  { header: 'Opening Hours', cell: (p) => text(p.openingHours) },
  { header: 'Rating', cell: (p) => escapeCsv(p.rating || '') },
  { header: 'Reviews', cell: (p) => escapeCsv(p.reviewCount) },
  { header: 'Address', cell: (p) => text(p.address) },
  { header: 'Facebook', cell: (p) => text(p.social?.facebook ?? null) },
  { header: 'Instagram', cell: (p) => text(p.social?.instagram ?? null) },
  { header: 'Twitter', cell: (p) => text(p.social?.twitter ?? null) },
  { header: 'LinkedIn', cell: (p) => text(p.social?.linkedin ?? null) },
  { header: 'Google Maps URL', cell: (p) => text(p.googleMapsUrl) },
  { header: 'Scraped At', cell: (p) => isoOrEmpty(p.emailCheckedAt) },
  { header: 'Place ID', cell: (p) => text(p.placeId) },
  { header: 'Description', cell: (p) => text(p.description) },
  { header: 'Claim Status', cell: (p) => text(p.claimStatus) },
  { header: 'Last Updated By Owner', cell: (p) => text(p.lastUpdatedByOwner) },
  { header: 'Review Distribution', cell: (p) => escapeCsv(serialize.reviewDistribution(p.reviewDistribution)) },
  { header: 'Review Themes', cell: (p) => escapeCsv(serialize.reviewThemes(p.reviewThemes)) },
  { header: 'Knowledge Graph ID', cell: (p) => text(p.knowledgeGraphId) },
  { header: 'Latitude', cell: (p) => coordinate(p.latitude) },
  { header: 'Longitude', cell: (p) => coordinate(p.longitude) },
  { header: 'Postcode', cell: (p) => text(p.postcode) },
  { header: 'Comune', cell: (p) => text(p.city) },
  { header: 'Province', cell: (p) => text(p.province) },
  { header: 'Address (Formatted)', cell: (p) => text(p.addressFormatted) },
  { header: 'Country Code', cell: (p) => text(p.countryCode) },
  { header: 'Timezone', cell: (p) => text(p.timezone) },
  { header: 'Admin Regions', cell: (p) => escapeCsv(serialize.adminRegions(p.adminRegions)) },
  { header: 'Category Names', cell: (p) => escapeCsv(serialize.categoryNames(p.categoryNames)) },
  { header: 'Category Codes', cell: (p) => escapeCsv(serialize.categoryCodes(p.categoryCodes)) },
  { header: 'Search Result Type', cell: (p) => text(p.searchResultType) },
  { header: 'Price Range', cell: (p) => text(p.priceRange) },
  { header: 'Price Histogram', cell: (p) => escapeCsv(serialize.priceHistogram(p.priceHistogram)) },
  { header: 'Open Status (Short)', cell: (p) => text(p.openStatusShort) },
  { header: 'Open Status (Full)', cell: (p) => text(p.openStatusFull) },
  { header: 'Hours Weekly', cell: (p) => escapeCsv(serialize.hoursWeekly(p.hoursWeekly)) },
  { header: 'Reservation URL', cell: (p) => text(p.reservationUrl) },
  { header: 'Reservation Domain', cell: (p) => text(p.reservationDomain) },
  { header: 'Primary Photo URL', cell: (p) => text(p.primaryPhotoUrl) },
  { header: 'Owner Name', cell: (p) => text(p.ownerName) },
  { header: 'Owner ID', cell: (p) => text(p.ownerId) },
  { header: 'Owner Photo URL', cell: (p) => text(p.ownerPhotoUrl) },
  { header: 'Review Snippet', cell: (p) => text(p.reviewSnippet) },
  { header: 'Service Options', cell: (p) => escapeCsv(serialize.serviceOptions(p.serviceOptions)) },
  { header: 'Website Domain', cell: (p) => text(p.websiteDomain) },
  {
    header: 'Distance From Center (km)',
    cell: (p) => {
      const km = distanceFromCenterKm(p);
      return km === null ? '' : km.toFixed(1);
    },
  },
  {
    header: 'Out Of Radius',
    cell: (p) => {
      const outside = outsideArea(p);
      return outside === null ? '' : outside ? 'Yes' : 'No';
    },
  },
  { header: 'Partita IVA (Raw/Unvalidated)', cell: NOT_CARRIED },
  { header: 'Order Online URL', cell: NOT_CARRIED },
  { header: 'Order Online Source', cell: NOT_CARRIED },
  { header: 'Credit Cards', cell: NOT_CARRIED },
  { header: 'PEC', cell: (p) => escapeCsv(selection.pecOf(p).join(', ')) },
];

export const NEW_COLUMNS: readonly Column[] = [
  { header: 'Reviews Fetched', cell: (p) => String(p.reviewsFetched) },
  { header: 'CID', cell: (p) => excelText(cidOf(p)) },
  { header: 'Feature ID', cell: (p) => text(p.featureId) },
  { header: 'Contact Status', cell: (_p, a) => text(a?.status ?? null) },
  { header: 'Note', cell: (_p, a) => text(a?.note ?? null) },
  { header: 'Tags', cell: (_p, a) => escapeCsv((a?.tags ?? []).join(' | ')) },
];

export const COLUMNS: readonly Column[] = [...LEGACY_COLUMNS, ...NEW_COLUMNS];

export type AnnotationOf = (key: PlaceKey) => Annotation | undefined;
const nothingWritten: AnnotationOf = () => undefined;

export const placesCsvRows = (included: readonly Place[], columns: readonly Column[] = COLUMNS, annotationOf: AnnotationOf = nothingWritten): string[][] =>
  included.map((p) => {
    const a = annotationOf(p.key);
    return columns.map((c) => c.cell(p, a));
  });

/** Every header, in the default order. */
export const COLUMN_HEADERS: readonly string[] = COLUMNS.map((c) => c.header);

/**
 * The columns a choice of headers names, in its order. A header no column has any more is skipped;
 * a choice that names none of them gives every column, so the file is never empty.
 */
export function chosenColumns(chosen: readonly string[] | undefined): readonly Column[] {
  if (chosen === undefined) return COLUMNS;
  const byHeader = new Map(COLUMNS.map((c) => [c.header, c]));
  const picked = chosen.flatMap((h) => byHeader.get(h) ?? []);
  return picked.length > 0 ? picked : COLUMNS;
}
