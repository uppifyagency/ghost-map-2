// CSV cell encoding, ported byte for byte from Ghost Map Pro (lib/utils.js escapeCsv,
// lib/phone-normalizer.js) so the owner's downstream scripts read the same cells.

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

/** Italian-first phone normalization, the same rules as the old exporter (country IT). */
export function normalizePhone(phone: string): string {
  const s = phone.trim();
  if (s.startsWith('+')) return s;
  const digits = s.replace(/[\s.\-()]/g, '');
  if (/^3\d{9}$/.test(digits)) return `+39${digits}`;
  if (/^0[67]\d{8}$/.test(digits)) return `+39 ${digits.slice(0, 2)} ${digits.slice(2)}`;
  if (/^01[567]\d{7,9}$/.test(digits)) return `+49${digits.slice(1)}`;
  if (/^[67]\d{8}$/.test(digits)) return `+34${digits}`;
  if (/^07\d{9}$/.test(digits)) return `+44${digits.slice(1)}`;
  return s;
}

export const phoneCell = (phone: string | null): string => {
  if (!phone) return '';
  const normalized = normalizePhone(phone);
  return normalized ? `"=""${normalized.replace(/"/g, '""')}"""` : '';
};

export const isoOrEmpty = (ms: number | null): string => (ms === null ? '' : new Date(ms).toISOString());

export const BOM = '﻿';

/** A CSV document as the old exporter wrote it: BOM, header, LF between lines, no trailing newline. */
export const csvDocument = (headers: readonly string[], rows: readonly (readonly string[])[]): string =>
  BOM + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
