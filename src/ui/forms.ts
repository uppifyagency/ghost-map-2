// Form drafts and their rules. A draft is text as typed; it becomes a contract value only when it is valid.
import { DEFAULT_SETTINGS, type LatLon, type MapsCountry, type MapsLanguage, type MapView, type RunConfig, type Settings, type UiLanguage } from '../contract';
import { COVERING_SPACING_KM, planGrid, rectGrid, rectSizeKm } from '../core/geo';
import { effectiveSpacing, validateConfig } from '../core/plan';

// ---- Area search -----------------------------------------------------------------

export type AreaDraft = { readonly where: string; readonly radiusKm: string; readonly keywords: string };
export const EMPTY_AREA: AreaDraft = { where: '', radiusKm: '15', keywords: '' };

export type AreaPlan = { readonly cells: number; readonly keywords: number; readonly searches: number };
export type AreaCheck = {
  /** Reasons the worker would refuse this config, in its own words. */
  readonly errors: readonly string[];
  /** What the planner would queue. Null until radius and keywords make sense. */
  readonly plan: AreaPlan | null;
  readonly build: ((center: LatLon, label: string) => RunConfig) | null;
};

/** One keyword per line or comma, trimmed, without repeats. */
export function parseKeywords(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\n,]/)) {
    const k = raw.trim();
    if (k === '' || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
  }
  return out;
}

const NOWHERE: LatLon = { lat: 0, lon: 0 };
/** The grid count does not depend on where the center is, only on radius and spacing. */
const MAX_PLANNED_RADIUS_KM = 400;

export function checkArea(d: AreaDraft, spacingKm: number = COVERING_SPACING_KM): AreaCheck {
  const keywords = parseKeywords(d.keywords);
  const radiusKm = d.radiusKm.trim() === '' ? Number.NaN : Number(d.radiusKm);
  const [first, ...rest] = keywords;
  const config = (center: LatLon, label: string): RunConfig => ({
    kind: 'area',
    label,
    shape: { kind: 'circle', center, radiusKm },
    spacingKm,
    keywords: [first ?? '', ...rest],
  });
  const errors = validateConfig(config(NOWHERE, d.where));
  const plannable = Number.isFinite(radiusKm) && radiusKm > 0 && radiusKm <= MAX_PLANNED_RADIUS_KM && keywords.length > 0;
  const cells = plannable ? planGrid(NOWHERE, radiusKm, effectiveSpacing(spacingKm)).length : 0;
  return {
    errors,
    plan: plannable ? { cells, keywords: keywords.length, searches: cells * keywords.length } : null,
    build: errors.length === 0 && first !== undefined ? config : null,
  };
}

// ---- Search this Maps view ---------------------------------------------------------------

export type ViewForm = { readonly keywords: string; readonly tried: boolean; readonly error: string | null };
export const BLANK_VIEW: ViewForm = { keywords: '', tried: false, error: null };

export type ViewCheck = {
  /** The worker's reasons, counting one keyword while there is none, so a view too large shows before any keyword is typed. */
  readonly refusal: readonly string[];
  /** Every reason the worker would refuse this config, keywords included. */
  readonly errors: readonly string[];
  readonly sizeKm: { readonly widthKm: number; readonly heightKm: number };
  /** Null with zero keywords or a refused view. */
  readonly plan: AreaPlan | null;
  /** Null until the worker would accept it. */
  readonly config: RunConfig | null;
};

export const viewLabel = (v: MapView): string => `Map view ${v.center.lat.toFixed(3)}, ${v.center.lon.toFixed(3)}`;

export function checkView(view: MapView, keywordsText: string): ViewCheck {
  const keywords = parseKeywords(keywordsText);
  const [first, ...rest] = keywords;
  const config = (k: readonly [string, ...string[]]): RunConfig => ({ kind: 'area', label: viewLabel(view), shape: { kind: 'rect', bounds: view.bounds }, spacingKm: COVERING_SPACING_KM, keywords: k });
  const refusal = validateConfig(config([first ?? 'x', ...rest]));
  const errors = first === undefined ? [...refusal, 'Please enter keywords'] : refusal;
  const cells = refusal.length === 0 ? rectGrid(view.bounds, effectiveSpacing(COVERING_SPACING_KM)).length : 0;
  return {
    refusal,
    errors,
    sizeKm: rectSizeKm(view.bounds),
    plan: first === undefined || refusal.length > 0 ? null : { cells, keywords: keywords.length, searches: cells * keywords.length },
    config: errors.length === 0 && first !== undefined ? config([first, ...rest]) : null,
  };
}

// ---- Settings ----------------------------------------------------------------------

export const SETTINGS_FIELDS = ['rpm', 'sites', 'timeoutS', 'gapS', 'mapsTabs', 'perPlace'] as const;
export type SettingsField = (typeof SETTINGS_FIELDS)[number];
export type SettingsDraft = Readonly<Record<SettingsField, string>> & {
  readonly uiLanguage: UiLanguage;
  readonly names: boolean;
  readonly language: MapsLanguage;
  readonly country: MapsCountry;
};

