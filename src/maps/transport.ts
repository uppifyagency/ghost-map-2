// MapsTransport over any way of performing a GET from the Maps origin. No pacing,
// no retries: one request, one classified answer.
import type { GateResult, MapsTransport, PlacePatch, ReviewsPage, SearchPage } from '../contract';
import { refuse, screen, type Fetched } from './classify';
import { jitterCenter, type Random } from './pace';
import { parseDetail, parseSearch } from './parse';
import { placeUrl, reviewsUrl, searchUrl, SEARCH_PAGE_SIZE } from './requests';
import { parseBoqReviews } from './reviews';
import { offsetOf, searchPageOf } from './rules';

export type Perform = (url: string, signal: AbortSignal) => Promise<GateResult<Fetched>>;

async function fetchThen<T>(perform: Perform, url: string, signal: AbortSignal, read: (text: string) => GateResult<T>): Promise<GateResult<T>> {
  const res = await perform(url, signal);
  if (!res.ok) return res;
  const wall = screen(res.value);
  return wall === null ? read(res.value.text) : { ok: false, ...wall };
}

/** `random` moves the center of each search request (pace.ts). */
export function createTransport(perform: Perform, random: Random): MapsTransport {
  return {
    search: (q, signal): Promise<GateResult<SearchPage>> => {
      const offset = offsetOf(q.cursor);
      const url = searchUrl({ keyword: q.keyword, center: jitterCenter(q.center, random), zoom: q.zoom, offset, locale: q.locale });
      return fetchThen(perform, url, signal, (text) => {
        const places = parseSearch(text);
        return places.ok ? { ok: true, value: searchPageOf(places.value, offset, SEARCH_PAGE_SIZE) } : places;
      });
    },
    place: async ({ hint, locale }, signal): Promise<GateResult<PlacePatch>> => {
      const url = placeUrl(hint, locale);
      if (url === null) return refuse('not_found', 'place without hex id or coordinates');
      return fetchThen(perform, url, signal, parseDetail);
    },
    reviews: (q, signal): Promise<GateResult<ReviewsPage>> =>
      fetchThen(perform, reviewsUrl({ featureId: q.featureId, token: q.cursor }), signal, (text) =>
        parseBoqReviews(text, { placeKey: q.placeKey, collectAuthorName: q.collectAuthorName }),
      ),
  };
}
