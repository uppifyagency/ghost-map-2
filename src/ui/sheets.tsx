// Every sheet. One at a time, the action bar hidden underneath, focus kept inside.
import { LibrarySheet } from './library';
import { missingText } from './format';
import { useLanguage, errorText, translator } from './i18n';
import { formatFor } from './format';
import type { BackupSkipped, CommandResult, UiLanguage } from '../contract';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ExportFormat, MapView, MapViewReading, Totals } from '../contract';
import { AreaFields, type AreaForm } from './area-form';
import { ColumnsSheet, SaveSearchSheet, SavedSheet, columnsSummary, plansOf } from './plans';
import { usePanel } from './context';
import { DELETE_WORD, IMPORT_ACCEPT, checkArea, checkReviews, checkView, parseKeywords, parseWebsites, type ImportPreview, type ReviewsDraft, type ViewForm } from './forms';
import { Icon, type IconName } from './icons';
import type { Sheet } from './state';
import { truthFor } from './truth';
import { noteDrafts } from './annotations';
import { Button, SheetShell, saveFile } from './widgets';

export type Drafts = {
  readonly area: AreaForm;
  readonly setArea: (f: AreaForm) => void;
  readonly startArea: () => void;
  readonly view: ViewForm;
  readonly setView: (f: ViewForm) => void;
  readonly startView: (view: MapView) => void;
  /** Opens the save sheet for the area form, once it names a place that exists. */
  readonly saveArea: () => void;
  readonly saveView: (view: MapView) => void;
  readonly reviews: ReviewsDraft;
  readonly setReviews: (d: ReviewsDraft) => void;
  readonly importFile: { readonly name: string; readonly text: string } | null;
};

export function SheetView({ sheet, drafts }: { readonly sheet: Sheet; readonly drafts: Drafts }) {
  const language = useLanguage();
  switch (sheet.kind) {
    case 'new':
      return <NewSheet />;
    case 'area':
      return <AreaSheet drafts={drafts} />;
    case 'view':
      return <ViewSheet drafts={drafts} />;
    case 'email':
      return <EmailSheet />;
    case 'reviews':
      return <ReviewsSheet drafts={drafts} />;
    case 'import':
      return <ImportSheet initial={drafts.importFile} />;
    case 'library':
      return <LibrarySheet formats={formats(language)} feedback={exportFeedback} />;
    case 'export':
      return <ExportSheet />;
    case 'stop':
      return <StopSheet runId={sheet.runId} />;
    case 'cleanup':
      return <CleanupSheet />;
    case 'restore':
      return <RestoreSheet />;
    case 'delete':
      return <DeleteSheet />;
    case 'saved':
      return <SavedSheet />;
    case 'save-search':
      return <SaveSearchSheet config={sheet.config} name={sheet.name} />;
    case 'columns':
      return <ColumnsSheet />;
  }
}

function Actions({ children }: { readonly children: ComponentChildren }) {
  return <div class="sheet-actions">{children}</div>;
}

// ---- Start something -----------------------------------------------------------------

function NewSheet() {
  const language = useLanguage();
  const { tr, it, plural } = formatFor(language);
  const { isLive } = truthFor(language);
  const p = usePanel();
  const t = p.snapshot.totals;
  const live = new Set(p.snapshot.runs.filter(isLive).map((rv) => rv.run.config.kind));
  const saved = plansOf(p.snapshot).saved.length;
  const queueing = it ? 'Una ricerca di zona è in corso: questa aspetta in coda.' : 'An area search is under way: this one waits in the queue.';
  const item = (icon: IconName, label: string, detail: string, onClick: () => void, disabled = false, key = icon) => (
    <li key={key}>
      <button type="button" class="choice" disabled={disabled} onClick={onClick}>
        <span class="kind-ic">
          <Icon name={icon} />
        </span>
        <span class="choice-text">
          <b>{label}</b>
          <span>{detail}</span>
        </span>
        <Icon name="chevron" class="chev" />
      </button>
    </li>
  );
  return (
    <SheetShell titleId="sheet-new-title" title={tr('Start something new')} icon="plus" onClose={p.close}>
      <ul class="choices">
        {item('hex', tr('Search an area'), live.has('area') ? queueing : tr('Every place for your keywords inside a circle.'), () => p.open({ kind: 'area' }))}
        {item(
          'pin',
          tr('Search this Maps view'),
          live.has('area') ? queueing : tr('Every place for your keywords in the map you have open in Google Maps.'),
          () => p.open({ kind: 'view' }),
        )}
        {saved > 0 ? item('search', it ? 'Ricerche salvate' : 'Saved searches', it ? `Salvate: ${saved}. Si avviano con un clic.` : `${saved} saved, one click to start.`, () => p.open({ kind: 'saved' })) : null}
        {item(
          'mail',
          tr('Find emails'),
          live.has('email') ? tr('An email search is already running.') : t.emailPending > 0 ? it ? `Da controllare: ${plural(t.emailPending, 'site')}.` : `${plural(t.emailPending, 'site')} not checked yet.` :
            t.emailRetryable > 0 ? it ? `Puoi ricontrollare ${plural(t.emailRetryable, 'site')}.` : `You can retry ${plural(t.emailRetryable, 'site')}.` :
            tr('Every saved website has been checked.'),
          () => p.open({ kind: 'email' }),
          live.has('email'),
        )}
        {item(
          'star',
          tr('Download reviews'),
          live.has('reviews') ? tr('A reviews download is already running.') : t.places > 0 ? it ? `Fino a ${p.snapshot.settings.reviews.perPlace} per attività.` : `Up to ${p.snapshot.settings.reviews.perPlace} per business.` : tr('Needs saved places first.'),
          () => p.open({ kind: 'reviews' }),
          live.has('reviews') || t.places === 0,
        )}
        {item(
          'globe',
          it ? 'Aggiorna dettagli Maps' : 'Refresh Maps details',
          it ? 'Aggiorna tutte le schede Maps. Se cambia il dominio, elimina i recapiti del vecchio sito.' : 'Update all saved Maps listings. A domain change clears contacts from the old site.',
          () => {
            p.close();
            void p.send({ type: 'start-run', config: { kind: 'enrich', scope: 'refresh' } }, 'enrich');
          },
          live.has('enrich') || t.places === 0,
        )}
        {item(
          'eye',
          tr('Watch Google Maps'),
          live.has('manual') ? tr('Already watching.') : tr('Saves each place you scroll past in a Maps search.'),
          () => {
            p.close();
            void p.send({ type: 'start-run', config: { kind: 'manual' } }, 'manual');
          },
          live.has('manual'),
        )}
        {item('upload', tr('Import websites'), tr('From a .txt, .csv or .md file, to search them for emails.'), () => p.open({ kind: 'import' }))}
      </ul>
      <Actions>
        <Button label={tr('Close')} kind="glassy" onClick={p.close} />
      </Actions>
    </SheetShell>
  );
}