type Rule = { readonly min: number; readonly max: number; readonly step: number; readonly unit: string };
/** Ranges the panel offers. The worker validates again when it saves. */
export const SETTINGS_RULES: Readonly<Record<SettingsField, Rule>> = {
  rpm: { min: 2, max: 60, step: 1, unit: 'a minute' },
  sites: { min: 1, max: 5, step: 1, unit: '' },
  timeoutS: { min: 5, max: 120, step: 1, unit: 's' },
  gapS: { min: 1, max: 10, step: 0.5, unit: 's' },
  mapsTabs: { min: 1, max: 3, step: 1, unit: '' },
  perPlace: { min: 1, max: 500, step: 1, unit: '' },
};

export function draftFromSettings(s: Settings): SettingsDraft {
  return {
    uiLanguage: s.uiLanguage ?? 'en',
    rpm: String(s.email.requestsPerMinute),
    sites: String(s.email.concurrency),
    timeoutS: String(s.email.timeoutMs / 1000),
    gapS: String(s.maps.minGapMs / 1000),
    mapsTabs: String(s.maps.concurrency),
    perPlace: String(s.reviews.perPlace),
    names: s.reviews.collectAuthorName,
    language: s.maps.language,
    country: s.maps.country,
  };
}

export type SettingsCheck =
  | { readonly ok: true; readonly settings: Settings }
  | { readonly ok: false; readonly errors: Readonly<Partial<Record<SettingsField, string>>> };

function fieldError(field: SettingsField, text: string): string | null {
  const r = SETTINGS_RULES[field];
  const v = Number(text);
  if (text.trim() === '' || !Number.isFinite(v)) return 'Enter a number.';
  if (v < r.min || v > r.max) return `Use ${r.min} to ${r.max}.`;
  if (Math.abs(Math.round(v / r.step) * r.step - v) > 1e-9) return r.step === 1 ? 'Use a whole number.' : `Use steps of ${r.step}.`;
  return null;
}

export function checkSettings(d: SettingsDraft): SettingsCheck {
  const errors: Partial<Record<SettingsField, string>> = {};
  for (const field of SETTINGS_FIELDS) {
    const e = fieldError(field, d[field]);
    if (e !== null) errors[field] = e;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    settings: {
      uiLanguage: d.uiLanguage,
      email: { requestsPerMinute: Number(d.rpm), concurrency: Number(d.sites), timeoutMs: Math.round(Number(d.timeoutS) * 1000) },
      maps: { minGapMs: Math.round(Number(d.gapS) * 1000), concurrency: Number(d.mapsTabs), language: d.language, country: d.country },
      reviews: { perPlace: Number(d.perPlace), collectAuthorName: d.names },
    },
  };
}

export const sameSettings = (a: Settings, b: Settings): boolean => JSON.stringify(draftFromSettings(a)) === JSON.stringify(draftFromSettings(b));
export const DEFAULT_DRAFT = draftFromSettings(DEFAULT_SETTINGS);

// ---- Reviews -----------------------------------------------------------------------

export type ReviewsDraft = { readonly perPlace: string; readonly scope: Extract<RunConfig, { kind: 'reviews' }>['scope'] };

export function checkReviews(d: ReviewsDraft): { readonly error: string | null; readonly config: RunConfig | null } {
  const error = fieldError('perPlace', d.perPlace);
  return error === null ? { error, config: { kind: 'reviews', perPlace: Number(d.perPlace), scope: d.scope } } : { error, config: null };
}

// ---- Website import ----------------------------------------------------------------

export const IMPORT_ACCEPT = '.txt,.csv,.md';

export type ImportPreview = {
  readonly hosts: readonly string[];
  /** Non-empty lines where no website was found. */
  readonly skippedLines: number;
  readonly repeated: number;
};

const URL_RE = /\bhttps?:\/\/[^\s<>"'`,;|)\]]+/gi;
const DOMAIN_RE = /(?<![@\w.-])(?:www\.)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?![\w@-])/gi;
const FILE_EXT = /\.(?:txt|csv|md|json|jsonl|pdf|png|jpe?g|gif|html?|xlsx?|docx?)$/i;

export function normalizeHost(raw: string): string | null {
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/.test(host) || FILE_EXT.test(host)) return null;
  return host;
}

/** Websites from a .txt, .csv or .md file: full URLs, Markdown links, or bare domains in any column. */
export function parseWebsites(text: string): ImportPreview {
  const hosts: string[] = [];
  const seen = new Set<string>();
  let skippedLines = 0;
  let repeated = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const found: string[] = [];
    for (const m of line.matchAll(URL_RE)) {
      const h = normalizeHost(m[0]);
      if (h !== null) found.push(h);
    }
    if (found.length === 0) {
      for (const m of line.replace(URL_RE, ' ').matchAll(DOMAIN_RE)) {
        const h = m[1] === undefined ? null : normalizeHost(m[1]);
        if (h !== null) found.push(h);
      }
    }
    if (found.length === 0) skippedLines++;
    for (const h of found) {
      if (seen.has(h)) repeated++;
      else {
        seen.add(h);
        hosts.push(h);
      }
    }
  }
  return { hosts, skippedLines, repeated };
}

export const DELETE_WORD = 'DELETE';
