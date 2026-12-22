// What the user writes by hand about a business, and the automatic backup that keeps it.
// Kept apart from what Maps and the sites say: no Maps refresh, merge or restore of places writes it.
import type { PlaceKey } from './ids';

/** The contact statuses, in the order the panel lists them. */
export const CONTACT_STATUSES = ['to-contact', 'contacted', 'replied', 'customer', 'not-interested'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

/**
 * One business's hand-written data. A business without a row has no status, note or tags.
 * Clearing all three keeps the row, empty, with the time of the clearing: an older backup
 * restored later cannot bring the old values back.
 */
export type Annotation = {
  readonly placeKey: PlaceKey;
  readonly status: ContactStatus | null;
  /** Empty when there is no note. */
  readonly note: string;
  readonly tags: readonly string[];
  /** When the user last changed the row. Between two copies of a row, the later edit wins whole. */
  readonly editedAt: number;
};

/** A change to the rows of one or many businesses. A field left out keeps each row's value. */
export type AnnotationEdit = {
  readonly status?: ContactStatus | null;
  readonly note?: string;
  /** Replaces every tag. */
  readonly tags?: readonly string[];
  /** Added to each row's own tags, after `tags`. */
  readonly addTags?: readonly string[];
  /** Taken from each row's own tags, after `addTags`. Case does not matter. */
  readonly removeTags?: readonly string[];
};

export const ANNOTATION_LIMITS = { places: 10_000, noteChars: 5_000, tags: 20, tagChars: 40 } as const;

export type AutoBackupEvery = 'off' | 'daily' | 'weekly';

/** The automatic backup as the panel shows it. Times are of saves that worked. */
export type AutoBackup = {
  readonly every: AutoBackupEvery;
  readonly lastAt: number | null;
  /** The last automatic save that did not finish, when it is newer than the last that did. */
  readonly failedAt: number | null;
};

/** Rows and fields of a backup from a newer Ghost Map 2 that this version does not know and skipped. */
export type BackupSkipped = {
  readonly rows: number;
  /** The `type` of each unknown kind of row. */
  readonly kinds: readonly string[];
  /** Unknown fields, as `<where>.<name>`: `header.`, `place.`, `review.`, `annotation.`, `change.`, `line.`. */
  readonly fields: readonly string[];
};
