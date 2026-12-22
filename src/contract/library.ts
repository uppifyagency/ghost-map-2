import type { Annotation, ContactStatus } from './annotations';
import type { RunId } from './ids';
import type { Place, Run } from './model';
import type { ExportCounts } from './protocol';

export const LIBRARY_PAGE_SIZE = 20;
export type LibraryFilter = {
  readonly area: RunId | null;
  readonly query: string;
  readonly source: 'all' | Place['source'];
  readonly email: 'all' | 'with' | 'without';
  readonly phone: boolean;
  readonly website: boolean;
  readonly reviews: boolean;
  /** Contact status: `none` keeps businesses without one. Absent means `all`. */
  readonly contact?: 'all' | 'none' | ContactStatus;
  /** One tag, case ignored. Absent or empty means any. */
  readonly tag?: string;
  /** Only places with a tracked field changed in the last `CHANGE_LIMITS.recentDays` days. Absent means false. */
  readonly changed?: boolean;
};

export type LibraryRow = {
  readonly place: Place;
  readonly observedAt: number | null;
  readonly included: boolean;
  /** What the user wrote about the business. Absent when there is nothing. */
  readonly annotation?: Annotation;
};

export type LibraryPoint = Pick<Place, 'key' | 'title' | 'latitude' | 'longitude'> & { readonly page: number };

export type LibraryPage = {
  readonly points: readonly LibraryPoint[];
  readonly history: readonly { readonly run: Run; readonly tracked: boolean }[];
  readonly total: number;
  readonly page: number;
  readonly rows: readonly LibraryRow[];
  /** Counts over the entire filtered result, independent of pagination. */
  readonly preview: Omit<ExportCounts, 'backup-jsonl'>;
  /** Every tag in use in the archive, once each whatever the case, sorted. Absent from an older worker. */
  readonly tags?: readonly string[];
};
