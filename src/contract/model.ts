// The durable model. Everything the extension knows lives in these rows.
import type { Annotation } from './annotations';
import type { PlaceChange } from './changes';
import type { Epoch, FeatureId, JobId, Life, PlaceKey, ReviewId, RunId } from './ids';

// ---- Outcomes ---------------------------------------------------------------

/** Every network answer is classified before anyone trusts it. */
export type Outcome =
  | 'ok'
  | 'empty' // a real, empty answer
  | 'saturated' // the list hit the source's cap: there may be more than we got
  | 'consent' // a consent wall instead of data
  | 'rate_limited'
  | 'captcha'
  | 'html' // a page where data was expected
  | 'parse_error' // the shape changed: retrying will not help
  | 'network'
  | 'deadline'
  | 'breaker_open' // the domain's circuit is open
  | 'forbidden' // the site refused us plainly (403), with no challenge page
  | 'not_found';

/** Outcomes that mean "we were stopped", as opposed to "there is nothing". */
export const BLOCKED_OUTCOMES = ['consent', 'rate_limited', 'captcha'] as const satisfies readonly Outcome[];

// ---- Runs -------------------------------------------------------------------

export type LatLon = { readonly lat: number; readonly lon: number };

/** A rectangle in degrees, edges included. `west < east`: it never crosses the date line. */
export type Bounds = { readonly south: number; readonly west: number; readonly north: number; readonly east: number };

/** Where an area run searches. Every place the run finds is judged against this shape by the strict area filter. */
export type AreaShape =
  | { readonly kind: 'circle'; readonly center: LatLon; readonly radiusKm: number }
  | { readonly kind: 'rect'; readonly bounds: Bounds };

export type RunConfig =
  | { readonly kind: 'manual' }
  | {
      readonly kind: 'area';
      readonly label: string;
      readonly shape: AreaShape;
      readonly spacingKm: number;
      readonly keywords: readonly [string, ...string[]];
    }
  | { readonly kind: 'enrich'; readonly scope: 'missing-phone-or-website' | 'refresh' }
  | { readonly kind: 'reviews'; readonly perPlace: number; readonly scope: 'all' | 'without-reviews' | 'history' }
  /** `recheck` asks again the sites that gave no email or answered 404 or 403. Only on the user's explicit choice. */
  | { readonly kind: 'email'; readonly scope: 'pending' | 'retry-failed' | 'recheck' }
  | {
      readonly kind: 'restore';
      readonly fileName: string;
      readonly declaredRows: number;
      /** Rows the header declares that the file did not hold whole: cut off or damaged. Absent before 0.3. */
      readonly missingRows?: number;
    };

export type RunKind = RunConfig['kind'];

/**
 * The only source of truth for Stop and Pause. `paused` and `stopped` are written
 * before the panel is told, and are read again when the worker wakes.
 */
export type RunStatus = 'running' | 'paused' | 'stopped' | 'done';

export type Run = {
  readonly id: RunId;
  readonly epoch: Epoch;
  readonly config: RunConfig;
  readonly status: RunStatus;
  readonly createdAt: number;
  readonly endedAt: number | null;
};

// ---- Jobs -------------------------------------------------------------------

export type JobInput =
  | {
      readonly kind: 'cell';
      readonly keyword: string;
      readonly center: LatLon;
      readonly zoom: number;
      /** Path in the grid: `7` for a planned cell, `7.2` for its third child after a split. */
      readonly cell: string;
    }
  | { readonly kind: 'place'; readonly placeKey: PlaceKey }
  | { readonly kind: 'reviews'; readonly placeKey: PlaceKey; readonly limit: number; readonly history?: boolean }
  | { readonly kind: 'site-email'; readonly placeKey: PlaceKey; readonly website: string }
  | {
      readonly kind: 'restore-batch';
      readonly places: readonly PlacePatch[];
      readonly reviews: readonly ReviewDraft[];
      /** Hand-written rows of the batch's places. Absent in batches planned before 0.3. */
      readonly annotations?: readonly Annotation[];
      /** History rows of the batch's places. Absent in batches planned before 0.3. */
      readonly changes?: readonly PlaceChange[];
    };

