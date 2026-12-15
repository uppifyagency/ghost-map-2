import type { PlaceKey, RunId } from './ids';
import type { EmailStatus, Place } from './model';

export type AreaExportRequest = {
  readonly requestId: string;
  readonly runId: RunId;
};

export type AreaResults = {
  readonly status: 'done' | 'stopped' | 'incomplete';
  readonly places: readonly { readonly place: Place; readonly observedAt: number }[];
};

export interface AreaSource {
  areaResults(id: RunId): Promise<AreaResults>;
}

export type AreaContact = {
  readonly key: PlaceKey;
  readonly name: string | null;
  readonly website: string | null;
  readonly emails: readonly string[];
  readonly source: 'maps';
  readonly observedAt: number;
  readonly emailStatus: EmailStatus;
  readonly city: string | null;
  readonly countryCode: string | null;
};

export type AreaExport = AreaExportRequest & {
  readonly version: 1;
  readonly status: AreaResults['status'];
  readonly count: number;
  readonly places: readonly AreaContact[];
};