function AreaSheet({ drafts }: { readonly drafts: Drafts }) {
  const language = useLanguage();
  const { tr, it } = formatFor(language);
  const p = usePanel();
  const blocked = drafts.area.tried && checkArea(drafts.area.draft).errors.length > 0;
  return (
    <SheetShell titleId="sheet-area-title" title={tr('Search an area')} icon="hex" onClose={p.close}>
      <AreaFields form={drafts.area} onChange={drafts.setArea} onSubmit={drafts.startArea} />
      <div class="save-row">
        <Button label={it ? 'Salva ricerca' : 'Save search'} icon="plus" kind="link" busy={p.pending === 'area-save'} onClick={drafts.saveArea} />
      </div>
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" onClick={p.close} />
        <Button label={tr('Start search')} icon="search" kind="tinted" disabled={blocked} busy={p.pending === 'area'} onClick={drafts.startArea} />
      </Actions>
    </SheetShell>
  );
}

const noViewText = (language: UiLanguage): Readonly<Record<Exclude<MapViewReading['tag'], 'view'>, string>> => {
  const { tr } = formatFor(language);
  return {
    'no-maps-tab': tr('No Google Maps tab is open. Open Google Maps, move the map to the area you want, then read the view again.'),
    'no-position': tr('This Maps page shows no map position. Use the default map (not satellite or Street View), move the map a little, then read the view again.'),
    'no-size': tr('Chrome did not report the size of the Maps tab. Bring that tab to the front, then read the view again.'),
    'out-of-range': tr('This view crosses the date line or a pole. Move the map, then read the view again.'),
  };
};

const fixed = (n: number, digits: number): string => String(Number(n.toFixed(digits)));