export type JobKind = JobInput['kind'];
export type JobInputOf<K extends JobKind> = Extract<JobInput, { kind: K }>;

export type JobState =
  | { readonly tag: 'pending'; readonly notBefore: number }
  | { readonly tag: 'leased'; readonly life: Life; readonly until: number }
  | { readonly tag: 'done'; readonly outcome: Outcome }
  | { readonly tag: 'failed'; readonly outcome: Outcome; readonly retryable: boolean };

export type Job<K extends JobKind = JobKind> = {
  readonly id: JobId;
  readonly runId: RunId;
  readonly epoch: Epoch;
  readonly input: JobInputOf<K>;
  /** Where the next step starts. A job that dies mid-way resumes here. */
  readonly cursor: string | null;
  /** Distinct reviews and page tokens already committed during a history download. */
  readonly historyProgress?: { readonly ids: readonly ReviewId[]; readonly cursors: readonly string[] };
  readonly attempt: number;
  /** Units saved so far by this job (places for a cell, reviews for a reviews job, emails for a site). */
  readonly yielded: number;
  readonly state: JobState;
  readonly updatedAt: number;
};

// ---- Places -----------------------------------------------------------------

export type EmailStatus = 'none' | 'found' | 'no_email' | 'error' | 'blocked';

export type EmailContact = {
  readonly address: string;
  readonly kind: 'generic' | 'likely_personal' | 'pec' | 'uncertain';
  readonly sourceUrl: string | null;
};

export type Social = {
  readonly facebook: string | null;
  readonly instagram: string | null;
  readonly twitter: string | null;
  readonly linkedin: string | null;
};

/** Where an area search found the place. The strict area filter reads this. */
export type SearchStamp = { readonly runId: RunId; readonly shape: AreaShape };

/**
 * Every field a source can fill. `null` means "not known yet".
 * Except for explicit Maps refreshes, a patch fills empty fields and never overwrites a known value.
 * A new Maps answer (area search, place detail, sighting) also replaces title, rating, review count,
 * phone and open state, and the ledger records each real change as a `PlaceChange`.
 */
export type PlaceFields = {
  title: string | null;
  category: string | null;
  phone: string | null;
  website: string | null;
  websiteDomain: string | null;
  address: string | null;
  addressFormatted: string | null;
  postcode: string | null;
  city: string | null;
  province: string | null;
  countryCode: string | null;
  timezone: string | null;
  adminRegions: readonly string[] | null;
  latitude: number | null;
  longitude: number | null;
  rating: number | null;
  reviewCount: number | null;
  reviewDistribution: Readonly<Record<'1' | '2' | '3' | '4' | '5', number>> | null;
  reviewThemes: readonly { readonly label: string; readonly count: number }[] | null;
  reviewSnippet: string | null;
  openingHours: string | null;
  hoursWeekly: readonly { readonly day: string; readonly hours: string }[] | null;
  openStatusShort: string | null;
  openStatusFull: string | null;
  description: string | null;
  claimStatus: string | null;
  lastUpdatedByOwner: string | null;
  googleMapsUrl: string | null;
  placeId: string | null;
  featureId: FeatureId | null;
  knowledgeGraphId: string | null;
  categoryNames: readonly string[] | null;
  categoryCodes: readonly string[] | null;
  searchResultType: string | null;
  priceRange: string | null;
  priceHistogram: readonly { readonly bucket: string; readonly reviewCount: number | null; readonly ratio: number }[] | null;
  reservationUrl: string | null;
  reservationDomain: string | null;
  primaryPhotoUrl: string | null;
  ownerName: string | null;
  ownerId: string | null;
  ownerPhotoUrl: string | null;
  serviceOptions: readonly { readonly category: string; readonly name: string }[] | null;
  emails: readonly string[] | null;
  pec: readonly string[] | null;
  social: Social | null;
  partitaIva: string | null;
  codiceFiscale: string | null;
};

