// Messages between the worker and the content script of the Maps work tab, and
// between the MAIN world and the isolated world of every Maps page.

/** Worker to content script: perform one GET from the page's origin, or abandon it. */
export type TabRequest =
  | { readonly gm2maps: 'fetch'; readonly id: string; readonly url: string }
  | { readonly gm2maps: 'abort'; readonly id: string };

/** `wait`: the previous request left the tab less than the floor ago; ask again in `waitMs`. */
export type TabAnswer =
  | { readonly ok: true; readonly status: number; readonly url: string; readonly text: string }
  | { readonly ok: false; readonly error: string }
  | { readonly ok: 'wait'; readonly waitMs: number };

export function isTabRequest(m: unknown): m is TabRequest {
  if (typeof m !== 'object' || m === null || !('gm2maps' in m) || !('id' in m) || typeof m.id !== 'string') return false;
  if (m.gm2maps === 'abort') return true;
  return m.gm2maps === 'fetch' && 'url' in m && typeof m.url === 'string';
}

export function isTabAnswer(m: unknown): m is TabAnswer {
  if (typeof m !== 'object' || m === null || !('ok' in m)) return false;
  if (m.ok === 'wait') return 'waitMs' in m && typeof m.waitMs === 'number';
  if (m.ok === false) return 'error' in m && typeof m.error === 'string';
  return m.ok === true && 'status' in m && typeof m.status === 'number' && 'url' in m && typeof m.url === 'string' && 'text' in m && typeof m.text === 'string';
}

/** Only requests to the Maps origin leave the work tab. */
export const MAPS_ORIGIN = 'https://www.google.com';
export const isMapsUrl = (url: string): boolean => {
  try {
    return new URL(url).origin === MAPS_ORIGIN;
  } catch {
    return false;
  }
};

// ---- MAIN world <-> isolated world ----------------------------------------------

/** Marks our window messages. Checked together with `event.source === window`. */
export const BRIDGE_MARK = '__gm2_maps_bridge_v1';

export type ToMain = { readonly [BRIDGE_MARK]: 1; readonly to: 'main'; readonly watch: boolean };
/** A search body the page loaded, or the search payload of its initial state. */
export type ToIsolated = { readonly [BRIDGE_MARK]: 1; readonly to: 'isolated'; readonly text: string };

const marked = (d: unknown): d is { readonly [BRIDGE_MARK]: 1; readonly to: unknown } =>
  typeof d === 'object' && d !== null && BRIDGE_MARK in d && d[BRIDGE_MARK] === 1 && 'to' in d;

export const isToMain = (d: unknown): d is ToMain => marked(d) && d.to === 'main' && 'watch' in d && typeof d.watch === 'boolean';
export const isToIsolated = (d: unknown): d is ToIsolated => marked(d) && d.to === 'isolated' && 'text' in d && typeof d.text === 'string';

/** `/search?tbm=map` on the Maps origin: the page's own list requests. */
export function isSearchUrl(url: string, base: string): boolean {
  try {
    const u = new URL(url, base);
    return u.origin === MAPS_ORIGIN && u.pathname === '/search' && u.searchParams.get('tbm') === 'map';
  } catch {
    return false;
  }
}
