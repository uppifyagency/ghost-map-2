// The Maps viewport a cell search asks for, in the units the request and the stop rules use.
import type { LatLon } from '../contract';
import { destPoint, haversineKm } from '../core/geo';

/** The viewport the page sends in `!3m2!1i<w>!2i<h>` and `!4f<fov>`. */
export const VIEW_W_PX = 1024;
export const VIEW_H_PX = 768;
export const FOV_DEG = 13.1;

/** Web Mercator ground resolution at zoom 0 on the equator. */
const METERS_PER_PX_Z0 = 156_543.033_92;

export const metersPerPixel = (zoom: number, lat: number): number => (METERS_PER_PX_Z0 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

/** Camera distance `!1d`: the height of the camera that shows the viewport at this zoom. */
export const spanMeters = (center: LatLon, zoom: number): number =>
  (VIEW_H_PX * metersPerPixel(zoom, center.lat)) / 2 / Math.tan((FOV_DEG * Math.PI) / 360);

export type Viewport = { readonly widthKm: number; readonly heightKm: number };

export const viewport = (center: LatLon, zoom: number): Viewport => {
  const m = metersPerPixel(zoom, center.lat);
  return { widthKm: (VIEW_W_PX * m) / 1000, heightKm: (VIEW_H_PX * m) / 1000 };
};

/** Radius of the cell's own disc: the circle through the corners of its viewport. */
export const discRadiusKm = (center: LatLon, zoom: number): number => {
  const v = viewport(center, zoom);
  return Math.hypot(v.widthKm, v.heightKm) / 2;
};

export const withinKm = (center: LatLon, point: LatLon, km: number): boolean => haversineKm(center, point) <= km;

/** Centers of the four quadrants of the viewport, NE, NW, SW, SE. Each is searched one zoom closer. */
export function quadrants(center: LatLon, zoom: number): readonly LatLon[] {
  const v = viewport(center, zoom);
  const dx = v.widthKm / 4;
  const dy = v.heightKm / 4;
  const d = Math.hypot(dx, dy);
  const bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
  return [bearing, -bearing, 180 + bearing, 180 - bearing].map((b) => destPoint(center, b, d));
}
