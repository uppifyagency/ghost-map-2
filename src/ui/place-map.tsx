import { useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PlaceKey } from '../contract';
import { fit, height, indexPlaces, latitudeAt, longitudeAt, markers, maxScale, move, project } from './place-map-geometry';
import type { MapPlace, View } from './place-map-geometry';
import { useFormat } from './format';
import './place-map.css';

type Props = { places: readonly MapPlace[]; onSelect: (key: PlaceKey) => void };
const pageSize = 8;
const name = (place: MapPlace) => place.title?.trim() || place.key;

function Grid({ view, width }: { view: View; width: number }) {
  const { it } = useFormat();
  const degrees = (value: number, digits: number) => Math.abs(value).toFixed(digits).replace('.', it ? ',' : '.');
  const lines = [];
  const precision = Math.max(0, Math.ceil(Math.log10(view.scale / 12000)));
  const step = Math.max(1, Math.min(80, width / 3, view.scale / 2 - 1));
  for (let offset = 0; offset <= width / 2 - 31; offset += step) {
    if (offset > 0 && step < (precision > 3 ? 73 : 61)) break;
    for (const dx of offset ? [-offset, offset] : [0]) {
      if (Math.abs(dx) > view.scale / 2) continue;
      const lon = longitudeAt(view.x + dx / view.scale);
      lines.push(<span class="pm-meridian" style={{ left: width / 2 + dx + 'px' }}>
        <span>{degrees(lon, precision)}°{lon < 0 ? (it ? 'O' : 'W') : 'E'}</span>
      </span>);
    }
  }
  for (const dy of [-80, -40, 0, 40, 80]) {
    const y = view.y + dy / view.scale;
    if (y < 0 || y > 1) continue;
    const lat = latitudeAt(y);
    lines.push(<span class="pm-parallel" style={{ top: height / 2 + dy + 'px' }}>
      <span>{degrees(lat, precision + 1)}°{lat < 0 ? 'S' : 'N'}</span>
    </span>);
  }
  return <div aria-hidden="true">{lines}</div>;
}

