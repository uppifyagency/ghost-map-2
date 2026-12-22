// Contact status, note and tags in the library: written on one business or on several selected ones,
// and filtered on. The worker keeps the rows; the panel keeps only the selection and unsaved notes.
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  ANNOTATION_LIMITS,
  CONTACT_STATUSES,
  type AnnotationEdit,
  type ContactStatus,
  type LibraryFilter,
  type LibraryPage,
  type LibraryRow,
  type PlaceKey,
  type UiLanguage,
} from '../contract';
import { usePanel } from './context';
import { formatFor, useFormat } from './format';
import { useLanguage } from './i18n';
import { Button } from './widgets';
import './annotations.css';

const STATUS_TEXT: Readonly<Record<ContactStatus, { readonly en: string; readonly it: string }>> = {
  'to-contact': { en: 'To contact', it: 'Da contattare' },
  contacted: { en: 'Contacted', it: 'Contattata' },
  replied: { en: 'Replied', it: 'Ha risposto' },
  customer: { en: 'Customer', it: 'Cliente' },
  'not-interested': { en: 'Not interested', it: 'Non interessata' },
};
export const statusText = (status: ContactStatus, language: UiLanguage): string => STATUS_TEXT[status][language];

const isStatus = (v: string): v is ContactStatus => CONTACT_STATUSES.some((s) => s === v);
const tagKey = (tag: string): string => tag.trim().replace(/\s+/g, ' ').toLowerCase();

// ---- rules the panel checks before it asks ---------------------------------------------

export type TagProblem = 'empty' | 'long' | 'full';

/** Why a tag cannot be added to a business that already has `tags`, or null when it can. */
export function tagProblem(tag: string, tags: readonly string[]): TagProblem | null {
  const t = tag.trim().replace(/\s+/g, ' ');
  if (t === '') return 'empty';
  if (t.length > ANNOTATION_LIMITS.tagChars) return 'long';
  if (!tags.some((x) => tagKey(x) === tagKey(t)) && tags.length >= ANNOTATION_LIMITS.tags) return 'full';
  return null;
}

export function tagProblemText(problem: TagProblem, language: UiLanguage): string {
  const it = language === 'it';
  const { count } = formatFor(language);
  switch (problem) {
    case 'empty':
      return it ? 'Scrivi un’etichetta.' : 'Type a tag first.';
    case 'long':
      return it ? `Un’etichetta può avere al massimo ${count(ANNOTATION_LIMITS.tagChars)} caratteri. Accorciala.` : `A tag holds up to ${count(ANNOTATION_LIMITS.tagChars)} characters. Shorten it.`;
    case 'full':
      return it ? `Un’attività può avere al massimo ${count(ANNOTATION_LIMITS.tags)} etichette. Togline una prima.` : `A business can have up to ${count(ANNOTATION_LIMITS.tags)} tags. Remove one first.`;
  }
}

/** Characters over the note limit, counted as the worker counts them (trimmed). */
export const noteExcess = (text: string): number => Math.max(0, text.trim().length - ANNOTATION_LIMITS.noteChars);

/** The keys still shown by the filter, in the order picked, and how many were dropped. */
export function keepShown(picked: ReadonlySet<PlaceKey>, shown: readonly PlaceKey[]): { readonly kept: ReadonlySet<PlaceKey>; readonly dropped: number } {
  const visible = new Set(shown);
  const kept = new Set([...picked].filter((k) => visible.has(k)));
  return { kept, dropped: picked.size - kept.size };
}

// ---- unsaved notes ----------------------------------------------------------------------

/** Where the panel keeps a note being typed, so a redraw, a collapse or a closed panel does not lose it. */
export type DraftStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
const DRAFT_PREFIX = 'gm2.note-draft.';