function ViewSheet({ drafts }: { readonly drafts: Drafts }) {
  const language = useLanguage();
  const { tr, it, count } = formatFor(language);
  const p = usePanel();
  /** null while the worker reads; a string when it did not answer. */
  const [reading, setReading] = useState<MapViewReading | string | null>(null);
  const read = async (): Promise<void> => {
    setReading(null);
    const reply = await p.send({ type: 'read-map-view' }, 'view-read');
    setReading(reply.ok ? reply.value : reply.error.message);
  };
  useEffect(() => {
    void read();
  }, []);
  const view = reading !== null && typeof reading !== 'string' && reading.tag === 'view' ? reading.view : null;
  const check = view === null ? null : checkView(view, drafts.view.keywords);
  const form = drafts.view;
  const set = (keywords: string): void => drafts.setView({ ...form, keywords, error: null });
  const start = (): void => {
    if (view !== null) drafts.startView(view);
  };
  const shown = check === null ? [] : form.error !== null ? [form.error] : form.tried ? check.errors.filter((e) => e !== 'Please enter keywords') : check.refusal;
  const blocked = check === null || check.refusal.length > 0 || (form.tried && check.errors.length > 0);
  return (
    <SheetShell titleId="sheet-view-title" title={tr('Search this Maps view')} icon="pin" onClose={p.close}>
      {reading === null ? (
        <p aria-live="polite">{tr('Reading the map…')}</p>
      ) : typeof reading === 'string' ? (
        <p role="alert">{errorText(reading, language)}</p>
      ) : reading.tag !== 'view' ? (
        <p role="alert" class="view-missing">
          {noViewText(language)[reading.tag]}
          {reading.tag === 'no-maps-tab' ? (
            <>
              {' '}
              <a href="https://www.google.com/maps" target="_blank" rel="noreferrer">
                {tr('Open Google Maps')}
              </a>
            </>
          ) : null}
        </p>
      ) : (
        <p class="view-read">
          {it ? 'Vista:' : 'View:'} {check?.sizeKm.widthKm.toFixed(1)} × {check?.sizeKm.heightKm.toFixed(1)} km {it ? 'intorno a' : 'around'} {reading.view.center.lat.toFixed(3)}, {reading.view.center.lon.toFixed(3)} (zoom{' '}
          {fixed(reading.view.zoom, 2)}).
        </p>
      )}
      {view !== null && check !== null ? (
        <form
          class="area-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            start();
          }}
        >
          <label for="view-keywords">{tr('What to search, one per line')}</label>
          <textarea id="view-keywords" class="text" rows={3} value={form.keywords} placeholder={it ? 'idraulico\nelettricista' : 'plumber\nelectrician'} onInput={(e) => set(e.currentTarget.value)} />
          <p class="estimate" aria-live="polite">
            <Icon name="hex" />
            {check.plan === null ? (
              <span>{parseKeywords(form.keywords).length === 0 ? tr('Add at least one keyword to see the plan.') : tr('This view cannot be searched as it is.')}</span>
            ) : (
              <span>
                <b>{count(check.plan.cells)}</b> {it ? check.plan.cells === 1 ? 'cella' : 'celle' : 'cells'} × <b>{count(check.plan.keywords)}</b> {check.plan.keywords === 1 ? tr('keyword') : tr('keywords')} ={' '}
                <b>{count(check.plan.searches)}</b> {it ? `${check.plan.searches === 1 ? 'ricerca' : 'ricerche'}. È una stima. Le celle affollate vengono suddivise ed esplorate di nuovo.` : 'searches. An estimate: a busy cell is split and searched again.'}
              </span>
            )}
          </p>
          <p class="help">{tr('Only places inside this rectangle are kept in exports. The strip under the Google Maps side panel is part of it.')}</p>
          {shown.length > 0 ? (
            <ul class="errors" role="alert">
              {shown.map((e) => (
                <li key={e}>
                  <Icon name="alert" />
                  {errorText(e, language)}
                </li>
              ))}
            </ul>
          ) : null}
          <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
        </form>
      ) : null}
      {view !== null && check?.config !== null ? (
        <div class="save-row">
          <Button label={it ? 'Salva ricerca' : 'Save search'} icon="plus" kind="link" onClick={() => drafts.saveView(view)} />
        </div>
      ) : null}
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" onClick={p.close} />
        <Button label={tr('Read the view again')} icon="refresh" kind="glassy" iconOnly busy={p.pending === 'view-read'} onClick={() => void read()} />
        <Button label={tr('Start search')} icon="search" kind="tinted" disabled={blocked} busy={p.pending === 'view'} onClick={start} />
      </Actions>
    </SheetShell>
  );
}

function EmailSheet() {
  const language = useLanguage();
  const { tr, it, plural, count } = formatFor(language);
  const p = usePanel();
  const t = p.snapshot.totals;
  const s = p.snapshot.settings.email;
  const scope = t.emailPending > 0 ? 'pending' : 'retry-failed';
  const n = scope === 'pending' ? t.emailPending : t.emailRetryable;
  const again = t.emailRecheckable ?? 0;
  return (
    <SheetShell titleId="sheet-email-title" title={tr('Find emails')} icon="mail" onClose={p.close}>
      {n === 0 ? (
        <p>{tr('Every saved website has been checked, and none can be retried. Add places with a website first.')}</p>
      ) : (
        <>
          <p>
            {it ? `Ghost Map ${scope === 'pending' ? 'cercherà indirizzi email su' : 'cercherà di nuovo indirizzi email su'} ${plural(n, 'site')}.` : <>
            Ghost Map opens the website of {scope === 'pending' ? `${plural(n, 'place')} not checked yet` : `${plural(n, 'place')} that gave no email before`} and
            looks for addresses on its pages.</>}
          </p>
          <p class="muted">
            {it ? `Siti in parallelo: ${s.concurrency}. Richieste al minuto: ${s.requestsPerMinute}. Tempo per pagina: ${s.timeoutMs / 1000} s. Puoi modificare questi valori nelle impostazioni.` : <>
            {s.concurrency} sites at once, {s.requestsPerMinute} requests a minute, {s.timeoutMs / 1000} s per page. Change this in Settings.</>}
          </p>
        </>
      )}
      {again > 0 ? (
        <div class="row-btns">
          <p class="muted">
            {it
              ? `Siti che non hanno dato email o hanno risposto 404 o 403: ${count(again)}. Richiedi di nuovo se il sito è cambiato.`
              : `${plural(again, 'site')} gave no email or answered 404 or 403. Ask again if the website has changed.`}
          </p>
          <Button
            label={`${tr('Ask again')}: ${plural(again, 'site')}`}
            icon="refresh"
            busy={p.pending === 'email-recheck'}
            onClick={() =>
              void p.send({ type: 'start-run', config: { kind: 'email', scope: 'recheck' } }, 'email-recheck').then((r) => {
                if (r.ok) p.close();
              })
            }
          />
        </div>
      ) : null}
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" onClick={p.close} />
        <Button
          label={n === 0 ? tr('Nothing to check') : `${it ? 'Controlla' : 'Check'} ${plural(n, 'site')}`}
          icon="mail"
          kind="tinted"
          disabled={n === 0}
          busy={p.pending === 'email'}
          onClick={() =>
            void p.send({ type: 'start-run', config: { kind: 'email', scope } }, 'email').then((r) => {
              if (r.ok) p.close();
            })
          }
        />
      </Actions>
    </SheetShell>
  );
}

