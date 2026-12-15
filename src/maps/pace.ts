// How Maps requests leave: a floor between two departures, a random wait above it,
// and a search center moved a little. The random parts follow Ghost Map Pro's
// HumanBehavior (background/area-search.js: humanDelay, occasionalPause,
// jitterCoordinate).
import type { LatLon } from '../contract';

/**
 * Least time between two requests leaving the work tab, enforced by the content script, where
 * they really leave. The gate paces when it admits a request, but the tab can start the fetch
 * much later (a just-opened Maps page keeps its main thread busy for seconds), and the next one
 * would then follow it too close. This is the gate's default (DEFAULT_SETTINGS.maps.minGapMs):
 * a higher setting spaces admissions further, nothing takes the wire below it.
 */
export const MIN_DEPARTURE_GAP_MS = 1_500;
/** Above the floor, every departure waits a gaussian time with this mean and deviation, never negative. */
export const EXTRA_WAIT_MEAN_MS = 400;
export const EXTRA_WAIT_SD_MS = 200;
/** With this chance a departure also takes a long pause, uniform between the two bounds. */
export const LONG_PAUSE_CHANCE = 0.15;
export const LONG_PAUSE_MIN_MS = 2_000;
export const LONG_PAUSE_MAX_MS = 4_000;
/** A search center moves by at most this much in latitude and in longitude (about 33 m). */
export const CENTER_JITTER_DEG = 0.0003;

/** Uniform in [0, 1), like Math.random. */
export type Random = () => number;

/** The wait above the floor before a departure. */
export function extraWaitMs(random: Random): number {
  // Box-Muller. 1 - u keeps the logarithm finite when random() returns 0.
  const z = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const wait = Math.max(0, EXTRA_WAIT_MEAN_MS + z * EXTRA_WAIT_SD_MS);
  const pause = random() < LONG_PAUSE_CHANCE ? LONG_PAUSE_MIN_MS + random() * (LONG_PAUSE_MAX_MS - LONG_PAUSE_MIN_MS) : 0;
  return wait + pause;
}

/** When the request after one leaving at `now` may leave. */
export const nextDepartureAt = (now: number, random: Random): number => now + MIN_DEPARTURE_GAP_MS + extraWaitMs(random);

/** How long to wait before sending, given when the next request may leave. */
export const departureWait = (nextAt: number | null, now: number): number => (nextAt === null ? 0 : Math.max(0, nextAt - now));

/** The center a search request carries. The center stored in the job stays as it is. */
export function jitterCenter(center: LatLon, random: Random): LatLon {
  return {
    lat: center.lat + (random() - 0.5) * 2 * CENTER_JITTER_DEG,
    lon: center.lon + (random() - 0.5) * 2 * CENTER_JITTER_DEG,
  };
}
