// Searches kept for later: saved by name, or waiting for the area search that runs now.
// And the columns of the places CSV the user chose. All three live in the ledger.
import type { RunId } from './ids';
import type { RunConfig } from './model';

export type AreaConfig = Extract<RunConfig, { kind: 'area' }>;

/** A search kept by name. `config` is the whole area: keywords, shape, spacing. A Maps view is kept as its rectangle. */
export type SavedSearch = {
  readonly id: string;
  readonly name: string;
  readonly config: AreaConfig;
  readonly savedAt: number;
};

/** An area search waiting for the current one to end. The first in the list starts next. */
export type QueuedSearch = {
  readonly id: string;
  readonly config: AreaConfig;
  readonly queuedAt: number;
};

/**
 * The places CSV columns the user chose, by header, in file order. `seen` is every column the panel
 * offered when the choice was saved: a column added later is offered as new, never added on its own.
 */
export type CsvColumnChoice = { readonly chosen: readonly string[]; readonly seen: readonly string[] };

export type SearchPlans = {
  readonly saved: readonly SavedSearch[];
  readonly queue: readonly QueuedSearch[];
  /** Every column of the places CSV, in the default order. */
  readonly columns: readonly string[];
  /** Null: no choice, the file has every column in the default order. */
  readonly choice: CsvColumnChoice | null;
};

/** What starting an area search did: it runs now, or it waits behind the one that runs. */
export type QueueOutcome = { readonly tag: 'started'; readonly runId: RunId } | { readonly tag: 'queued'; readonly id: string; readonly position: number };

export const SAVED_NAME_MAX = 80;