function ReviewsSheet({ drafts }: { readonly drafts: Drafts }) {
  const language = useLanguage();
  const { tr, it } = formatFor(language);
  const p = usePanel();
  const d = drafts.reviews;
  const check = checkReviews(d);
  const names = p.snapshot.settings.reviews.collectAuthorName;
  return (
    <SheetShell titleId="sheet-reviews-title" title={tr('Download reviews')} icon="star" onClose={p.close}>
      <div class="form-rows">
        <div class="field">
          <div class="field-text">
            <label for="rev-per">{tr('Reviews per business')}</label>
            <p>{it ? 'Si parte dalle recensioni più recenti. Se includi quelle precedenti, anche le recensioni già salvate contano ai fini del limite. Aumentalo per risalire più indietro nel tempo.' : 'Newest first. History counts saved reviews toward the limit. Increase it to reach older reviews.'}</p>
          </div>
          <span class="num">
            <input
              id="rev-per"
              type="number"
              min={1}
              max={500}
              value={d.perPlace}
              aria-invalid={check.error !== null}
              aria-describedby={check.error !== null ? 'rev-per-err' : undefined}
              onInput={(e) => drafts.setReviews({ ...d, perPlace: e.currentTarget.value })}
            />
          </span>
        </div>
        {check.error !== null ? (
          <p class="field-error" id="rev-per-err" role="alert">
            {errorText(check.error, language)}
          </p>
        ) : null}
        <fieldset class="radios">
          <legend>{tr('Which businesses')}</legend>
          <label>
            <input type="radio" name="rev-scope" checked={d.scope === 'without-reviews'} onChange={() => drafts.setReviews({ ...d, scope: 'without-reviews' })} />
            <span>{tr('Only those without reviews yet')}</span>
          </label>
          <label>
            <input type="radio" name="rev-scope" checked={d.scope === 'all'} onChange={() => drafts.setReviews({ ...d, scope: 'all' })} />
            <span>{tr('All, adding only newer reviews')}</span>
          </label>
          <label>
            <input type="radio" name="rev-scope" checked={d.scope === 'history'} onChange={() => drafts.setReviews({ ...d, scope: 'history' })} />
            <span>{it ? 'Tutte, incluse le recensioni precedenti fino al limite' : 'All, including older reviews up to the limit'}</span>
          </label>
        </fieldset>
        <p class="muted small">{it ? `I nomi degli autori ${names ? 'vengono salvati' : 'non vengono salvati'}. Puoi modificare questa scelta nelle impostazioni.` :
          `Reviewer names are ${names ? 'saved' : 'not saved'}. Change this in Settings.`}</p>
      </div>
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" onClick={p.close} />
        <Button
          label={tr('Download reviews')}
          icon="download"
          kind="tinted"
          disabled={check.config === null}
          busy={p.pending === 'reviews'}
          onClick={() => {
            if (check.config === null) return;
            void p.send({ type: 'start-run', config: check.config }, 'reviews').then((r) => {
              if (r.ok) p.close();
            });
          }}
        />
      </Actions>
    </SheetShell>
  );
}

// ---- Files in -------------------------------------------------------------------------

function useFilePick(accept: string, onFile: (file: File) => void) {
  const input = useRef<HTMLInputElement>(null);
  const el = (
    <input
      ref={input}
      type="file"
      accept={accept}
      hidden
      onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        if (file === undefined) return;
        onFile(file);
        e.currentTarget.value = '';
      }}
    />
  );
  return { el, pick: () => input.current?.click() };
}

