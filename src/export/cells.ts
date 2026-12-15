// CSV cell encoding for spreadsheets.
const FORMULA_PREFIXES = ['=', '+', '-', '@', '\t', '\r', '\n', '|', '%', '!', '^'] as const;
const DDE_PATTERNS = [/^cmd\|/i, /^powershell\|/i, /^MSEXCEL\|/i, /^\+\s*cmd/i, /^=\s*cmd/i] as const;

/** True when a spreadsheet could read the text as a formula. */
export const startsLikeFormula = (s: string): boolean =>
  FORMULA_PREFIXES.some((p) => s.startsWith(p)) || DDE_PATTERNS.some((re) => re.test(s));

/** One CSV cell: newlines flattened, NUL removed, formula prefix neutralized with an apostrophe, quoted when needed. */
export function escapeCsv(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value).replace(/[\r\n]+/g, ' ').replace(/\0/g, '').trim();
  if (startsLikeFormula(s)) s = `'${s}`;
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Excel text formula `="value"`, CSV-quoted, so Excel keeps a leading `+` or `0`. */
export function excelText(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  const s = value.trim();
  if (!s) return '';
  return `"=""${s.replace(/"/g, '""')}"""`;
}

/** Only infer a national prefix from the business country, never the search locale. */
export function normalizePhone(phone: string, countryCode: string | null = null): string {
  const s = phone.trim();
  if (s.length > 32 || !/^(?:\(\d+\)[ .-]?)?\d+(?:[ .-]\d+)*$/.test(s)) return s;
  const digits = s.replace(/[ .()\-]/g, '');
  switch (countryCode?.trim().toUpperCase()) {
    case 'IT':
      if (/^(?:0[1-9]\d{7,8}|3\d{9})$/.test(digits)) return `+39${digits}`;
      break;
    case 'DE':
      if (/^0(?:1[567]\d{8,9}|[2-9]\d{6,10})$/.test(digits)) return `+49${digits.slice(1)}`;
      break;
    case 'ES':
      if (/^[6789]\d{8}$/.test(digits)) return `+34${digits}`;
      break;
    case 'US':
      if (/^1?[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+1${digits.slice(-10)}`;
      break;
  }
  return s;
}

export const phoneCell = (phone: string | null, countryCode: string | null): string => {
  if (!phone) return '';
  const value = normalizePhone(phone, countryCode);
  return excelText(value.replaceAll('"', '""'));
};

export const isoOrEmpty = (ms: number | null): string => (ms === null ? '' : new Date(ms).toISOString());

export const BOM = '﻿';

/** A CSV document as the old exporter wrote it: BOM, header, LF between lines, no trailing newline. */
export const csvDocument = (headers: readonly string[], rows: readonly (readonly string[])[]): string =>
  BOM + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
