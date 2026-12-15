// The map the user has open in a Google Maps tab, read from the tab's URL and size.
// No request to Google and no message to the page: chrome.tabs answers even when the
// content script of an old tab is orphaned after an update.
import type { Bounds, LatLon, MapViewReading } from '../contract';
import { MAPS_ORIGIN } from './wire';

const TILE_PX = 256;
const MAX_LAT = 85;
const MAX_ZOOM = 22;
const MAPS_PATH = `${MAPS_ORIGIN}/maps`;

const AT = /\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z(?=[/?#,]|$)/;

const isMapsPage = (url: string): boolean => url === MAPS_PATH || url.startsWith(`${MAPS_PATH}/`) || url.startsWith(`${MAPS_PATH}?`);

/** `@44.6471,10.9252,13.5z` in the path of a Maps URL. Null for satellite (`...m`), Street View, or no `@`. */
export function parseViewUrl(url: string): { readonly center: LatLon; readonly zoom: number } | null {
  if (!isMapsPage(url)) return null;
  const path = url.slice(MAPS_PATH.length).split(/[?#]/)[0] ?? '';
  const m = AT.exec(path);
  if (m === null) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  const zoom = Number(m[3]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || zoom > MAX_ZOOM) return null;
  return { center: { lat, lon }, zoom };
}

const toWorld = ({ lat, lon }: LatLon, scale: number): { x: number; y: number } => {
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
};

const fromWorld = (x: number, y: number, scale: number): LatLon => ({
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / scale))) * 180) / Math.PI,
  lon: (x / scale) * 360 - 180,
});

/** The rectangle a Web Mercator map of `widthPx` x `heightPx` shows around `center` at `zoom` (256 px tiles). Null past +-180 or +-85. */
export function boundsOf(center: LatLon, zoom: number, widthPx: number, heightPx: number): Bounds | null {
  const scale = TILE_PX * 2 ** zoom;
  const c = toWorld(center, scale);
  const nw = fromWorld(c.x - widthPx / 2, c.y - heightPx / 2, scale);
  const se = fromWorld(c.x + widthPx / 2, c.y + heightPx / 2, scale);
  if (nw.lon < -180 || se.lon > 180 || nw.lat > MAX_LAT || se.lat < -MAX_LAT) return null;
  return { south: se.lat, west: nw.lon, north: nw.lat, east: se.lon };
}

export type TabFacts = {
  readonly url: string | undefined;
  readonly width: number | undefined;
  readonly height: number | undefined;
  /** The active tab of the last focused window. */
  readonly focused: boolean;
  /** 0 when Chrome does not say. */
  readonly lastAccessed: number;
};

/** The Maps tab the user means: the focused one, else the most recently used. */
export function pickMapsTab(tabs: readonly TabFacts[]): TabFacts | null {
  const maps = tabs.filter((t) => t.url !== undefined && isMapsPage(t.url));
  const focused = maps.find((t) => t.focused);
  if (focused !== undefined) return focused;
  return maps.reduce<TabFacts | null>((best, t) => (best === null || t.lastAccessed > best.lastAccessed ? t : best), null);
}

const positive = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;

export function readingOf(tab: TabFacts | null): MapViewReading {
  if (tab === null) return { tag: 'no-maps-tab' };
  const at = tab.url === undefined ? null : parseViewUrl(tab.url);
  if (at === null) return { tag: 'no-position' };
  if (!positive(tab.width) || !positive(tab.height)) return { tag: 'no-size' };
  const bounds = boundsOf(at.center, at.zoom, tab.width, tab.height);
  if (bounds === null) return { tag: 'out-of-range' };
  return { tag: 'view', view: { bounds, center: at.center, zoom: at.zoom, widthPx: tab.width, heightPx: tab.height } };
}

/** Reads the view from Chrome's tabs, leaving out the work tab (`excludeTabId`), which shows where a run searches, not what the user looks at. */
export async function readView(excludeTabId: number | null): Promise<MapViewReading> {
  const [maps, front] = await Promise.all([chrome.tabs.query({ url: `${MAPS_PATH}*` }), chrome.tabs.query({ active: true, lastFocusedWindow: true })]);
  const frontId = front[0]?.id;
  const facts = maps
    .filter((t) => t.id !== excludeTabId)
    .map((t): TabFacts => ({ url: t.url, width: t.width, height: t.height, focused: t.id !== undefined && t.id === frontId, lastAccessed: t.lastAccessed ?? 0 }));
  return readingOf(pickMapsTab(facts));
}