function ImportSheet({ initial }: { readonly initial: { readonly name: string; readonly text: string } | null }) {
  const language = useLanguage();
  const { tr, it, count, plural } = formatFor(language);
  const p = usePanel();
  const [file, setFile] = useState<{ name: string; preview: ImportPreview } | null>(initial === null ? null : { name: initial.name, preview: parseWebsites(initial.text) });
  const [result, setResult] = useState<CommandResult['import-websites'] | null>(null);
  const picker = useFilePick(IMPORT_ACCEPT, (picked) => void picked.text().then((text) => {
    setResult(null);
    setFile({ name: picked.name, preview: parseWebsites(text) });
  }));
  const hosts = file?.preview.hosts ?? [];
  return (
    <SheetShell titleId="sheet-import-title" title={tr('Import websites')} icon="upload" onClose={p.close}>
      {picker.el}
      <p>{tr('Choose a .txt, .csv or .md file. Ghost Map reads every website address in it, one place per site, and can then search them for emails.')}</p>
      <div class="file-row">
        <Button label={file === null ? tr('Choose a file') : tr('Choose another file')} icon="file" onClick={picker.pick} />
        {file === null ? null : <span class="file-name">{file.name}</span>}
      </div>
      {file === null ? null : (
        <div class="preview" aria-live="polite">
          <p>
            <b>{plural(hosts.length, 'website')}</b> {it ? hosts.length === 1 ? 'trovato' : 'trovati' : 'found'}
            {file.preview.repeated > 0 ? `, ${count(file.preview.repeated)} ${it ? 'duplicati' : 'repeated'}` : ''}
            {file.preview.skippedLines > 0 ? it ? `. Righe ignorate perché prive di siti: ${count(file.preview.skippedLines)}` : `. ${plural(file.preview.skippedLines, 'line')} had no website and will be skipped` : ''}.
          </p>
          {hosts.length > 0 ? (
            <ul class="host-list" aria-label={tr('First websites in the file')}>
              {hosts.slice(0, 6).map((h) => (
                <li key={h}>{h}</li>
              ))}
              {hosts.length > 6 ? <li class="more">{it ? `e altri ${count(hosts.length - 6)}` : `and ${count(hosts.length - 6)} more`}</li> : null}
            </ul>
          ) : null}
        </div>
      )}
      {result === null ? null : (
        <p class="result ok" role="status">
          <Icon name="check" />
          {it ? `Luoghi aggiunti: ${count(result.added)}. Già salvati: ${count(result.duplicates)}. Rifiutati: ${count(result.rejected)}.`
            : `${plural(result.added, 'place')} added. ${count(result.duplicates)} already saved, ${count(result.rejected)} refused.`}
        </p>
      )}
      <Actions>
        <Button label={result === null ? tr('Cancel') : tr('Done')} kind="glassy" onClick={p.close} />
        <Button
          label={hosts.length > 0 ? `${tr('Import')} ${plural(hosts.length, 'website')}` : tr('Import')}
          icon="upload"
          kind="tinted"
          disabled={hosts.length === 0 || result !== null}
          busy={p.pending === 'import'}
          onClick={() => {
            if (file === null) return;
            void p.send({ type: 'import-websites', fileName: file.name, hosts }, 'import').then((r) => {
              if (r.ok) setResult(r.value);
            });
          }}
        />
      </Actions>
    </SheetShell>
  );
}

function RestoreSheet() {
  const language = useLanguage();
  const { tr, bytes } = formatFor(language);
  const p = usePanel();
  const [file, setFile] = useState<File | null>(null);
  const picker = useFilePick('.jsonl,.json', setFile);
  return (
    <SheetShell titleId="sheet-restore-title" title={tr('Restore a backup')} icon="database" onClose={p.close}>
      {picker.el}
      <p>{tr('Choose a Ghost Map backup (.jsonl). Restoring adds what is missing and never overwrites a value you already have.')}</p>
      <p>{tr('A backup holds places, reviews and what you wrote about them, not the history of your searches: restored places do not appear under a past search.')}</p>
      <div class="file-row">
        <Button label={file === null ? tr('Choose a backup') : tr('Choose another file')} icon="file" onClick={picker.pick} />
        {file === null ? null : (
          <span class="file-name">
            {file.name} · {bytes(file.size)}
          </span>
        )}
      </div>
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" onClick={p.close} />
        <Button
          label={tr('Restore')}
          icon="upload"
          kind="tinted"
          disabled={file === null}
          busy={p.pending === 'restore'}
          onClick={() => {
            if (file === null) return;
            void p.restoreFile(file.name, file, 'restore').then((r) => {
              if (!r.ok) return;
              const name = file.name;
              const { declaredRows, missingRows, skipped } = r.value;
              p.notify({
                text: (lang) => (missingRows > 0 ? missingText(lang, missingRows, declaredRows) : restoringText(lang, declaredRows, name)) + skippedText(lang, skipped),
                tone: missingRows > 0 ? 'error' : 'ok',
              });
              p.close();
            });
          }}
        />
      </Actions>
    </SheetShell>
  );
}

function skippedText(lang: UiLanguage, skipped: BackupSkipped | undefined): string {
  if (skipped === undefined || (skipped.rows === 0 && skipped.fields.length === 0)) return '';
  const { plural } = formatFor(lang);
  const it = lang === 'it';
  const parts: string[] = [];
  if (skipped.rows > 0) {
    const kinds = skipped.kinds.join(', ');
    parts.push(it ? `${plural(skipped.rows, 'row')} di un tipo che questa versione non conosce (${kinds})` : `${plural(skipped.rows, 'row')} of a kind this version does not know (${kinds})`);
  }
  if (skipped.fields.length > 0) {
    const fields = skipped.fields.join(', ');
    parts.push(it ? `i campi sconosciuti ${fields}` : `the unknown fields ${fields}`);
  }
  return it ? ` Saltati da questa versione: ${parts.join(' e ')}.` : ` Skipped by this version: ${parts.join(' and ')}.`;
}

function restoringText(lang: UiLanguage, declaredRows: number, name: string): string {
  const rows = formatFor(lang).plural(declaredRows, 'row');
  return lang === 'it' ? `Ripristino di ${rows} da ${name}.` : `Restoring ${rows} from ${name}.`;
}

// ---- Files out ------------------------------------------------------------------------

type FormatInfo = { readonly format: ExportFormat; readonly icon: IconName; readonly name: string; readonly rows: (t: Totals) => number | null; readonly detail: (t: Totals) => string };