export type Place = Readonly<PlaceFields> & {
  readonly key: PlaceKey;
  readonly epoch: Epoch;
  readonly source: 'maps' | 'import';
  readonly firstSeenAt: number;
  readonly updatedAt: number;
  readonly stamp: SearchStamp | null;
  readonly emailContacts?: readonly EmailContact[];
  readonly emailStatus: EmailStatus;
  readonly emailCheckedAt: number | null;
  /** Reviews saved for this place, and the newest one, so the next pass stops at the first known review. */
  readonly reviewsFetched: number;
  readonly newestReviewId: ReviewId | null;
  /**
   * Set while a reviews download for this place has saved pages but not finished: below the newest
   * saved reviews some are missing. Page tokens do not outlive a run, so the next download walks the
   * list from the top, counting saved reviews toward its limit, and clears it when it finishes.
   */
  readonly reviewsGap?: true;
};

/** What a source hands in. The engine merges it under the run's merge rule. */
export type PlacePatch = { readonly key: PlaceKey; readonly source: 'maps' | 'import' } & Partial<Readonly<PlaceFields>> & {
    readonly stamp?: SearchStamp;
    readonly emailContacts?: readonly EmailContact[];
    readonly emailStatus?: EmailStatus;
    /** Only a restore sets these, so a backup gives back the original times. */
    readonly firstSeenAt?: number;
    readonly emailCheckedAt?: number;
    /** Only a restore sets this: the backup's reviews of the place stop above a gap. */
    readonly reviewsGap?: true;
  };

// ---- Reviews ----------------------------------------------------------------

export type Review = {
  readonly placeKey: PlaceKey;
  readonly reviewId: ReviewId;
  readonly epoch: Epoch;
  readonly rating: 1 | 2 | 3 | 4 | 5;
  readonly text: string;
  readonly language: string | null;
  readonly publishedAt: number | null;
  readonly editedAt: number | null;
  readonly ownerReply: { readonly text: string; readonly at: number | null } | null;
  /** `null` when collecting the author's name is off (the default). */
  readonly author: { readonly name: string } | null;
  readonly fetchedAt: number;
};

/** A review before the engine stamps it. */
export type ReviewDraft = Omit<Review, 'epoch' | 'fetchedAt'> & {
  /** Only a restore sets this. */
  readonly fetchedAt?: number;
};

// ---- Activity ---------------------------------------------------------------

/** One line of "Recent activity". Written in the same transaction as the fact it reports. */
export type ActivityDraft =
  | { readonly type: 'place-found'; readonly title: string; readonly count: number }
  | { readonly type: 'email-found'; readonly title: string; readonly count: number }
  | { readonly type: 'reviews-saved'; readonly title: string; readonly count: number }
  | { readonly type: 'job-failed'; readonly jobKind: JobKind; readonly subject: string; readonly outcome: Outcome }
  | { readonly type: 'run-ended'; readonly runKind: RunKind; readonly status: RunStatus }
  | { readonly type: 'blocked'; readonly outcome: Outcome; readonly host: string };

export type Activity = ActivityDraft & { readonly seq: number; readonly epoch: Epoch; readonly at: number };

// ---- Settings ---------------------------------------------------------------

