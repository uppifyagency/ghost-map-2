import { sameSite } from './site-identity';
// What a new run has to do: validation of its config and the jobs it starts with.
import type { AreaShape, Bounds, JobInput, LatLon, Outcome, Place, PlaceKey, RunConfig } from '../contract';
import { areaGrid, CELL_ZOOM, COVERING_SPACING_KM, rectGrid, rectSizeKm } from './geo';
import type { JobRow, PlanInput, Planner } from './ledger';

/** Limits of an area run, the same numbers ghost-map-pro enforces (F05-limits). */
export const AREA_LIMITS = {
  maxRadiusKm: 200,
  minSpacingKm: 5,
  maxKeywords: 20,
  maxKeywordLength: 100,
  maxLabelLength: 100,
  maxGridPoints: 1000,
  maxTotalSearches: 5000,
} as const;

const LABEL = /^[\p{L}\p{M}\p{Nd} ,.'’-]+$/u;

/** Validates a run config. Returns the reasons it is refused, empty when it is fine. */
export function validateConfig(config: RunConfig): string[] {
  switch (config.kind) {
    case 'area':
      return validateArea(config);
    case 'reviews':
      return Number.isSafeInteger(config.perPlace) && config.perPlace > 0 ? [] : ['perPlace must be a positive integer'];
    case 'restore':
      return ['a restore run starts with restore-backup'];
    case 'manual':
    case 'enrich':
    case 'email':
      return [];
  }
}

function validateArea(c: Extract<RunConfig, { kind: 'area' }>): string[] {
  const errors: string[] = [];
  const label = c.label.trim();
  if (label === '') errors.push('Please enter a city');
  else if (label.length > AREA_LIMITS.maxLabelLength) errors.push(`City name exceeds ${AREA_LIMITS.maxLabelLength} characters`);
  else if (!LABEL.test(label)) errors.push('City name contains characters that are not allowed');
  const keywords = c.keywords.map((k) => k.trim()).filter((k) => k !== '');
  if (keywords.length === 0) errors.push('Please enter keywords');
  if (keywords.length > AREA_LIMITS.maxKeywords) errors.push(`Too many keywords (max ${AREA_LIMITS.maxKeywords})`);
  if (keywords.some((k) => k.length > AREA_LIMITS.maxKeywordLength)) errors.push(`Keyword exceeds ${AREA_LIMITS.maxKeywordLength} characters`);
  if (!Number.isFinite(c.spacingKm) || c.spacingKm < AREA_LIMITS.minSpacingKm) errors.push(`Spacing must be at least ${AREA_LIMITS.minSpacingKm} km`);
  errors.push(...shapeFaults(c.shape));
  return errors.length > 0 ? errors : overLimits(c.shape, c.spacingKm, keywords.length);
}

const validCenter = ({ lat, lon }: LatLon): boolean => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function shapeFaults(s: AreaShape): string[] {
  switch (s.kind) {
    case 'circle': {
      const errors = validCenter(s.center) ? [] : ['Center is not a valid coordinate'];
      if (!Number.isFinite(s.radiusKm) || s.radiusKm <= 0) errors.push('Radius must be a positive number');
      else if (s.radiusKm > AREA_LIMITS.maxRadiusKm) errors.push(`Radius exceeds maximum (${AREA_LIMITS.maxRadiusKm} km)`);
      return errors;
    }
    case 'rect':
      return validBounds(s.bounds) ? [] : ['The map view is not a valid rectangle. Move the map, then read the view again.'];
  }
}

/** Web Mercator stops at about 85 degrees, and a rectangle never crosses the date line. */
export const MAX_VIEW_LAT = 85;

const validBounds = ({ south, west, north, east }: Bounds): boolean =>
  [south, west, north, east].every(Number.isFinite) && -MAX_VIEW_LAT <= south && south < north && north <= MAX_VIEW_LAT && -180 <= west && west < east && east <= 180;

function overLimits(s: AreaShape, spacingKm: number, keywordCount: number): string[] {
  switch (s.kind) {
    case 'circle': {
      // The circle estimate ghost-map-pro uses for its limit, on the requested spacing.
      const points = (s.radiusKm / spacingKm) ** 2 * 3.14;
      const searches = points * keywordCount;
      const errors: string[] = [];
      if (points > AREA_LIMITS.maxGridPoints) {
        errors.push(`Configuration would generate ~${Math.floor(points)} grid points (max ${AREA_LIMITS.maxGridPoints}). Increase spacing or reduce radius.`);
      }
      if (searches > AREA_LIMITS.maxTotalSearches) {
        errors.push(`Configuration would generate ~${Math.floor(searches)} total searches (max ${AREA_LIMITS.maxTotalSearches}). Increase spacing, reduce radius, or reduce keywords.`);
      }
      return errors;
    }
    case 'rect': {
      const spacing = effectiveSpacing(spacingKm);
      const { widthKm, heightKm } = rectSizeKm(s.bounds);
      // Hex cells cover spacing^2 * sqrt(3) / 2 each: far past the limit, refuse before building the points.
      if ((widthKm * heightKm) / ((spacing * spacing * Math.sqrt(3)) / 2) > 4 * AREA_LIMITS.maxGridPoints) {
        return ['This view is far too large to search. Zoom in on Google Maps and read the view again.'];
      }
      const cells = rectGrid(s.bounds, spacing).length;
      const errors: string[] = [];
      if (cells > AREA_LIMITS.maxGridPoints) errors.push(`This view needs ${cells} cells (max ${AREA_LIMITS.maxGridPoints}). Zoom in on Google Maps and read the view again.`);
      if (cells * keywordCount > AREA_LIMITS.maxTotalSearches) {
        errors.push(`This view needs ${cells * keywordCount} searches (max ${AREA_LIMITS.maxTotalSearches}). Zoom in on Google Maps or use fewer keywords.`);
      }
      return errors;
    }
  }
}

/** Spacing the grid really uses: below the covering spacing tiles only overlap more. */
export const effectiveSpacing = (spacingKm: number): number => Math.max(spacingKm, COVERING_SPACING_KM);

export function areaCells(c: Extract<RunConfig, { kind: 'area' }>): JobInput[] {
  const keywords = c.keywords.map((k) => k.trim()).filter((k) => k !== '');
  const grid = areaGrid(c.shape, effectiveSpacing(c.spacingKm));
  return grid.flatMap((center, i) => keywords.map((keyword): JobInput => ({ kind: 'cell', keyword, center, zoom: CELL_ZOOM, cell: String(i) })));
}

/** The last visit that ended. A job of a stopped run that never ran says nothing about the site. */
const latestSiteJob = (jobs: readonly JobRow[]): Map<PlaceKey, JobRow> => {
  const latest = new Map<PlaceKey, JobRow>();
  for (const j of jobs) {
    if (j.input.kind !== 'site-email' || (j.state.tag !== 'done' && j.state.tag !== 'failed')) continue;
    const prev = latest.get(j.input.placeKey);
    if (prev === undefined || j.updatedAt >= prev.updatedAt) latest.set(j.input.placeKey, j);
  }
  return latest;
};

export type EmailState = 'unchecked' | 'checked' | 'failed-retryable' | 'failed';

/** Where a place stands on email. Shared by the planner and the snapshot so they agree. */
export function emailStates(places: readonly Place[], jobs: readonly JobRow[]): Map<PlaceKey, EmailState> {
  const latest = latestSiteJob(jobs);
  const out = new Map<PlaceKey, EmailState>();
  for (const p of places) {
    if (p.website === null) continue;
    const last = latest.get(p.key);
    const job = last?.input.kind === 'site-email' && sameSite(p.website, last.input.website) ? last : undefined;
    if (job?.state.tag === 'failed' && p.emailStatus !== 'found') out.set(p.key, job.state.retryable ? 'failed-retryable' : 'failed');
    // A restored failure has no job behind it: the user may still retry it.
    else if (job === undefined && (p.emailStatus === 'error' || p.emailStatus === 'blocked')) out.set(p.key, 'failed-retryable');
    else if (p.emailStatus !== 'none' || job?.state.tag === 'done') out.set(p.key, 'checked');
    else out.set(p.key, 'unchecked');
  }
  return out;
}

/** Outcomes that end a visit for good, and that the site may have fixed since: a removed page, a plain refusal. */
const RECHECK_OUTCOMES: ReadonlySet<Outcome> = new Set<Outcome>(['not_found', 'forbidden']);

/** Sites an email run with scope `recheck` asks again: no email on the last complete visit, or a 404 or 403 that ended it. */
export function recheckable(places: readonly Place[], jobs: readonly JobRow[]): Set<PlaceKey> {
  const latest = latestSiteJob(jobs);
  const out = new Set<PlaceKey>();
  for (const p of places) {
    if (p.website === null || p.emailStatus === 'found') continue;
    const last = latest.get(p.key);
    const job = last?.input.kind === 'site-email' && sameSite(p.website, last.input.website) ? last : undefined;
    if (p.emailStatus === 'no_email' || (job?.state.tag === 'failed' && RECHECK_OUTCOMES.has(job.state.outcome))) out.add(p.key);
  }
  return out;
}

export function planner(config: RunConfig): Planner {
  return ({ places, jobs }: PlanInput): readonly JobInput[] => {
    switch (config.kind) {
      case 'area':
        return areaCells(config);
      case 'email': {
        if (config.scope === 'recheck') {
          const again = recheckable(places, jobs);
          return places.flatMap((p): JobInput[] => (p.website !== null && again.has(p.key) ? [{ kind: 'site-email', placeKey: p.key, website: p.website }] : []));
        }
        const want: EmailState = config.scope === 'pending' ? 'unchecked' : 'failed-retryable';
        const states = emailStates(places, jobs);
        return places.flatMap((p): JobInput[] =>
          p.website !== null && states.get(p.key) === want ? [{ kind: 'site-email', placeKey: p.key, website: p.website }] : [],
        );
      }
      case 'reviews':
        return places.flatMap((p): JobInput[] =>
          p.featureId !== null && (config.scope !== 'without-reviews' || p.reviewsFetched === 0 || p.reviewsGap === true)
            ? [{ kind: 'reviews', placeKey: p.key, limit: config.perPlace, ...(config.scope === 'history' || p.reviewsGap === true ? { history: true } : {}) }]
            : [],
        );
      case 'enrich':
        return places.flatMap((p): JobInput[] =>
          p.source === 'maps' && (config.scope === 'refresh' || p.phone === null || p.website === null) ? [{ kind: 'place', placeKey: p.key }] : [],
        );
      case 'manual':
      case 'restore':
        return [];
    }
  };
}
