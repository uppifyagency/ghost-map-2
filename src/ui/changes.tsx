// What changed about a saved business, and the library filter for businesses that changed lately.
import { useEffect, useState } from 'preact/hooks';
import { CHANGE_LIMITS, type PlaceChange, type PlaceKey, type TrackedField } from '../contract';
import { usePanel } from './context';
import { useFormat } from './format';
import { errorText, useLanguage } from './i18n';

const FIELDS: Readonly<Record<TrackedField, readonly [string, string]>> = {
  title: ['Name', 'Nome'],
  rating: ['Rating', 'Voto'],
  reviewCount: ['Reviews', 'Recensioni'],
  phone: ['Phone', 'Telefono'],
  website: ['Website', 'Sito'],
  openStatus: ['Open state', 'Stato di apertura'],
};

/** The history of one business, newest first, read again after every change to the archive. */
export function PlaceChanges({ placeKey }: { readonly placeKey: PlaceKey }) {
  const language = useLanguage();
  const { it, date, count } = useFormat();
  const p = usePanel();
  const [state, setState] = useState<{ rows: readonly PlaceChange[] } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    void p.send({ type: 'place-changes', placeKey }).then((reply) => {
      if (live) setState(reply.ok ? { rows: reply.value.changes } : { error: reply.error.message });
    });
    return () => { live = false; };
  }, [placeKey, p.snapshot.epoch, p.snapshot.seq]);
  const value = (c: PlaceChange, v: string | number): string =>
    c.field === 'rating' && typeof v === 'number' ? v.toLocaleString(it ? 'it-IT' : 'en-US', { minimumFractionDigits: 1 })
      : typeof v === 'number' ? count(v) : v;
  const title = it ? 'Cambiamenti' : 'Changes';
  if (state === null) return null;
  if ('error' in state) return <section class="lib-changes" aria-label={title}><p role="alert">{errorText(state.error, language)}</p></section>;
  return <section class="lib-changes" aria-label={title}>
    <strong>{title}</strong>
    {state.rows.length === 0
      ? <p>{it ? 'Nessun cambiamento visto dalle ricerche.' : 'No change seen by the searches.'}</p>
      : <ol>{state.rows.map((c) => <li key={`${c.at}:${c.field}`} data-field={c.field}>
        <small>{date(c.at)}</small>
        <span><b>{FIELDS[c.field][it ? 1 : 0]}</b> · <del>{value(c, c.from)}</del> → <ins>{value(c, c.to)}</ins></span>
      </li>)}</ol>}
    {state.rows.length >= CHANGE_LIMITS.perPlace && <small>{it ? `Solo gli ultimi ${CHANGE_LIMITS.perPlace}.` : `Only the latest ${CHANGE_LIMITS.perPlace}.`}</small>}
  </section>;
}

/** The "recently changed" box of the library filters. */
export function ChangedFilter({ checked, onChange }: { readonly checked: boolean; readonly onChange: (changed: boolean) => void }) {
  const { it } = useFormat();
  const days = CHANGE_LIMITS.recentDays;
  return <label title={it ? `Un nome, voto, numero di recensioni, telefono, sito o stato di apertura diverso negli ultimi ${days} giorni` : `A different name, rating, review count, phone, website or open state in the last ${days} days`}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
    {it ? 'Cambiate di recente' : 'Recently changed'}
  </label>;
}