export function PlaceMap({ places, onSelect }: Props) {
  const { tr, it, count, coordinates, nextPage } = useFormat();
  const index = useMemo(() => indexPlaces(places), [places]);
  const plot = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const hint = useId();
  const [width, setWidth] = useState(240);
  const [camera, setCamera] = useState<View | null>(null);
  const [selected, setSelected] = useState<PlaceKey | null>(null);
  const [subset, setSubset] = useState<readonly MapPlace[] | null>(null);
  const [page, setPage] = useState(0);
  const drag = useRef<{ id: number; x: number; y: number; start: View } | null>(null);
  const home = useMemo(() => fit(index, width), [index, width]);
  const view = camera ?? home;
  const pins = useMemo(() => markers(index, view, width), [index, view, width]);
  const rows = subset ?? places;
  const start = page * pageSize;
  const mapped = index.points.length;
  const minScale = Math.min(home.scale, height - 56);

  useLayoutEffect(() => {
    const node = plot.current;
    if (!node) return;
    const resize = () => setWidth(Math.max(100, node.clientWidth));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mapped > 0]);

  useLayoutEffect(() => {
    setCamera(null);
    setSelected(null);
    setSubset(null);
    setPage(0);
    drag.current = null;
  }, [index]);

  function show(group: readonly MapPlace[] | null, nextPage = 0) {
    setSubset(group);
    setPage(nextPage);
    list.current?.focus();
  }

  function select(place: MapPlace) {
    setSelected(place.key);
    const point = project(place);
    if (point) setCamera({ ...point, scale: view.scale });
    onSelect(place.key);
  }

  function zoom(factor: number) {
    setCamera({ ...view, scale: Math.max(minScale, Math.min(maxScale, view.scale * factor)) });
  }

  function navigate(key: string) {
    switch (key) {
      case 'ArrowLeft': setCamera(move(view, -40, 0)); break;
      case 'ArrowRight': setCamera(move(view, 40, 0)); break;
      case 'ArrowUp': setCamera(move(view, 0, -40)); break;
      case 'ArrowDown': setCamera(move(view, 0, 40)); break;
      case '=':
      case '+': zoom(2); break;
      case '-': zoom(0.5); break;
      case 'Home': setCamera(null); break;
      default: return false;
    }
    return true;
  }

  if (!places.length) return <p class="place-map">{tr('No places to display.')}</p>;
  return <section class="place-map" aria-label={tr('Place map')}>
    <div class="pm-bar">
      <strong>{count(mapped)} {it ? 'sulla mappa' : 'mapped'}</strong>
      {index.missing.length > 0 && <button type="button" onClick={() => show(index.missing)}>
        {count(index.missing.length)} {it ? 'senza coordinate' : 'without coordinates'}
      </button>}
    </div>
    {mapped > 0 && <>
      <div class="pm-frame">
        <div ref={plot} class="pm-plot" role="group" tabIndex={0} aria-label={tr('Geographic grid')} aria-describedby={hint}
          style={{ height: height + 'px' }}
          onKeyDown={e => {
            if (!e.metaKey && !e.ctrlKey && !e.altKey && navigate(e.key)) e.preventDefault();
          }}
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0 || e.target !== e.currentTarget) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: view };
          }}
          onPointerMove={e => {
            const d = drag.current;
            if (d?.id === e.pointerId) setCamera(move(d.start, d.x - e.clientX, d.y - e.clientY));
          }}
          onLostPointerCapture={() => { drag.current = null; }}>
          <Grid view={view} width={width} />
          {pins.map(({ x, y, members }) => {
            const first = members[0];
            if (!first) return null;
            const size = members.length;
            const label = size === 1 ? name(first) : it
              ? `Mostra i ${count(size)} luoghi del gruppo` : `Show ${count(size)} places in this group`;
            return <button type="button" key={first.key} class="pm-pin" style={{ left: x + 'px', top: y + 'px' }}
              aria-label={label} title={label} aria-current={members.some(p => p.key === selected)}
              onClick={() => size === 1 ? select(first) : show(members)}>
              <span>{size > 1 ? (size > 999 ? '999+' : size) : ''}</span>
            </button>;
          })}
        </div>
      </div>
      <div class="pm-bar">
        <button type="button" aria-label={tr('Zoom out')} disabled={view.scale <= minScale} onClick={() => zoom(0.5)}>−</button>
        <button type="button" aria-label={tr('Zoom in')} disabled={view.scale >= maxScale} onClick={() => zoom(2)}>+</button>
        <button type="button" onClick={() => setCamera(null)}>{tr('Fit all')}</button>
        <span id={hint}>{tr('Drag or use arrows. Zoom with + / −. Home fits all.')}</span>
      </div>
    </>}
    <div ref={list} tabIndex={-1} role="group" aria-label={tr('Place list')}>
      <div class="pm-bar" aria-live="polite">
        <strong>{subset === index.missing ? tr('No coordinates') : subset ? tr('Group') : tr('All places')}</strong>
        <span>{count(start + 1)}–{count(Math.min(start + pageSize, rows.length))} {it ? 'di' : 'of'} {count(rows.length)}</span>
        {subset && <button type="button" onClick={() => show(null)}>{tr('Show all')}</button>}
      </div>
      <ul aria-label={tr('Places')}>
        {rows.slice(start, start + pageSize).map(place => <li key={place.key}>
          <button type="button" aria-current={selected === place.key} onClick={() => select(place)}>
            <b>{name(place)}</b>
            {place.title?.trim() && <span class="pm-key">{place.key}</span>}
            <span>{project(place) ? coordinates(place.latitude, place.longitude, 5) : tr('No coordinates')}</span>
          </button>
        </li>)}
      </ul>
      {rows.length > pageSize && <div class="pm-bar">
        <button type="button" disabled={!page} onClick={() => show(subset, page - 1)}>{tr('Previous')}</button>
        <button type="button" disabled={start + pageSize >= rows.length} onClick={() => show(subset, page + 1)}>{nextPage}</button>
      </div>}
    </div>
  </section>;
}