function formats(language: UiLanguage): readonly FormatInfo[] {
  const { tr, it, plural, count } = formatFor(language);
  return [
    { format: 'places-csv', icon: 'file', name: tr('Places CSV'), rows: (t) => t.exportablePlaces, detail: () => tr('Every field, opens in Excel') },
    { format: 'places-json', icon: 'list', name: tr('Places JSON'), rows: (t) => t.exportablePlaces, detail: () => tr('Every field, for scripts') },
    { format: 'emails-md', icon: 'mail', name: tr('Email list'), rows: (t) => t.exportableEmails, detail: () => tr('Markdown, one address per line') },
    { format: 'reviews-csv', icon: 'star', name: tr('Reviews CSV'), rows: (t) => t.reviews, detail: (t) => `${plural(t.placesWithReviews, 'business', 'businesses')}, ${it ? 'una riga per recensione' : 'one row per review'}` },
    { format: 'reviews-jsonl', icon: 'list', name: tr('Reviews JSON Lines'), rows: (t) => t.reviews, detail: () => tr('One review per line, for scripts') },
    { format: 'failed-csv', icon: 'alert', name: tr('Sites with no email'), rows: (t) => t.emailFailed, detail: (t) => it ? `Siti da riprovare: ${count(t.emailRetryable)}` : `${count(t.emailRetryable)} can be retried` },
    {
      format: 'backup-jsonl',
      icon: 'database',
      name: 'Backup',
      rows: () => null,
      detail: (t) => it ? `${plural(t.places, 'place')} e ${plural(t.reviews, 'review')}, senza filtri` : `${plural(t.places, 'place')} and ${plural(t.reviews, 'review')}, nothing filtered`,
    },
  ];
}

type RowResult = { readonly ok: boolean; readonly text: (language: UiLanguage) => string };

export function exportResultText(file: { fileName: string; rows: number; outOfRadius: number }, language: UiLanguage = 'en'): string {
  const { it, count, plural } = formatFor(language);
  if (it) return `File salvato: ${file.fileName}, ${plural(file.rows, 'row')}.${file.outOfRadius > 0 ? ` Esclusi dal filtro della zona: ${count(file.outOfRadius)}.` : ''}`;
  const left = file.outOfRadius > 0 ? ` ${count(file.outOfRadius)} left out by the area filter.` : '';
  return `Saved ${file.fileName}, ${plural(file.rows, 'row')}.${left}`;
}

export function exportFeedback({ fileName, rows, outOfRadius }: { fileName: string; rows: number; outOfRadius: number }) {
  return (language: UiLanguage) => exportResultText({ fileName, rows, outOfRadius }, language);
}

