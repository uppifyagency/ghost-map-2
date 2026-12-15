// URLs of the three Maps requests, in the shapes the page itself sends (docs/SPIKE.md).
// Nothing here is a token or a session id: the search tail is the page's constant
// field list, minus its session block (`!22m5`) and its filter chips (`!50m25`, which
// carry click ids of the session they were recorded in).
import type { FeatureId, LatLon, MapsLocale, Place } from '../contract';
import { FOV_DEG, spanMeters, VIEW_H_PX, VIEW_W_PX } from './geometry';

export const ORIGIN = 'https://www.google.com';

/** Places per search page. 20 is the page's own size; the spike saw 40 work too. */
export const SEARCH_PAGE_SIZE = 20;
/** Reviews per BOQ page. A page costs about 4 s whatever its size (spike, 9 pages). */
export const REVIEWS_PAGE_SIZE = 20;

const SEARCH_TAIL =
  '!10b1!12m56!1m5!18b1!30b1!31m1!1b1!34e1!2m4!5m1!6e2!20e3!39b1!6m27!32i1!49b1!63m0!66b1!85b1!114b1!149b1!206b1!209b1!212b1!215b1!216b1!222b1!223b1!235b1!246b1!253b1!262b1!266b1!270b1!273b1!281b1!294b1!300b1!301b1!317b1!327m0!10b1!12b1!13b1!14b1!16b1!17m1!3e1!20m3!5e2!6b1!14b1!46m1!1b0!96b1!97m1!2b1!99b1' +
  '!19m4!2m3!1i360!2i120!4i8' +
  '!20m65!2m2!1i203!2i100!3m2!2i4!5b1!6m6!1m2!1i86!2i86!1m2!1i408!2i240!7m33!1m3!1e1!2b0!3e3!1m3!1e2!2b1!3e2!1m3!1e2!2b0!3e3!1m3!1e8!2b0!3e3!1m3!1e10!2b0!3e3!1m3!1e10!2b1!3e2!1m3!1e10!2b0!3e4!1m3!1e9!2b1!3e2!2b1!9b0!15m16!1m7!1m2!1m1!1e2!2m2!1i195!2i195!3i20!1m7!1m2!1m1!1e2!2m2!1i195!2i195!3i20' +
  '!24m108!1m25!13m9!2b1!3b1!4b1!6i1!8b1!9b1!14b1!20b1!25b1!18m14!3b1!4b1!5b1!6b1!13b1!14b1!17b1!21b1!22b1!32b1!33m1!1b1!34b1!36e2!10m1!8e3!11m1!3e1!17b1!20m2!1e3!1e6!24b1!25b1!26b1!27b1!29b1!30m1!2b1!36b1!37b1!39m3!2m2!2i1!3i1!43b1!52b1!54m1!1b1!55b1!56m1!1b1!61m2!1m1!1e1!65m5!3m4!1m3!1m2!1i224!2i298!72m22!1m8!2b1!5b1!7b1!12m4!1b1!2b1!4m1!1e1!4b1!8m10!1m6!4m1!1e1!4m1!1e3!4m1!1e4!3sother_user_google_review_posts__and__hotel_and_vr_partner_review_posts!6m1!1e1!9b1!89b1!90m2!1m1!1e2!98m4!1b1!2b1!3b1!6b0!103b1!113b1!114m3!1b1!2m1!1b1!117b1!122m1!1b1!126b1!127b1!128m1!1b1' +
  '!26m4!2m3!1i80!2i92!4i8' +
  '!30m28!1m6!1m2!1i0!2i0!2m2!1i530!2i768!1m6!1m2!1i974!2i0!2m2!1i1024!2i768!1m6!1m2!1i0!2i0!2m2!1i1024!2i20!1m6!1m2!1i0!2i748!2m2!1i1024!2i768' +
  '!34m19!2b1!3b1!4b1!6b1!8m6!1b1!3b1!4b1!5b1!6b1!7b1!9b1!12b1!14b1!20b1!23b1!25b1!26b1!31b1!37m1!1e81!42b1!46m1!1e14!47m0!49m10!3b1!6m2!1b1!2b1!7m2!1e3!2b1!8b1!9b1!10e2' +
  '!59BQ2dBd0Fn!61b1!67m3!7b1!10b1!14b1!69i806!77b1';

