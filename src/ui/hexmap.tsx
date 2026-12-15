// The coverage map of an area run, drawn from RunView.cells. One hexagon per planned cell,
// its children smaller after a split. The state is written in the legend, never only in color.
import { useLanguage } from './i18n';
import { formatFor } from './format';
import type { UiLanguage } from '../contract';
import type { CellView } from '../contract';

export type HexState = 'done' | 'partial' | 'working' | 'retrying' | 'failed' | 'waiting';

const labels = (language: UiLanguage): Readonly<Record<HexState, string>> => {
  const { tr } = formatFor(language);
  return {
    done: tr('Searched'),
    partial: tr('Partly searched'),
    working: tr('Searching'),
    retrying: tr('Will retry'),
    failed: tr('Missing'),
    waiting: tr('Waiting'),
  };
};
const ORDER: readonly HexState[] = ['done', 'partial', 'working', 'retrying', 'failed', 'waiting'];

export type Hex = { readonly id: string; readonly depth: number; readonly x: number; readonly y: number; readonly state: HexState };

/** One state per cell across its keywords: activity first, then trouble, then progress. */
export function cellState(views: readonly CellView[]): HexState {
  const s = new Set(views.map((v) => v.state));
  if (s.has('working')) return 'working';
  if (s.has('failed')) return 'failed';
  if (s.has('retrying')) return 'retrying';
  if (s.size === 1 && s.has('done')) return 'done';
  return s.has('done') ? 'partial' : 'waiting';
}

const KM_PER_DEG = 111.2;

/** Cells grouped by id and projected to km around their mean center (north up). */
export function layout(cells: readonly CellView[]): { readonly hexes: readonly Hex[]; readonly radiusKm: number } {
  const byId = new Map<string, CellView[]>();
  for (const c of cells) byId.set(c.cell, [...(byId.get(c.cell) ?? []), c]);
  const groups = [...byId.entries()];
  if (groups.length === 0) return { hexes: [], radiusKm: 1 };
  const lat0 = groups.reduce((a, [, v]) => a + (v[0]?.center.lat ?? 0), 0) / groups.length;
  const lon0 = groups.reduce((a, [, v]) => a + (v[0]?.center.lon ?? 0), 0) / groups.length;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  const hexes = groups.map(([id, views]): Hex => {
    const c = views[0]?.center ?? { lat: lat0, lon: lon0 };
    return { id, depth: id.split('.').length - 1, x: (c.lon - lon0) * cos * KM_PER_DEG, y: -(c.lat - lat0) * KM_PER_DEG, state: cellState(views) };
  });
  // Pointy-top lattice: the nearest planned neighbour is one spacing away, and the hexagon's radius is spacing / sqrt 3.
  const roots = hexes.filter((h) => h.depth === 0);
  const a = roots[0];
  let spacing = Infinity;
  if (a !== undefined) for (const b of roots) if (b !== a) spacing = Math.min(spacing, Math.hypot(a.x - b.x, a.y - b.y));
  return { hexes, radiusKm: Number.isFinite(spacing) ? spacing / Math.sqrt(3) : 4 };
}

const corners = (x: number, y: number, r: number): string =>
  Array.from({ length: 6 }, (_, k) => {
    const t = (Math.PI / 180) * (60 * k - 30);
    return `${(x + r * Math.cos(t)).toFixed(2)},${(y + r * Math.sin(t)).toFixed(2)}`;
  }).join(' ');

export function HexMap({ cells, numbered, class: cls }: { readonly cells: readonly CellView[]; readonly numbered: boolean; readonly class?: string }) {
  const language = useLanguage();
  const { it } = formatFor(language);
  const names = labels(language);
  const { hexes, radiusKm: r } = layout(cells);
  if (hexes.length === 0) return null;
  const pad = r * 1.1;
  const minX = Math.min(...hexes.map((h) => h.x)) - pad;
  const maxX = Math.max(...hexes.map((h) => h.x)) + pad;
  const minY = Math.min(...hexes.map((h) => h.y)) - pad;
  const maxY = Math.max(...hexes.map((h) => h.y)) + pad;
  const counts = new Map<HexState, number>();
  for (const h of hexes) counts.set(h.state, (counts.get(h.state) ?? 0) + 1);
  const summary = ORDER.filter((s) => counts.has(s)).map((s) => it ? `${names[s]}: ${counts.get(s)}` : `${counts.get(s)} ${names[s].toLowerCase()}`).join(', ');
  return (
    <svg
      class={`hexmap ${cls ?? ''}`}
      viewBox={`${minX.toFixed(2)} ${minY.toFixed(2)} ${(maxX - minX).toFixed(2)} ${(maxY - minY).toFixed(2)}`}
      role="img"
      aria-label={it ? `Mappa della copertura, celle: ${hexes.length}. ${summary}` : `Coverage map, ${hexes.length} cells: ${summary}`}
    >
      {hexes.map((h) => {
        const size = (r / 2 ** h.depth) * 0.94;
        return (
          <g key={h.id} class={`cell s-${h.state}`}>
            <polygon points={corners(h.x, h.y, size)} vector-effect="non-scaling-stroke" />
            {numbered && h.state === 'failed' ? (
              <text x={h.x} y={h.y} font-size={size * 0.62} dy="0.35em">
                {h.id}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

export function HexLegend({ cells }: { readonly cells: readonly CellView[] }) {
  const language = useLanguage();
  const { tr } = formatFor(language);
  const names = labels(language);
  const present = new Set(layout(cells).hexes.map((h) => h.state));
  return (
    <ul class="legend" aria-label={tr('Map legend')}>
      {ORDER.filter((s) => present.has(s)).map((s) => (
        <li key={s}>
          <i class={`sw s-${s}`} aria-hidden="true" />
          {names[s]}
        </li>
      ))}
    </ul>
  );
}