function ExportSheet() {
  const language = useLanguage();
  const { tr, it, count } = formatFor(language);
  const p = usePanel();
  const t = p.snapshot.totals;
  const [results, setResults] = useState<Partial<Record<ExportFormat, RowResult>>>({});
  const save = (format: ExportFormat): void => {
    void p.exportFile(format, undefined, `export-${format}`).then((r) => {
      if (r.ok) {
        saveFile(r.value);
        setResults((x) => ({ ...x, [format]: { ok: true, text: exportFeedback(r.value) } }));
      } else setResults((x) => ({ ...x, [format]: { ok: false, text: (lang: UiLanguage) => lang === 'it' ? `File non salvato. ${errorText(r.error.message, lang)}` : `Not saved: ${r.error.message}` } }));
    });
  };
  return (
    <SheetShell titleId="sheet-export-title" title={tr('Export')} icon="download" onClose={p.close}>
      <ul class="files">
        {formats(language).map((f) => {
          const fallback = f.rows(t);
          const rows = fallback === null ? null : (t.exportRows?.[f.format] ?? fallback);
          const empty = rows === 0 || (f.format === 'backup-jsonl' && t.places === 0 && t.reviews === 0);
          const res = results[f.format];
          const resId = `exp-res-${f.format}`;
          return (
            <li key={f.format}>
              <span class="kind-ic">
                <Icon name={f.icon} />
              </span>
              <div class="file-text">
                <b>{f.name}</b>
                <p>{empty ? tr('Nothing to export yet') : f.detail(t)}</p>
              </div>
              <span class="rows-n">{rows === null ? '' : count(rows)}</span>
              <Button
                label={`${tr('Save')} ${f.name}`}
                icon="download"
                iconOnly
                kind="quiet"
                disabled={empty}
                busy={p.pending === `export-${f.format}`}
                describedBy={res === undefined ? undefined : resId}
                onClick={() => save(f.format)}
              />
              {res === undefined ? null : (
                <p id={resId} class={`result ${res.ok ? 'ok' : 'error'}`} role={res.ok ? 'status' : 'alert'}>
                  <Icon name={res.ok ? 'check' : 'alert'} />
                  {res.text(language)}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {t.outOfRadius > 0 ? (
        <p class="note">
          <Icon name="pin" />
          <span>
            {it ? `Luoghi esclusi perché fuori dalla zona di ricerca: ${count(t.outOfRadius)}. Solo il backup li include.` : <>
            {count(t.outOfRadius)} left out by the area filter: {t.outOfRadius === 1 ? 'a place' : 'places'} outside the area of the search that found{' '}
            {t.outOfRadius === 1 ? 'it' : 'them'}. Every file leaves them out except the backup.</>}
          </span>
        </p>
      ) : null}
      <div class="save-row">
        <Button label={`${it ? 'Colonne del CSV' : 'CSV columns'}: ${columnsSummary(language, plansOf(p.snapshot))}`} icon="list" kind="link" onClick={() => p.open({ kind: 'columns' })} />
      </div>
      <Actions>
        <Button label={tr('Close')} kind="glassy" onClick={p.close} />
      </Actions>
    </SheetShell>
  );
}

// ---- Destructive ----------------------------------------------------------------------

function StopSheet({ runId }: { readonly runId: string }) {
  const language = useLanguage();
  const { tr, it, plural, KIND_NAME, JOB_UNIT } = formatFor(language);
  const { mainTally } = truthFor(language);
  const p = usePanel();
  const rv = p.snapshot.runs.find((r) => r.run.id === runId);
  if (rv === undefined) {
    return (
      <SheetShell titleId="sheet-stop-title" title={tr('This run has ended')} icon="stop" onClose={p.close}>
        <p>{tr('There is nothing left to stop.')}</p>
        <Actions>
          <Button label={tr('Close')} kind="glassy" autofocus onClick={p.close} />
        </Actions>
      </SheetShell>
    );
  }
  const m = mainTally(rv);
  const left = m === null ? 0 : m.tally.pending + m.tally.leased;
  const name = KIND_NAME[rv.run.config.kind].toLowerCase();
  return (
    <SheetShell titleId="sheet-stop-title" title={it ? `Fermare questa attività (${name})?` : `Stop the ${name}?`} icon="stop" danger onClose={p.close}>
      <p>
        {tr('Everything saved so far stays.')}{' '}
        {m !== null && left > 0 ? it ? `Resteranno da completare: ${plural(left, JOB_UNIT[m.kind][0], JOB_UNIT[m.kind][1])}. ` : `${plural(left, JOB_UNIT[m.kind][0], JOB_UNIT[m.kind][1])} will not be done. ` : ''}{tr('A stopped run does not restart by itself.')}
      </p>
      <p class="muted">{tr('To carry on later, use Pause instead.')}</p>
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" autofocus onClick={p.close} />
        <Button
          label={tr('Stop run')}
          icon="stop"
          kind="danger-fill"
          busy={p.pending === 'stop'}
          onClick={() =>
            void p.send({ type: 'stop-run', runId: rv.run.id }, 'stop').then((r) => {
              if (r.ok) p.close();
            })
          }
        />
      </Actions>
    </SheetShell>
  );
}

function CleanupSheet() {
  const language = useLanguage();
  const { tr, it, count, plural } = formatFor(language);
  const p = usePanel();
  const [days, setDays] = useState('30');
  const [onlyWithEmail, setOnly] = useState(true);
  const [removeAnnotated, setRemoveAnnotated] = useState(false);
  const [result, setResult] = useState<CommandResult['cleanup'] | null>(null);
  const [preview, setPreview] = useState<CommandResult['cleanup-preview'] | null>(null);
  const n = Number(days);
  const valid = days.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 3650;
  useEffect(() => {
    setPreview(null);
    if (!valid || result !== null) return;
    let current = true;
    void p.send({ type: 'cleanup-preview', olderThanDays: n, onlyWithEmail }).then((r) => {
      if (current && r.ok) setPreview(r.value);
    });
    return () => {
      current = false;
    };
  }, [n, valid, onlyWithEmail, result]);
  const annotated = preview?.annotated ?? 0;
  const removing = preview === null ? null : preview.places + (removeAnnotated ? annotated : 0);
  return (
    <SheetShell titleId="sheet-cleanup-title" title={tr('Clean up old places')} icon="broom" onClose={p.close}>
      <p>{tr('Removes old places and their reviews from this browser. It cannot be undone.')}</p>
      <div class="form-rows">
        <div class="field">
          <div class="field-text">
            <label for="clean-days">{tr('Older than')}</label>
            <p>{tr('Days since the place was first saved. 0 matches every place.')}</p>
          </div>
          <span class="num">
            <input id="clean-days" type="number" min={0} max={3650} value={days} aria-invalid={!valid} onInput={(e) => setDays(e.currentTarget.value)} />
            <em>{tr('days')}</em>
          </span>
        </div>
        <label class="check">
          <input type="checkbox" checked={onlyWithEmail} onChange={(e) => setOnly(e.currentTarget.checked)} />
          <span>
            {tr('Only places that already have an email')}
            <small>{tr('Places without one stay, so a later email search can still check them.')}</small>
          </span>
        </label>
        {annotated === 0 ? null : (
          <label class="check">
            <input type="checkbox" checked={removeAnnotated} onChange={(e) => setRemoveAnnotated(e.currentTarget.checked)} />
            <span>
              {it ? `Elimina anche ${plural(annotated, 'place')} con le tue note, stati o etichette` : `Also remove ${plural(annotated, 'place')} with your notes, status or tags`}
              <small>{tr('Unchecked, they stay with everything you wrote about them.')}</small>
            </span>
          </label>
        )}
      </div>
      {removing === null || result !== null ? null : (
        <p class="result" role="status" id="cleanup-preview">
          {removing === 0 ? tr('No place matches. Nothing would be removed.')
            : it ? `Verranno eliminati ${plural(removing, 'place')}.` : `This removes ${plural(removing, 'place')}.`}
          {annotated === 0 ? null : removeAnnotated
            ? (it ? ` Compresi ${count(annotated)} con le tue note.` : ` ${count(annotated)} of them have your notes.`)
            : (it ? ` ${plural(annotated, 'place')} con le tue note restano.` : ` ${plural(annotated, 'place')} with your notes stay.`)}
        </p>
      )}
      {!valid ? (
        <p class="field-error" role="alert">
          {tr('Use a whole number of days, 0 to 3650.')}
        </p>
      ) : null}
      {result === null ? null : (
        <p class="result ok" role="status">
          <Icon name="check" />
          {result.removed === 0 ? tr('No place matched. Nothing was removed.')
            : it ? `Luoghi eliminati: ${count(result.removed)}.` : `${plural(result.removed, 'place')} removed.`}
          {result.kept === undefined ? null : it ? ` Restano ${plural(result.kept, 'place')} con le tue note.` : ` ${plural(result.kept, 'place')} with your notes stayed.`}
        </p>
      )}
      <Actions>
        <Button label={result === null ? tr('Cancel') : tr('Done')} kind="glassy" autofocus onClick={p.close} />
        <Button
          label={tr('Remove places')}
          icon="trash"
          kind="danger"
          disabled={!valid || result !== null || removing === null}
          busy={p.pending === 'cleanup'}
          onClick={() =>
            void p.send({ type: 'cleanup', olderThanDays: n, onlyWithEmail, keepAnnotated: !removeAnnotated }, 'cleanup').then((r) => {
              if (r.ok) setResult(r.value);
            })
          }
        />
      </Actions>
    </SheetShell>
  );
}

function DeleteSheet() {
  const language = useLanguage();
  const { tr, it, count, plural, KIND_NAME } = formatFor(language);
  const { isLive } = truthFor(language);
  const p = usePanel();
  const t = p.snapshot.totals;
  const [typed, setTyped] = useState('');
  const [resetSettings, setReset] = useState(false);
  const live = p.snapshot.runs.filter(isLive);
  const word = it ? 'ELIMINA' : DELETE_WORD;
  const ready = typed.trim() === word;
  return (
    <SheetShell titleId="sheet-delete-title" title={tr('Delete all data?')} icon="trash" danger onClose={p.close}>
      <p>
        {it ? <>Verranno eliminati da questo browser <b>{plural(t.places, 'place')}</b> e <b>{plural(t.reviews, 'review')}</b>. Luoghi con email: <b>{count(t.withEmail)}</b>. L’operazione è irreversibile.</> : <>
        This removes <b>{plural(t.places, 'place')}</b>, <b>{plural(t.reviews, 'review')}</b> and <b>{plural(t.withEmail, 'place')} with an email</b> from this
        browser. It cannot be undone.</>}
      </p>
      <p id="delete-annotated">
        {it ? <>Elimina anche tutto quello che hai scritto: stati, note ed etichette{(t.annotated ?? 0) > 0 ? <> di <b>{plural(t.annotated ?? 0, 'place')}</b></> : null}.</> : <>
        It also removes everything you wrote: statuses, notes and tags{(t.annotated ?? 0) > 0 ? <>, on <b>{plural(t.annotated ?? 0, 'place')}</b></> : null}.</>}
      </p>
      {live.length > 0 ? (
        <div class="callout warn">
          <Icon name="alert" />
          <p>
            {it ? `Attività in corso: ${live.map((rv) => KIND_NAME[rv.run.config.kind]).join(' e ')}. Prima verranno fermate. I risultati successivi non saranno salvati.` : <>
            {live.map((rv) => KIND_NAME[rv.run.config.kind]).join(' and ')} {live.length === 1 ? 'is' : 'are'} running. It stops first, and nothing it finds afterwards is
            saved.</>}
          </p>
        </div>
      ) : null}
      <p class="muted backup-first">
        <span>{tr('Want a copy first?')}</span>
        <Button
          label={tr('Save a backup')}
          kind="link"
          busy={p.pending === 'backup-first'}
          onClick={() =>
            void p.exportFile('backup-jsonl', undefined, 'backup-first').then((r) => {
              if (r.ok) {
                saveFile(r.value);
                p.notify({ text: exportFeedback(r.value), tone: 'ok' });
              }
            })
          }
        />
      </p>
      <label class="check">
        <input type="checkbox" checked={resetSettings} onChange={(e) => setReset(e.currentTarget.checked)} />
        <span>{tr('Also reset settings to their defaults')}</span>
      </label>
      <label class="type-to" for="delete-word">
        {it ? 'Digita' : 'Type'} <b>{word}</b> {it ? 'per confermare' : 'to confirm'}
      </label>
      <input
        id="delete-word"
        class="text"
        autocomplete="off"
        spellcheck={false}
        autocapitalize="characters"
        value={typed}
        onInput={(e) => setTyped(e.currentTarget.value)}
      />
      <Actions>
        <Button label={tr('Cancel')} kind="glassy" autofocus onClick={p.close} />
        <Button
          label={tr('Delete everything')}
          icon="trash"
          kind="danger-fill"
          disabled={!ready}
          busy={p.pending === 'delete'}
          onClick={() =>
            void p.send(resetSettings ? { type: 'factory-reset' } : { type: 'delete-all' }, 'delete').then((r) => {
              if (!r.ok) return;
              noteDrafts().clearAll();
              p.notify({ text: (lang) => translator(lang)(resetSettings ? 'All data deleted and settings reset.' : 'All data deleted.'), tone: 'ok' });
              p.close();
            })
          }
        />
      </Actions>
    </SheetShell>
  );
}
