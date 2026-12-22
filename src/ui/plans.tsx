// Saved searches, the queue of area searches, and the columns of the places CSV.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { SAVED_NAME_MAX, type AreaConfig, type CsvColumnChoice, type SavedSearch, type SearchPlans, type Snapshot, type UiLanguage } from '../contract';
import { rectSizeKm } from '../core/geo';
import { usePanel } from './context';
import { formatFor } from './format';
import { errorText, useLanguage } from './i18n';
import { Icon } from './icons';
import { Button, SheetShell } from './widgets';
import './plans.css';

const NO_PLANS: SearchPlans = { saved: [], queue: [], columns: [], choice: null };

export const plansOf = (snapshot: { readonly plans?: SearchPlans }): SearchPlans => snapshot.plans ?? NO_PLANS;

/** Where and what, in one line: "15 km around Modena · plumber, electrician". */
export function searchLine(language: UiLanguage, c: AreaConfig): string {
  const { it, areaLabel } = formatFor(language);
  const what = c.keywords.join(', ');
  switch (c.shape.kind) {
    case 'circle':
      return `${c.shape.radiusKm} km ${it ? 'intorno a' : 'around'} ${c.label} · ${what}`;
    case 'rect': {
      const { widthKm, heightKm } = rectSizeKm(c.shape.bounds);
      return `${widthKm.toFixed(1)} × ${heightKm.toFixed(1)} km · ${areaLabel(c)} · ${what}`;
    }
  }
}

/** A short name to offer when saving: the place and the first keyword. */
export function suggestedName(language: UiLanguage, c: AreaConfig): string {
  const { areaLabel } = formatFor(language);
  const more = c.keywords.length > 1 ? ` +${c.keywords.length - 1}` : '';
  return `${areaLabel(c)} · ${c.keywords[0]}${more}`.slice(0, SAVED_NAME_MAX);
}

/** True while an area search runs or is paused: a new one then waits in the queue. */
export function areaBusy(snapshot: Snapshot): boolean {
  return snapshot.runs.some((rv) => rv.run.config.kind === 'area' && (rv.run.status === 'running' || rv.run.status === 'paused'));
}

export function queuedText(language: UiLanguage, position: number): string {
  return language === 'it'
    ? `In coda, posizione ${position}. Parte da sola quando finisce la ricerca in corso.`
    : `Queued, number ${position}. It starts by itself when the current area search ends.`;
}

// ---- Queue on the home page -------------------------------------------------------------