/** Values of Maps' `hl` parameter offered for Europe and America, with the name the panel shows. */
export const MAPS_LANGUAGES = {
  bg: 'Bulgarian',
  ca: 'Catalan',
  cs: 'Czech',
  da: 'Danish',
  de: 'German',
  el: 'Greek',
  en: 'English (US)',
  'en-GB': 'English (UK)',
  es: 'Spanish (Spain)',
  'es-419': 'Spanish (Latin America)',
  et: 'Estonian',
  fi: 'Finnish',
  fr: 'French (France)',
  'fr-CA': 'French (Canada)',
  hr: 'Croatian',
  hu: 'Hungarian',
  is: 'Icelandic',
  it: 'Italian',
  lt: 'Lithuanian',
  lv: 'Latvian',
  nl: 'Dutch',
  no: 'Norwegian',
  pl: 'Polish',
  'pt-BR': 'Portuguese (Brazil)',
  'pt-PT': 'Portuguese (Portugal)',
  ro: 'Romanian',
  sk: 'Slovak',
  sl: 'Slovenian',
  sq: 'Albanian',
  sr: 'Serbian',
  sv: 'Swedish',
  tr: 'Turkish',
  uk: 'Ukrainian',
} as const;
export type MapsLanguage = keyof typeof MAPS_LANGUAGES;

/** Values of Maps' `gl` parameter (ISO 3166 alpha-2, lower case) for Europe and America. */
export const MAPS_COUNTRIES = {
  al: 'Albania',
  ad: 'Andorra',
  ar: 'Argentina',
  at: 'Austria',
  be: 'Belgium',
  ba: 'Bosnia and Herzegovina',
  bo: 'Bolivia',
  br: 'Brazil',
  bg: 'Bulgaria',
  ca: 'Canada',
  cl: 'Chile',
  co: 'Colombia',
  cr: 'Costa Rica',
  hr: 'Croatia',
  cy: 'Cyprus',
  cz: 'Czechia',
  dk: 'Denmark',
  do: 'Dominican Republic',
  ec: 'Ecuador',
  sv: 'El Salvador',
  ee: 'Estonia',
  fi: 'Finland',
  fr: 'France',
  de: 'Germany',
  gr: 'Greece',
  gt: 'Guatemala',
  hn: 'Honduras',
  hu: 'Hungary',
  is: 'Iceland',
  ie: 'Ireland',
  it: 'Italy',
  lv: 'Latvia',
  li: 'Liechtenstein',
  lt: 'Lithuania',
  lu: 'Luxembourg',
  mt: 'Malta',
  mx: 'Mexico',
  md: 'Moldova',
  mc: 'Monaco',
  me: 'Montenegro',
  nl: 'Netherlands',
  ni: 'Nicaragua',
  mk: 'North Macedonia',
  no: 'Norway',
  pa: 'Panama',
  py: 'Paraguay',
  pe: 'Peru',
  pl: 'Poland',
  pt: 'Portugal',
  pr: 'Puerto Rico',
  ro: 'Romania',
  sm: 'San Marino',
  rs: 'Serbia',
  sk: 'Slovakia',
  si: 'Slovenia',
  es: 'Spain',
  se: 'Sweden',
  ch: 'Switzerland',
  tr: 'Turkey',
  ua: 'Ukraine',
  gb: 'United Kingdom',
  us: 'United States',
  uy: 'Uruguay',
  ve: 'Venezuela',
} as const;
export type MapsCountry = keyof typeof MAPS_COUNTRIES;

/** What every Maps request says about who asks: `hl` (language) and `gl` (country). */
export type MapsLocale = { readonly language: MapsLanguage; readonly country: MapsCountry };
export const DEFAULT_MAPS_LOCALE: MapsLocale = { language: 'it', country: 'it' };

export type UiLanguage = 'en' | 'it';

export type Settings = {
  readonly uiLanguage: UiLanguage;
  readonly email: { readonly requestsPerMinute: number; readonly concurrency: number; readonly timeoutMs: number };
  readonly maps: { readonly minGapMs: number; readonly concurrency: number } & MapsLocale;
  readonly reviews: { readonly perPlace: number; readonly collectAuthorName: boolean };
};

export const DEFAULT_SETTINGS: Settings = {
  uiLanguage: 'en',
  email: { requestsPerMinute: 30, concurrency: 5, timeoutMs: 30_000 },
  maps: { minGapMs: 1_500, concurrency: 1, ...DEFAULT_MAPS_LOCALE },
  reviews: { perPlace: 50, collectAuthorName: false },
};
