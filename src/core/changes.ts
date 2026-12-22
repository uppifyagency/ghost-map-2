// When a new value of a tracked field is a change. Pure, so the ledger and the tests share it.
import { TRACKED_FIELDS, type PlaceChange, type PlaceFields, type PlaceKey, type TrackedField } from '../contract';

type Fields = Readonly<PlaceFields>;

/** Words of Maps' short open state for a business that closed, in the languages the panel reads. */
const CLOSED_FOR_GOOD = ['definitivamente', 'permanently', 'dauerhaft', 'définitivement', 'permanentemente', 'permanent', 'na stałe'];
const CLOSED_FOR_NOW = ['temporaneamente', 'temporarily', 'vorübergehend', 'temporairement', 'temporalmente', 'temporariamente', 'tijdelijk', 'tymczasowo'];

/**
 * What the open state says about the business, not about the hour: "Open" and "Closed · Opens at 9"
 * are the same business, "Permanently closed" is another.
 */
export function openState(text: string): 'closed-for-good' | 'closed-for-now' | 'operating' {
  const t = text.toLowerCase();
  if (CLOSED_FOR_NOW.some((w) => t.includes(w))) return 'closed-for-now';
  if (CLOSED_FOR_GOOD.some((w) => t.includes(w))) return 'closed-for-good';
  return 'operating';
}

const text = (v: string): string => v.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Digits only; `+39 059 1` and `059 1` are the same number when only a country code of up to 3 digits differs. */
function samePhone(a: string, b: string): boolean {
  const digits = (s: string): string => s.replace(/\D/g, '').replace(/^00/, '');
  const [x, y] = [digits(a), digits(b)];
  if (x === y) return true;
  const [long, short] = x.length > y.length ? [x, y] : [y, x];
  return short.length >= 6 && long.length - short.length <= 3 && long.endsWith(short);
}

/** Host without `www.`, path without the final slash. Scheme, query and fragment do not count: Maps adds tracking to them. */
function siteOf(v: string): string {
  try {
    const url = new URL(v.includes('://') ? v : `https://${v}`);
    return `${url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return text(v).toLowerCase();
  }
}

export function sameTracked(field: TrackedField, a: string | number, b: string | number): boolean {
  if (typeof a === 'number' || typeof b === 'number') {
    return field === 'rating' ? Math.round(Number(a) * 10) === Math.round(Number(b) * 10) : a === b;
  }
  switch (field) {
    case 'title':
    case 'rating':
    case 'reviewCount':
      return text(a) === text(b);
    case 'phone':
      return samePhone(a, b);
    case 'website':
      return siteOf(a) === siteOf(b);
    case 'openStatus':
      return openState(a) === openState(b);
  }
}

/** The value as the history compares it, or null when it is empty. */
function valueOf(f: Fields, field: TrackedField): string | number | null {
  const v = field === 'openStatus' ? f.openStatusShort : f[field];
  if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Each tracked field that went from one known value to a different known value. */
export function changesBetween(key: PlaceKey, before: Fields, after: Fields, at: number): PlaceChange[] {
  const out: PlaceChange[] = [];
  for (const field of TRACKED_FIELDS) {
    const from = valueOf(before, field);
    const to = valueOf(after, field);
    if (from === null || to === null || sameTracked(field, from, to)) continue;
    if (field === 'rating' || field === 'reviewCount') {
      if (typeof from === 'number' && typeof to === 'number') out.push({ placeKey: key, at, field, from, to });
    } else if (typeof from === 'string' && typeof to === 'string') {
      out.push({ placeKey: key, at, field, from, to });
    }
  }
  return out;
}

/** Whether a new Maps value should replace the saved one: both known and a real change. */
export function isNewValue(field: TrackedField, saved: string | number | null, incoming: string | number | null | undefined): boolean {
  const empty = (v: string | number | null | undefined): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  if (empty(saved) || empty(incoming) || saved === null || incoming === null || incoming === undefined) return false;
  return !sameTracked(field, saved, incoming);
}
