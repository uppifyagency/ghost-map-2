// Ports between the core and the export code, so each can be built and tested alone.
import type { Annotation, BackupSkipped } from './annotations';
import type { PlaceChange } from './changes';
import type { PlaceKey } from './ids';
import type { Place, PlacePatch, Review, ReviewDraft } from './model';
import type { ExportCounts, ExportFile, ExportFormat } from './protocol';

/**
 * The one rule for what leaves the extension. Counters, CSV, Markdown, JSON and
 * the API all ask this, so they cannot disagree.
 */
export interface Selection {
  /** False for a place outside the area of the search that found it (the strict area filter). */
  includes(place: Place): boolean;
  /** The cleaned, deduplicated addresses the Email column would show. Empty for a place that is not included. */
  emailsOf(place: Place): readonly string[];
}

export type ExportSource = {
  places(): AsyncIterable<Place>;
  reviews(): AsyncIterable<Review>;
  /** Hand-written rows. The backup carries them all; the places CSV and JSON add them to each place. */
  annotations?(): AsyncIterable<Annotation>;
  /** History rows. Only the backup reads them. */
  changes?(): AsyncIterable<PlaceChange>;
};

/** What counting the exports needs: every place, and how many reviews each place key has. */
export type CountSource = {
  readonly places: readonly Place[];
  readonly reviewsByPlace: ReadonlyMap<PlaceKey, number>;
  /** Hand-written rows, cleared ones included: the backup carries them all. */
  readonly annotations?: number;
  /** History rows: the backup carries them all. */
  readonly changes?: number;
};

export interface Exporter {
  /** `columns`: the places CSV columns by header, in order. Absent, the file has every column. */
  run(req: { readonly format: ExportFormat; readonly source: ExportSource; readonly now: number; readonly columns?: readonly string[] }): Promise<ExportFile>;
  /** `rows` of every format, as `run` would report it now. The snapshot's export counters read this. */
  count(source: CountSource): ExportCounts;
}

export type BackupContent = {
  readonly declaredRows: number;
  readonly places: readonly PlacePatch[];
  readonly reviews: readonly ReviewDraft[];
  /** Lines that were not a valid place or review. */
  readonly rejected: number;
  /** Absent from a reader before 0.3. */
  readonly annotations?: readonly Annotation[];
  readonly skipped?: BackupSkipped;
  /** Absent from a reader before 0.3. */
  readonly changes?: readonly PlaceChange[];
};

export interface BackupReader {
  /** Throws a CommandError-shaped `invalid` when the text is not a backup at all. */
  read(text: string): BackupContent;
}
