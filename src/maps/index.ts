// The Maps side of the extension, as the shell sees it.
// Signatures are fixed by the orchestrator. The bodies belong to the Maps code.
import type { HandlerTable, LatLon, MapViewReading, MapsTransport } from '../contract';
import { geocoder } from './geocode';
import { cellHandler, placeHandler, reviewsHandler } from './handlers';
import { createWorkTab } from './worktab';

export interface MapsRuntime {
  /** Performs Maps requests inside a Maps work tab. It opens the tab on first use. */
  readonly transport: MapsTransport;
  /** Brings the work tab to the front so the user can clear a consent wall or CAPTCHA. False when there is no tab to show. */
  showWorkTab(): Promise<boolean>;
  /** Closes the work tab if this runtime opened it. Safe to call when there is none. */
  closeWorkTab(): Promise<void>;
  /** The map the user has open in a Google Maps tab other than the work tab, from its URL and size. Sends no request. */
  readView(): Promise<MapViewReading>;
}

export function createMapsRuntime(): MapsRuntime {
  return createWorkTab();
}

export const mapsHandlers: Pick<HandlerTable, 'cell' | 'place' | 'reviews'> = {
  cell: cellHandler,
  place: placeHandler,
  reviews: reviewsHandler,
};

/**
 * Turns "Modena" or "44.64,10.92" into a center. `fetchText` is the shell's way out to the
 * network, so this module issues no request of its own.
 */
export function createGeocoder(
  fetchText: (url: string, signal: AbortSignal) => Promise<string | null>,
): (query: string) => Promise<{ center: LatLon; label: string } | null> {
  return geocoder(fetchText);
}