/** `hl` and `gl` of every Maps request: the language of the answer and the country it is for. */
const localeParams = (l: MapsLocale): string => `hl=${encodeURIComponent(l.language)}&gl=${encodeURIComponent(l.country)}`;

/** Coordinates as the page writes them: plain decimals, no exponent. */
const coord = (n: number): string => String(Number(n.toFixed(7)));

export type SearchRequest = {
  readonly keyword: string;
  readonly center: LatLon;
  readonly zoom: number;
  readonly offset: number;
  readonly pageSize?: number;
  readonly locale: MapsLocale;
};

/** The short public shape of `/search?tbm=map`, answered inside the `tch=1` envelope. */
export function searchUrl(r: SearchRequest): string {
  const size = r.pageSize ?? SEARCH_PAGE_SIZE;
  const span = spanMeters(r.center, r.zoom).toFixed(1);
  const head =
    `!4m12!1m3!1d${span}!2d${coord(r.center.lon)}!3d${coord(r.center.lat)}!2m3!1f0!2f0!3f0` +
    `!3m2!1i${VIEW_W_PX}!2i${VIEW_H_PX}!4f${FOV_DEG}!7i${size}` +
    (r.offset > 0 ? `!8i${r.offset}` : '');
  return `${ORIGIN}/search?tbm=map&authuser=0&${localeParams(r.locale)}&pb=${head}${SEARCH_TAIL}&q=${encodeURIComponent(r.keyword)}&tch=1`;
}

/** Letters, digits, `_` and `-` only, as ghost-map-pro's detail fetcher writes the query. */
const pbQuery = (s: string | null): string => (s ?? '').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 60) || 'place';

/**
 * `/maps/preview/place` with the minimal `pb` (ported from ghost-map-pro
 * content/gmb/detail-fetcher.js). Null when the place lacks the hex id or the
 * coordinates the request needs.
 */
export function placeUrl(
  hint: Pick<Place, 'featureId' | 'knowledgeGraphId' | 'placeId' | 'latitude' | 'longitude' | 'category'>,
  locale: MapsLocale,
): string | null {
  const { featureId: fid, latitude: lat, longitude: lon } = hint;
  if (fid === null || lat === null || lon === null) return null;
  const id = encodeURIComponent(fid);
  const q = pbQuery(hint.category);
  const pb =
    `!1m21!1s${id}!3m9!1m3!1d11022!2d${coord(lon)}!3d${coord(lat)}!2m0!3m2!1i624!2i744!4f13.1` +
    `!4m2!3d${coord(lat)}!4d${coord(lon)}` +
    `!15m6!1m5!1s${id}!4s${encodeURIComponent(hint.knowledgeGraphId ?? '')}!5s${encodeURIComponent(hint.placeId ?? '')}!6s0!7s0` +
    `!6s${encodeURIComponent(q)}`;
  return `${ORIGIN}/maps/preview/place?authuser=0&${localeParams(locale)}&pb=${pb}&q=${encodeURIComponent(q)}`;
}

/** `GetLocalBoqProxy`, newest first. `R[1]=2` newest, `R[9]` size, `R[11]` the hex id, `R[19]` the token. */
export function reviewsUrl(r: { readonly featureId: FeatureId; readonly token: string | null; readonly pageSize?: number }): string {
  const req: unknown[] = new Array<unknown>(20).fill(null);
  req[1] = 2;
  req[9] = r.pageSize ?? REVIEWS_PAGE_SIZE;
  req[11] = [r.featureId];
  if (r.token !== null) req[19] = r.token;
  const outer: unknown[] = new Array<unknown>(10).fill(null);
  outer[9] = req;
  return `${ORIGIN}/httpservice/web/PrivateLocalSearchUiDataService/GetLocalBoqProxy?msc=gwsrpc&reqpld=${encodeURIComponent(JSON.stringify([null, outer]))}`;
}