const defaultStore = (): DraftStore | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function noteDrafts(store: DraftStore | null = defaultStore()) {
  return {
    read(key: PlaceKey): string | null {
      return store?.getItem(DRAFT_PREFIX + key) ?? null;
    },
    /** Keeps the text, or forgets it when it is what is already saved. */
    write(key: PlaceKey, text: string, saved: string): void {
      if (text.trim() === saved.trim()) store?.removeItem(DRAFT_PREFIX + key);
      else store?.setItem(DRAFT_PREFIX + key, text);
    },
    clear(key: PlaceKey): void {
      store?.removeItem(DRAFT_PREFIX + key);
    },
    /** With the archive gone, a draft would be text about a business that no longer exists. */
    clearAll(): void {
      if (store === null) return;
      const keys = Array.from({ length: store.length }, (_, i) => store.key(i));
      for (const k of keys) if (k?.startsWith(DRAFT_PREFIX)) store.removeItem(k);
    },
  };
}
const drafts = noteDrafts();

// ---- filters ----------------------------------------------------------------------------

type Contact = NonNullable<LibraryFilter['contact']>;

export function ContactFilters({ filter, tags, onChange }: {
  readonly filter: LibraryFilter;
  readonly tags: readonly string[];
  readonly onChange: (patch: Partial<LibraryFilter>) => void;
}) {
  const language = useLanguage();
  const { it } = formatFor(language);
  const contact = filter.contact ?? 'all';
  const tag = filter.tag ?? '';
  const known = tag === '' || tags.some((t) => tagKey(t) === tagKey(tag));
  return (
    <div class="lib-controls">
      <select class="text" aria-label={it ? 'Filtra per stato del contatto' : 'Filter by contact status'} value={contact} onChange={(e) => {
        const v = e.currentTarget.value;
        const next: Contact | null = v === 'all' || v === 'none' ? v : isStatus(v) ? v : null;
        if (next !== null) onChange({ contact: next });
      }}>
        <option value="all">{it ? 'Ogni stato del contatto' : 'Any contact status'}</option>
        <option value="none">{it ? 'Senza stato' : 'No status'}</option>
        {CONTACT_STATUSES.map((s) => <option key={s} value={s}>{statusText(s, language)}</option>)}
      </select>
      <select class="text" aria-label={it ? 'Filtra per etichetta' : 'Filter by tag'} value={tag} disabled={tags.length === 0 && tag === ''} onChange={(e) => onChange({ tag: e.currentTarget.value })}>
        <option value="">{tags.length === 0 && tag === '' ? (it ? 'Nessuna etichetta' : 'No tags yet') : it ? 'Ogni etichetta' : 'Any tag'}</option>
        {!known && <option value={tag}>{tag}</option>}
        {tags.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
    </div>
  );
}

// ---- selection --------------------------------------------------------------------------

export type Picker = {
  readonly picked: ReadonlySet<PlaceKey>;
  readonly toggle: (key: PlaceKey, on: boolean) => void;
  readonly pick: (keys: readonly PlaceKey[]) => void;
  readonly clear: () => void;
  /** Picked businesses the filter stopped showing, unselected so no action reaches them. */
  readonly dropped: number;
};

/** The businesses picked for a bulk change. Only ever keys the current filter shows. */
export function usePicker(data: LibraryPage | null): Picker {
  const [picked, setPicked] = useState<ReadonlySet<PlaceKey>>(new Set());
  const [dropped, setDropped] = useState(0);
  const points = data?.points;
  useEffect(() => {
    if (points === undefined) return;
    const r = keepShown(picked, points.map((p) => p.key));
    if (r.dropped > 0) {
      setPicked(r.kept);
      setDropped(r.dropped);
    }
  }, [points]);
  return {
    picked,
    dropped,
    toggle: (key, on) => {
      setDropped(0);
      setPicked((s) => {
        const next = new Set(s);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      });
    },
    pick: (keys) => {
      setDropped(0);
      setPicked(new Set(keys));
    },
    clear: () => {
      setDropped(0);
      setPicked(new Set());
    },
  };
}

export function PickBox({ picker, row }: { readonly picker: Picker; readonly row: LibraryRow }) {
  const { it } = useFormat();
  const name = row.place.title || row.place.websiteDomain || row.place.key;
  return (
    <input type="checkbox" class="pick-box" checked={picker.picked.has(row.place.key)}
      aria-label={it ? `Seleziona ${name}` : `Select ${name}`} onChange={(e) => picker.toggle(row.place.key, e.currentTarget.checked)} />
  );
}

/** Status, tags and an unsaved note, under the business name in the list. */
export function RowMarks({ row }: { readonly row: LibraryRow }) {
  const language = useLanguage();
  const { it } = formatFor(language);
  const a = row.annotation;
  const draft = drafts.read(row.place.key) !== null;
  if (a === undefined && !draft) return null;
  return (
    <span class="row-marks">
      {a?.status != null && <span class={`contact-status s-${a.status}`}>{statusText(a.status, language)}</span>}
      {a?.tags.map((t) => <span key={t} class="tag-chip">{t}</span>)}
      {a !== undefined && a.note !== '' && <span class="row-note" title={a.note}>{it ? 'Nota' : 'Note'}</span>}
      {draft && <span class="row-draft">{it ? 'Nota non salvata' : 'Unsaved note'}</span>}
    </span>
  );
}

/** The bar that changes every picked business at once. It sits after the list, so opening it moves no row under the pointer. */
export function BulkBar({ picker, data }: { readonly picker: Picker; readonly data: LibraryPage }) {
  const p = usePanel();
  const language = useLanguage();
  const { it, count } = formatFor(language);
  const [status, setStatus] = useState<ContactStatus | 'clear' | ''>('');
  const [tag, setTag] = useState('');
  const [error, setError] = useState('');
  const n = picker.picked.size;
  const all = data.points.length;
  const selectAll = () => {
    setError('');
    if (all > ANNOTATION_LIMITS.places) {
      setError(it
        ? `Questo filtro mostra ${count(all)} attività. Se ne possono cambiare al massimo ${count(ANNOTATION_LIMITS.places)} insieme: restringi il filtro.`
        : `This filter shows ${count(all)} businesses. Up to ${count(ANNOTATION_LIMITS.places)} can be changed at once: narrow the filter.`);
      return;
    }
    picker.pick(data.points.map((pt) => pt.key));
  };
  const apply = async (edit: AnnotationEdit, done: (language: UiLanguage, n: number) => string) => {
    setError('');
    const shown = keepShown(picker.picked, data.points.map((pt) => pt.key));
    const keys = [...shown.kept];
    if (keys.length === 0) return;
    if (keys.length > ANNOTATION_LIMITS.places) {
      setError(it ? `Seleziona al massimo ${count(ANNOTATION_LIMITS.places)} attività.` : `Select up to ${count(ANNOTATION_LIMITS.places)} businesses.`);
      return;
    }
    const r = await p.send({ type: 'annotate', placeKeys: keys, edit }, 'bulk-annotate');
    if (!r.ok) {
      if (/up to \d+ tags/.test(r.error.message)) {
        setError(it
          ? `Alcune attività selezionate hanno già ${count(ANNOTATION_LIMITS.tags)} etichette. Togline una da quelle attività, poi riprova.`
          : `Some selected businesses already have ${count(ANNOTATION_LIMITS.tags)} tags. Remove one from them, then try again.`);
      }
      return;
    }
    p.notify({ tone: 'ok', text: (lang) => done(lang, keys.length) });
    picker.clear();
    setTag('');
    setStatus('');
  };
  const addOrRemove = (remove: boolean) => {
    const problem = tagProblem(tag, []);
    if (problem !== null) {
      setError(tagProblemText(problem, language));
      return;
    }
    const t = tag.trim().replace(/\s+/g, ' ');
    void apply(remove ? { removeTags: [t] } : { addTags: [t] }, (lang, k) => lang === 'it'
      ? `Etichetta “${t}” ${remove ? 'tolta da' : 'aggiunta a'} ${formatFor(lang).count(k)} attività.`
      : `Tag “${t}” ${remove ? 'removed from' : 'added to'} ${formatFor(lang).plural(k, 'business', 'businesses')}.`);
  };
  return (
    <section class={`bulk-bar${n > 0 ? ' on' : ''}`} aria-label={it ? 'Attività selezionate' : 'Selected businesses'}>
      <div class="lib-controls">
        <strong role="status">{n === 0 ? (it ? 'Nessuna attività selezionata' : 'No business selected') : it ? `Selezionate: ${count(n)}` : `${count(n)} selected`}</strong>
        {n < all && <Button label={it ? `Seleziona tutte in questo filtro (${count(all)})` : `Select all in this filter (${count(all)})`} kind="link" onClick={selectAll} />}
        {n > 0 && <Button label={it ? 'Deseleziona' : 'Clear selection'} kind="link" onClick={picker.clear} />}
      </div>
      {picker.dropped > 0 && <p class="help" role="status">{it
        ? `${count(picker.dropped)} attività selezionate non sono più in questo filtro e sono state deselezionate.`
        : `${formatFor(language).plural(picker.dropped, 'selected business', 'selected businesses')} no longer in this filter, so unselected.`}</p>}
      {n > 0 && <>
        <div class="lib-controls">
          <select class="text" aria-label={it ? 'Stato per le selezionate' : 'Status for the selected'} value={status} onChange={(e) => {
            const v = e.currentTarget.value;
            setStatus(v === 'clear' ? 'clear' : isStatus(v) ? v : '');
          }}>
            <option value="">{it ? 'Scegli uno stato…' : 'Choose a status…'}</option>
            {CONTACT_STATUSES.map((s) => <option key={s} value={s}>{statusText(s, language)}</option>)}
            <option value="clear">{it ? 'Nessuno stato' : 'No status'}</option>
          </select>
          <Button label={it ? 'Applica stato' : 'Set status'} kind="tinted" disabled={status === ''} busy={p.pending === 'bulk-annotate'} onClick={() => {
            if (status === '') return;
            const value = status === 'clear' ? null : status;
            void apply({ status: value }, (lang, k) => {
              const label = value === null ? (lang === 'it' ? 'nessuno stato' : 'no status') : statusText(value, lang);
              return lang === 'it' ? `Stato “${label}” su ${formatFor(lang).count(k)} attività.` : `${formatFor(lang).plural(k, 'business', 'businesses')} set to “${label}”.`;
            });
          }} />
        </div>
        <div class="lib-controls">
          <input class="text" type="text" aria-label={it ? 'Etichetta per le selezionate' : 'Tag for the selected'} placeholder={it ? 'Etichetta' : 'Tag'}
            value={tag} onInput={(e) => {
              setTag(e.currentTarget.value);
              setError('');
            }} />
          <Button label={it ? 'Aggiungi etichetta' : 'Add tag'} kind="tinted" busy={p.pending === 'bulk-annotate'} onClick={() => addOrRemove(false)} />
          <Button label={it ? 'Togli etichetta' : 'Remove tag'} busy={p.pending === 'bulk-annotate'} onClick={() => addOrRemove(true)} />
        </div>
      </>}
      {error !== '' && <p class="field-error" role="alert">{error}</p>}
    </section>
  );
}

// ---- one business -----------------------------------------------------------------------

export function ContactEditor({ row }: { readonly row: LibraryRow }) {
  const p = usePanel();
  const language = useLanguage();
  const { it, count } = formatFor(language);
  const key = row.place.key;
  const a = row.annotation;
  const saved = a?.note ?? '';
  const tags = a?.tags ?? [];
  const [text, setText] = useState(() => drafts.read(key) ?? saved);
  const [dirty, setDirty] = useState(() => drafts.read(key) !== null);
  const [tag, setTag] = useState('');
  const [error, setError] = useState('');
  const latest = useRef({ dirty, name: row.place.title || row.place.websiteDomain || key });
  latest.current = { dirty, name: row.place.title || row.place.websiteDomain || key };
  useEffect(() => {
    if (!dirty) setText(saved);
  }, [saved]);
  useEffect(() => () => {
    const { dirty: unsaved, name } = latest.current;
    if (unsaved) p.notify({ tone: 'ok', text: (lang) => lang === 'it' ? `La nota per ${name} non è salvata: resta come bozza finché non la salvi o la scarti.` : `The note for ${name} is not saved: it stays as a draft until you save or discard it.` });
  }, []);
  const send = async (edit: AnnotationEdit): Promise<boolean> => {
    setError('');
    const r = await p.send({ type: 'annotate', placeKeys: [key], edit }, `annotate-${key}`);
    return r.ok;
  };
  const excess = noteExcess(text);
  const busy = p.pending === `annotate-${key}`;
  const addTag = async () => {
    const problem = tagProblem(tag, tags);
    if (problem !== null) {
      setError(tagProblemText(problem, language));
      return;
    }
    if (await send({ addTags: [tag] })) setTag('');
  };
  const saveNote = async () => {
    if (excess > 0) return;
    if (await send({ note: text })) {
      drafts.clear(key);
      setDirty(false);
      setText(text.trim());
    }
  };
  const discard = () => {
    drafts.clear(key);
    setDirty(false);
    setText(saved);
  };
  const noteId = `note-${key}`;
  return (
    <section class="contact-editor" aria-label={it ? 'Gestione del contatto' : 'Contact management'}>
      <label>{it ? 'Stato del contatto' : 'Contact status'}
        <select class="text" value={a?.status ?? ''} disabled={busy} onChange={(e) => {
          const v = e.currentTarget.value;
          void send({ status: isStatus(v) ? v : null });
        }}>
          <option value="">{it ? 'Nessuno stato' : 'No status'}</option>
          {CONTACT_STATUSES.map((s) => <option key={s} value={s}>{statusText(s, language)}</option>)}
        </select>
      </label>
      <div>
        <span class="label">{it ? 'Etichette' : 'Tags'}</span>
        <ul class="tag-list">
          {tags.length === 0 && <li class="help">{it ? 'Nessuna etichetta.' : 'No tags.'}</li>}
          {tags.map((t) => (
            <li key={t} class="tag-chip">{t}
              <button type="button" aria-label={it ? `Togli l’etichetta ${t}` : `Remove tag ${t}`} disabled={busy} onClick={() => void send({ removeTags: [t] })}>×</button>
            </li>
          ))}
        </ul>
        <form class="lib-controls" onSubmit={(e) => {
          e.preventDefault();
          void addTag();
        }}>
          <input class="text" type="text" aria-label={it ? 'Nuova etichetta' : 'New tag'} placeholder={it ? 'Nuova etichetta' : 'New tag'} value={tag} onInput={(e) => {
            setTag(e.currentTarget.value);
            setError('');
          }} />
          <Button label={it ? 'Aggiungi' : 'Add tag'} type="submit" kind="tinted" busy={busy} />
        </form>
        {error !== '' && <p class="field-error" role="alert">{error}</p>}
      </div>
      <div>
        <label class="label" for={noteId}>{it ? 'Nota' : 'Note'}</label>
        {dirty && <p class="help" role="status">{it ? 'Nota non ancora salvata.' : 'This note is not saved yet.'}</p>}
        <textarea id={noteId} class="text" rows={4} value={text} aria-invalid={excess > 0} onInput={(e) => {
          const v = e.currentTarget.value;
          setText(v);
          const changed = v.trim() !== saved.trim();
          setDirty(changed);
          drafts.write(key, v, saved);
        }} />
        <small class={excess > 0 ? 'field-error' : undefined}>{count(text.trim().length)} / {count(ANNOTATION_LIMITS.noteChars)}</small>
        {excess > 0 && <p class="field-error" role="alert">{it
          ? `Una nota può avere al massimo ${count(ANNOTATION_LIMITS.noteChars)} caratteri. Togline ${count(excess)} per salvarla.`
          : `A note holds up to ${count(ANNOTATION_LIMITS.noteChars)} characters. Remove ${count(excess)} to save it.`}</p>}
        <div class="lib-controls">
          <Button label={it ? 'Salva nota' : 'Save note'} kind="tinted" icon="check" disabled={!dirty || excess > 0} busy={busy} onClick={() => void saveNote()} />
          {dirty && <Button label={it ? 'Scarta modifiche' : 'Discard changes'} kind="link" onClick={discard} />}
        </div>
      </div>
    </section>
  );
}
