// Rules for hand-written data and the automatic backup. Pure: the ledger applies them in its transactions.
import type { Annotation, AnnotationEdit, AutoBackup, AutoBackupEvery, PlaceKey } from '../contract';

export const isBlank = (a: Annotation): boolean => a.status === null && a.note === '' && a.tags.length === 0;

const tagKey = (tag: string): string => tag.toLowerCase();

/** Trimmed, inner spaces collapsed, empty ones dropped, the first spelling of each kept. */
export function cleanTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().replace(/\s+/g, ' ');
    if (tag === '' || seen.has(tagKey(tag))) continue;
    seen.add(tagKey(tag));
    out.push(tag);
  }
  return out;
}

/** Every tag of these rows, once whatever the case (the first spelling met), sorted. */
export function tagsInUse(rows: Iterable<Annotation>): string[] {
  const byKey = new Map<string, string>();
  for (const a of rows) for (const t of a.tags) if (!byKey.has(tagKey(t))) byKey.set(tagKey(t), t);
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/**
 * The row after an edit, or null when the edit changes nothing. The edit time is never earlier
 * than the row's own, so a local edit always beats the copy it replaces.
 */
export function applyEdit(key: PlaceKey, current: Annotation | null, edit: AnnotationEdit, now: number): Annotation | null {
  const status = edit.status === undefined ? (current?.status ?? null) : edit.status;
  const note = edit.note === undefined ? (current?.note ?? '') : edit.note.trim();
  let tags = edit.tags === undefined ? [...(current?.tags ?? [])] : cleanTags(edit.tags);
  if (edit.addTags !== undefined) tags = cleanTags([...tags, ...edit.addTags]);
  if (edit.removeTags !== undefined) {
    const gone = new Set(cleanTags(edit.removeTags).map(tagKey));
    tags = tags.filter((t) => !gone.has(tagKey(t)));
  }
  const same = current !== null && current.status === status && current.note === note && current.tags.length === tags.length && current.tags.every((t, i) => t === tags[i]);
  if (same || (current === null && status === null && note === '' && tags.length === 0)) return null;
  return { placeKey: key, status, note, tags, editedAt: Math.max(now, (current?.editedAt ?? -Infinity) + 1) };
}

/** A restored copy replaces the row only when it was edited later. An equal time keeps what is there. */
export const restoredWins = (current: Annotation | null, restored: Annotation): boolean => current === null || restored.editedAt > current.editedAt;

// ---- automatic backup ----------------------------------------------------------------------

const DAY_MS = 86_400_000;
const PERIOD_MS: Readonly<Record<Exclude<AutoBackupEvery, 'off'>, number>> = { daily: DAY_MS, weekly: 7 * DAY_MS };
/** How long a panel may take to save a claimed backup before another panel may try. */
export const CLAIM_MS = 15 * 60_000;

/** The stored state, kept in the `meta` store under `AUTO_BACKUP_KEY`. */
export type AutoBackupRow = AutoBackup & {
  readonly k: typeof AUTO_BACKUP_KEY;
  /** What the archive looked like at the last save that worked. */
  readonly lastMark: string | null;
  readonly claim: { readonly token: string; readonly until: number; readonly mark: string } | null;
};
export const AUTO_BACKUP_KEY = 'auto-backup';

export const initialAutoBackup = (): AutoBackupRow => ({ k: AUTO_BACKUP_KEY, every: 'off', lastAt: null, failedAt: null, lastMark: null, claim: null });

export const autoBackupView = (row: AutoBackupRow): AutoBackup => ({ every: row.every, lastAt: row.lastAt, failedAt: row.failedAt });

/** Whether a panel may start an automatic backup now, before looking at the data. */
export function mayClaim(row: AutoBackupRow, now: number): boolean {
  if (row.every === 'off') return false;
  if (row.claim !== null && row.claim.until > now) return false;
  return row.lastAt === null || now - row.lastAt >= PERIOD_MS[row.every];
}

/**
 * What the archive holds, in a few numbers: rows of each kind and the latest change to a place or a
 * hand-written row. Every write that changes what a backup holds moves one of them.
 */
export type ArchiveMark = {
  readonly places: number;
  readonly reviews: number;
  readonly annotations: number;
  readonly placeChange: number;
  readonly edit: number;
  /** History rows. A restore can add some without changing a place. */
  readonly changes?: number;
};
export const markText = (m: ArchiveMark): string =>
  `${m.places}/${m.reviews}/${m.annotations}/${m.placeChange}/${m.edit}${m.changes ? `/${m.changes}` : ''}`;
export const isEmptyMark = (m: ArchiveMark): boolean => m.places === 0 && m.reviews === 0 && m.annotations === 0;