export function QueueSection() {
  const language = useLanguage();
  const { it } = formatFor(language);
  const p = usePanel();
  const { queue } = plansOf(p.snapshot);
  if (queue.length === 0) return null;
  return (
    <section aria-labelledby="sec-queue">
      <h2 class="sec" id="sec-queue">
        {it ? 'In coda' : 'Queued'}
      </h2>
      <div class="card">
        <p class="queue-note">{it ? 'Partono da sole, una alla volta, quando finisce la ricerca di zona in corso. Non partono mentre è in pausa.' : 'They start by themselves, one at a time, when the current area search ends. Not while it is paused.'}</p>
        <ol class="plan-list">
          {queue.map((q, i) => (
            <li key={q.id}>
              <span class="plan-n" aria-hidden="true">
                {i + 1}
              </span>
              <span class="plan-text">
                <b>{formatFor(language).areaLabel(q.config)}</b>
                <span>{searchLine(language, q.config)}</span>
              </span>
              <Button
                label={it ? `Togli dalla coda: ${q.config.label}` : `Remove from queue: ${q.config.label}`}
                icon="close"
                iconOnly
                kind="quiet"
                busy={p.pending === `unqueue-${q.id}`}
                onClick={() => void p.send({ type: 'unqueue-search', id: q.id }, `unqueue-${q.id}`)}
              />
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// ---- Saved searches ---------------------------------------------------------------------

function SavedRow({ search }: { readonly search: SavedSearch }) {
  const language = useLanguage();
  const { tr, it } = formatFor(language);
  const p = usePanel();
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view');
  const [name, setName] = useState(search.name);
  const [error, setError] = useState<string | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const opened = useRef(false);
  const busy = areaBusy(p.snapshot);
  useEffect(() => {
    // Focus follows the row into each mode, and back to its first button.
    if (!opened.current) {
      opened.current = true;
      return;
    }
    row.current?.querySelector<HTMLElement>('[data-autofocus], input, button')?.focus();
  }, [mode]);
  const inputId = `saved-name-${search.id}`;
  const launch = (): void => {
    void p.send({ type: 'queue-search', config: search.config }, `launch-${search.id}`).then((r) => {
      if (!r.ok) return;
      const outcome = r.value;
      p.notify({
        tone: 'ok',
        text: (lang) => (outcome.tag === 'started' ? (lang === 'it' ? `Ricerca avviata: ${search.name}.` : `Search started: ${search.name}.`) : queuedText(lang, outcome.position)),
      });
      p.close();
    });
  };
  const rename = (): void => {
    void p.send({ type: 'rename-search', id: search.id, name }, `rename-${search.id}`).then((r) => {
      if (r.ok) {
        setMode('view');
        setError(null);
      } else setError(r.error.message);
    });
  };
  if (mode === 'rename') {
    return (
      <li class="saved-edit" ref={row}>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            rename();
          }}
        >
          <label for={inputId}>{it ? `Nuovo nome per ${search.name}` : `New name for ${search.name}`}</label>
          <input id={inputId} class="text" value={name} maxLength={SAVED_NAME_MAX} autocomplete="off" aria-invalid={error !== null} data-autofocus="" onInput={(e) => setName(e.currentTarget.value)} />
          {error === null ? null : (
            <p class="field-error" role="alert">
              {errorText(error, language)}
            </p>
          )}
          <div class="saved-buttons">
            <Button label={tr('Cancel')} kind="glassy" onClick={() => { setMode('view'); setName(search.name); setError(null); }} />
            <Button label={it ? 'Rinomina' : 'Rename'} type="submit" icon="check" kind="tinted" busy={p.pending === `rename-${search.id}`} />
          </div>
        </form>
      </li>
    );
  }
  return (
    <li ref={row}>
      <span class="plan-text">
        <b>{search.name}</b>
        <span>{searchLine(language, search.config)}</span>
      </span>
      {mode === 'delete' ? (
        <div class="saved-buttons" role="group" aria-label={it ? `Eliminare ${search.name}?` : `Delete ${search.name}?`}>
          <Button label={tr('Cancel')} kind="glassy" autofocus onClick={() => setMode('view')} />
          <Button
            label={it ? 'Elimina' : 'Delete'}
            icon="trash"
            kind="danger-fill"
            busy={p.pending === `delete-${search.id}`}
            onClick={() => void p.send({ type: 'delete-search', id: search.id }, `delete-${search.id}`)}
          />
        </div>
      ) : (
        <div class="saved-buttons">
          <Button label={it ? `Rinomina ${search.name}` : `Rename ${search.name}`} icon="file" iconOnly kind="quiet" onClick={() => setMode('rename')} />
          <Button label={it ? `Elimina ${search.name}` : `Delete ${search.name}`} icon="trash" iconOnly kind="quiet" onClick={() => setMode('delete')} />
          <Button
            label={busy ? (it ? 'Metti in coda' : 'Queue') : it ? 'Avvia' : 'Start'}
            icon="search"
            kind="tinted"
            busy={p.pending === `launch-${search.id}`}
            describedBy={`saved-${search.id}`}
            onClick={launch}
          />
        </div>
      )}
      <span id={`saved-${search.id}`} hidden>
        {search.name}
      </span>
    </li>
  );
}

export function SavedSheet() {
  const language = useLanguage();
  const { tr, it } = formatFor(language);
  const p = usePanel();
  const { saved } = plansOf(p.snapshot);
  return (
    <SheetShell titleId="sheet-saved-title" title={it ? 'Ricerche salvate' : 'Saved searches'} icon="search" onClose={p.close}>
      {saved.length === 0 ? (
        <p>{it ? 'Nessuna ricerca salvata. In una ricerca di zona, o nella vista di Maps, premi Salva ricerca per ritrovarla qui.' : 'No saved searches yet. In an area search, or a Maps view search, press Save search to keep it here.'}</p>
      ) : (
        <>
          {areaBusy(p.snapshot) ? <p class="queue-note">{it ? 'Una ricerca di zona è in corso: quella che avvii aspetta in coda.' : 'An area search is under way: the one you start waits in the queue.'}</p> : null}
          <ul class="plan-list saved-list">
            {saved.map((s) => (
              <SavedRow key={s.id} search={s} />
            ))}
          </ul>
        </>
      )}
      <div class="sheet-actions">
        <Button label={tr('Close')} kind="glassy" onClick={p.close} />
      </div>
    </SheetShell>
  );
}

export function SaveSearchSheet({ config, name: initial }: { readonly config: AreaConfig; readonly name: string }) {
  const language = useLanguage();
  const { tr, it } = formatFor(language);
  const p = usePanel();
  const [name, setName] = useState(initial);
  const [taken, setTaken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = (replace: boolean): void => {
    void p.send({ type: 'save-search', name, config, replace }, 'save-search').then((r) => {
      if (r.ok) {
        const saved = r.value.search.name;
        p.notify({ tone: 'ok', text: (lang) => (lang === 'it' ? `Ricerca salvata: ${saved}.` : `Search saved: ${saved}.`) });
        p.close();
      } else if (r.error.code === 'conflict') {
        setTaken(name.trim());
        setError(null);
      } else setError(r.error.message);
    });
  };
  return (
    <SheetShell titleId="sheet-save-search-title" title={it ? 'Salva ricerca' : 'Save search'} icon="search" onClose={p.close}>
      <p class="muted">{searchLine(language, config)}</p>
      <form
        class="area-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
      >
        <label for="save-search-name">{it ? 'Nome' : 'Name'}</label>
        <input
          id="save-search-name"
          class="text"
          value={name}
          maxLength={SAVED_NAME_MAX}
          autocomplete="off"
          aria-invalid={taken !== null || error !== null}
          aria-describedby="save-search-help"
          onInput={(e) => {
            setName(e.currentTarget.value);
            setTaken(null);
            setError(null);
          }}
        />
        <p id="save-search-help" class="help">
          {it ? 'Salva la zona, le parole chiave e la distanza fra le celle. Una vista di Maps resta il rettangolo di adesso.' : 'Keeps the area, the keywords and the cell spacing. A Maps view keeps the rectangle it has now.'}
        </p>
        {taken !== null ? (
          <p class="field-error" role="alert">
            {it ? `Esiste già una ricerca salvata con il nome ${taken}. Cambia nome, oppure sostituiscila.` : `A saved search is already called ${taken}. Change the name, or replace it.`}
          </p>
        ) : null}
        {error !== null ? (
          <p class="field-error" role="alert">
            {errorText(error, language)}
          </p>
        ) : null}
        <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      </form>
      <div class="sheet-actions">
        <Button label={tr('Cancel')} kind="glassy" onClick={p.close} />
        {taken !== null ? (
          <Button label={it ? 'Sostituisci' : 'Replace'} icon="refresh" kind="danger" busy={p.pending === 'save-search'} onClick={() => save(true)} />
        ) : (
          <Button label={tr('Save')} icon="check" kind="tinted" disabled={name.trim() === ''} busy={p.pending === 'save-search'} onClick={() => save(false)} />
        )}
      </div>
    </SheetShell>
  );
}

// ---- CSV columns ------------------------------------------------------------------------

type ColumnRow = { readonly header: string; readonly on: boolean; readonly isNew: boolean };

/** The rows the picker starts from: the choice first, in its order, then the rest in the default order. */
export function columnRows(all: readonly string[], choice: CsvColumnChoice | null): ColumnRow[] {
  if (choice === null) return all.map((header) => ({ header, on: true, isNew: false }));
  const known = new Set(all);
  const seen = new Set(choice.seen);
  const chosen = choice.chosen.filter((h) => known.has(h));
  const picked = new Set(chosen);
  return [
    ...chosen.map((header) => ({ header, on: true, isNew: false })),
    ...all.filter((h) => !picked.has(h)).map((header) => ({ header, on: false, isNew: !seen.has(header) })),
  ];
}

/** What to save: null when the rows are every column in the default order, so a later column still appears. */
export function choiceOf(all: readonly string[], rows: readonly ColumnRow[]): readonly string[] | null {
  const chosen = rows.filter((r) => r.on).map((r) => r.header);
  const isDefault = chosen.length === all.length && chosen.every((h, i) => h === all[i]);
  return isDefault ? null : chosen;
}

export function ColumnsSheet() {
  const language = useLanguage();
  const { tr, it, count } = formatFor(language);
  const p = usePanel();
  const plans = plansOf(p.snapshot);
  const [rows, setRows] = useState<ColumnRow[]>(() => columnRows(plans.columns, plans.choice));
  const [moved, setMoved] = useState<{ header: string; dir: 'up' | 'down' } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const on = rows.filter((r) => r.on).length;
  const fresh = rows.filter((r) => r.isNew).length;

  useLayoutEffect(() => {
    if (moved === null || list.current === null) return;
    const row = [...list.current.querySelectorAll<HTMLElement>('[data-col]')].find((el) => el.dataset['col'] === moved.header);
    const target = row?.querySelector<HTMLButtonElement>(`[data-move="${moved.dir}"]:not([disabled])`) ?? row?.querySelector<HTMLButtonElement>('[data-move]:not([disabled])');
    target?.focus();
  }, [moved]);

  const move = (i: number, dir: 'up' | 'down'): void => {
    const j = dir === 'up' ? i - 1 : i + 1;
    const a = rows[i];
    const b = rows[j];
    if (a === undefined || b === undefined) return;
    const next = [...rows];
    next[i] = b;
    next[j] = a;
    setRows(next);
    setMoved({ header: a.header, dir });
  };
  const save = (chosen: readonly string[] | null): void => {
    void p.send({ type: 'save-csv-columns', chosen }, 'columns').then((r) => {
      if (!r.ok) return;
      p.notify({
        tone: 'ok',
        text: (lang) => (chosen === null ? (lang === 'it' ? 'Il CSV delle attività torna a tutte le colonne.' : 'The places CSV has every column again.') : lang === 'it' ? `Colonne del CSV salvate: ${chosen.length}.` : `CSV columns saved: ${chosen.length}.`),
      });
      p.open({ kind: 'export' });
    });
  };
  return (
    <SheetShell titleId="sheet-columns-title" title={it ? 'Colonne del CSV' : 'CSV columns'} icon="file" onClose={() => p.open({ kind: 'export' })}>
      <p>{it ? 'Scegli quali colonne del CSV delle attività esportare e in che ordine. Vale anche per le esportazioni filtrate dall’archivio. Gli altri file non cambiano.' : 'Choose which columns of the places CSV to export, and their order. Filtered exports from the library use it too. Other files do not change.'}</p>
      {fresh > 0 ? (
        <p class="queue-note" role="note">
          {it ? `Colonne nuove da quando hai scelto: ${count(fresh)}. Sono in fondo, spente: accendile se le vuoi.` : `${count(fresh)} new ${fresh === 1 ? 'column' : 'columns'} since you chose. They are at the end, off: turn them on if you want them.`}
        </p>
      ) : null}
      <p class="muted" aria-live="polite">
        {it ? `Colonne scelte: ${count(on)} di ${count(rows.length)}.` : `${count(on)} of ${count(rows.length)} columns chosen.`}
      </p>
      <ol class="col-list" ref={list} aria-label={it ? 'Colonne, nell’ordine del file' : 'Columns, in file order'}>
        {rows.map((r, i) => (
          <li key={r.header} data-col={r.header}>
            <label class="check">
              <input
                type="checkbox"
                checked={r.on}
                disabled={r.on && on === 1}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  setRows(rows.map((x) => (x.header === r.header ? { ...x, on: checked } : x)));
                }}
              />
              <span>
                {r.header}
                {r.isNew ? <em class="col-new">{it ? 'Nuova' : 'New'}</em> : null}
              </span>
            </label>
            <span class="col-move">
              <button type="button" class="btn quiet icon-only" data-move="up" disabled={i === 0} aria-label={it ? `Sposta ${r.header} su` : `Move ${r.header} up`} title={it ? 'Su' : 'Up'} onClick={() => move(i, 'up')}>
                <Icon name="chevron" class="up" />
              </button>
              <button type="button" class="btn quiet icon-only" data-move="down" disabled={i === rows.length - 1} aria-label={it ? `Sposta ${r.header} giù` : `Move ${r.header} down`} title={it ? 'Giù' : 'Down'} onClick={() => move(i, 'down')}>
                <Icon name="chevron" class="down" />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {on === 1 ? (
        <p class="help">{it ? 'Il file ha almeno una colonna: l’ultima non si può spegnere.' : 'The file keeps at least one column: the last one cannot be turned off.'}</p>
      ) : null}
      <div class="sheet-actions">
        <Button label={it ? 'Tutte, come in origine' : 'Reset to all'} icon="refresh" kind="glassy" disabled={plans.choice === null} onClick={() => save(null)} />
        <Button label={tr('Save')} icon="check" kind="tinted" disabled={on === 0} busy={p.pending === 'columns'} onClick={() => save(choiceOf(plans.columns, rows))} />
      </div>
    </SheetShell>
  );
}

/** One line for the export sheet: what the places CSV holds now. */
export function columnsSummary(language: UiLanguage, plans: SearchPlans): string {
  const { it, count } = formatFor(language);
  if (plans.choice === null) return it ? 'Tutte le colonne' : 'Every column';
  const known = new Set(plans.columns);
  const n = plans.choice.chosen.filter((h) => known.has(h)).length;
  return it ? `Colonne scelte: ${count(n)} di ${count(plans.columns.length)}` : `${count(n)} of ${count(plans.columns.length)} columns`;
}
