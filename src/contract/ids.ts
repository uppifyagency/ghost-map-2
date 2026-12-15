// Branded primitives. A brand comes from a parser in this file, never from `as` elsewhere.

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** Generation of the archive. It goes up on every "Delete all". A write stamped with an older epoch is refused. */
export type Epoch = Brand<number, 'Epoch'>;
/** Incarnation of the service worker. It goes up on every start. A lease taken by an older life is stale. */
export type Life = Brand<number, 'Life'>;
export type RunId = Brand<string, 'RunId'>;
export type JobId = Brand<string, 'JobId'>;
export type ReviewId = Brand<string, 'ReviewId'>;
/** `cid:<decimal>` for a Maps place, `import:<host>/<hash>` for an imported website. */
export type PlaceKey = Brand<string, 'PlaceKey'>;
/** Maps feature id, `0x<hex>:0x<hex>`. The second half is the CID in hex. */
export type FeatureId = Brand<string, 'FeatureId'>;

export const epoch = (n: number): Epoch => {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`bad epoch ${n}`);
  return n as Epoch;
};
export const life = (n: number): Life => {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`bad life ${n}`);
  return n as Life;
};
export const runId = (s: string): RunId => s as RunId;
export const jobId = (s: string): JobId => s as JobId;
export const reviewId = (s: string): ReviewId => s as ReviewId;

const FEATURE_ID = /^0x[0-9a-f]{1,16}:0x[0-9a-f]{1,16}$/i;
export const parseFeatureId = (s: unknown): FeatureId | null =>
  typeof s === 'string' && FEATURE_ID.test(s) ? (s.toLowerCase() as FeatureId) : null;

const DECIMAL_CID = /^\d{1,20}$/;
export const placeKeyFromCid = (cid: unknown): PlaceKey | null =>
  typeof cid === 'string' && DECIMAL_CID.test(cid) ? (`cid:${cid}` as PlaceKey) : null;

export const placeKeyFromFeatureId = (id: FeatureId): PlaceKey => {
  const hex = id.split(':')[1];
  if (hex === undefined) throw new Error('feature id without second half');
  return `cid:${BigInt(hex).toString(10)}` as PlaceKey;
};

export const placeKeyFromImport = (host: string, hash: string): PlaceKey => `import:${host}/${hash}` as PlaceKey;

const PLACE_KEY = /^(cid:\d{1,20}|import:[^/\s]+\/[0-9a-z]+)$/;
export const parsePlaceKey = (s: unknown): PlaceKey | null =>
  typeof s === 'string' && PLACE_KEY.test(s) ? (s as PlaceKey) : null;
