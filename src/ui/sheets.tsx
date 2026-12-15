// Every sheet. One at a time, the action bar hidden underneath, focus kept inside.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ExportFormat, MapView, MapViewReading, Totals } from '../contract';
import { AreaFields, type AreaForm } from './area-form';
import { usePanel } from './context';
import { KIND_NAME, JOB_UNIT, bytes, count, plural } from './format';
import { DELETE_WORD, IMPORT_ACCEPT, checkArea, checkReviews, checkView, parseKeywords, parseWebsites, type ImportPreview, type ReviewsDraft, type ViewForm } from './forms';
import { Icon, type IconName } from './icons';
import type { Sheet } from './state';
import { isLive, mainTally } from './truth';
import { Button, SheetShell, saveFile } from './widgets';

export type Drafts = {
  readonly area: AreaForm;
  readonly setArea: (f: AreaForm) => void;
  readonly startArea: () => void;
  readonly view: ViewForm;
  readonly setView: (f: ViewForm) => void;
  readonly startView: (view: MapView) => void;
  readonly reviews: ReviewsDraft;
  readonly setReviews: (d: ReviewsDraft) => void;
  readonly importFile: { readonly name: string; readonly text: string } | null;
};

export function SheetView({ sheet, drafts }: { readonly sheet: Sheet; readonly drafts: Drafts }) {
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
  }
}

function Actions({ children }: { readonly children: ComponentChildren }) {
  return <div class="sheet-actions">{children}</div>;
}

// ---- Start something -----------------------------------------------------------------

function NewSheet() {
  const p = usePanel();
  const t = p.snapshot.totals;
  const live = new Set(p.snapshot.runs.filter(isLive).map((rv) => rv.run.config.kind));
  const item = (icon: IconName, label: string, detail: string, onClick: () => void, disabled = false, key = label) => (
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
    <SheetShell titleId="sheet-new-title" title="Start something new" icon="plus" onClose={p.close}>
      <ul class="choices">
        {item('hex', 'Search an area', 'Every place for your keywords inside a circle.', () => p.open({ kind: 'area' }))}
        {item(
          'pin',
          'Search this Maps view',
          live.has('area') ? 'An area search is already running.' : 'Every place for your keywords in the map you have open in Google Maps.',
          () => p.open({ kind: 'view' }),
          live.has('area'),
        )}
        {item(
          'mail',
          'Find emails',
          live.has('email') ? 'An email search is already running.' : t.emailPending > 0 ? `${plural(t.emailPending, 'site')} not checked yet.` : 'Every saved website has been checked.',
          () => p.open({ kind: 'email' }),
          live.has('email'),
        )}
        {item(
          'star',
          'Download reviews',
          live.has('reviews') ? 'A reviews download is already running.' : t.places > 0 ? `Up to ${p.snapshot.settings.reviews.perPlace} per business.` : 'Needs saved places first.',
          () => p.open({ kind: 'reviews' }),
          live.has('reviews') || t.places === 0,
        )}
        {item(
          'eye',
          'Watch Google Maps',
          live.has('manual') ? 'Already watching.' : 'Saves each place you scroll past in a Maps search.',
          () => {
            p.close();
            void p.send({ type: 'start-run', config: { kind: 'manual' } }, 'manual');
          },
          live.has('manual'),
        )}
        {item('upload', 'Import websites', 'From a .txt, .csv or .md file, to search them for emails.', () => p.open({ kind: 'import' }))}
      </ul>
      <Actions>
        <Button label="Close" kind="glassy" onClick={p.close} />
      </Actions>
    </SheetShell>
  );
}

function AreaSheet({ drafts }: { readonly drafts: Drafts }) {
  const p = usePanel();
  const blocked = drafts.area.tried && checkArea(drafts.area.draft).errors.length > 0;
  return (
    <SheetShell titleId="sheet-area-title" title="Search an area" icon="hex" onClose={p.close}>
      <AreaFields form={drafts.area} onChange={drafts.setArea} onSubmit={drafts.startArea} />
      <Actions>
        <Button label="Cancel" kind="glassy" onClick={p.close} />
        <Button label="Start search" icon="search" kind="tinted" disabled={blocked} busy={p.pending === 'area'} onClick={drafts.startArea} />
      </Actions>
    </SheetShell>
  );
}

const NO_VIEW_TEXT: Readonly<Record<Exclude<MapViewReading['tag'], 'view'>, string>> = {
  'no-maps-tab': 'No Google Maps tab is open. Open Google Maps, move the map to the area you want, then read the view again.',
  'no-position': 'This Maps page shows no map position. Use the default map (not satellite or Street View), move the map a little, then read the view again.',
  'no-size': 'Chrome did not report the size of the Maps tab. Bring that tab to the front, then read the view again.',
  'out-of-range': 'This view crosses the date line or a pole. Move the map, then read the view again.',
};

const fixed = (n: number, digits: number): string => String(Number(n.toFixed(digits)));

function ViewSheet({ drafts }: { readonly drafts: Drafts }) {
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
    <SheetShell titleId="sheet-view-title" title="Search this Maps view" icon="pin" onClose={p.close}>
      {reading === null ? (
        <p aria-live="polite">Reading the map…</p>
      ) : typeof reading === 'string' ? (
        <p role="alert">{reading}</p>
      ) : reading.tag !== 'view' ? (
        <p role="alert" class="view-missing">
          {NO_VIEW_TEXT[reading.tag]}
          {reading.tag === 'no-maps-tab' ? (
            <>
              {' '}
              <a href="https://www.google.com/maps" target="_blank" rel="noreferrer">
                Open Google Maps
              </a>
            </>
          ) : null}
        </p>
      ) : (
        <p class="view-read">
          View: {check?.sizeKm.widthKm.toFixed(1)} × {check?.sizeKm.heightKm.toFixed(1)} km around {reading.view.center.lat.toFixed(3)}, {reading.view.center.lon.toFixed(3)} (zoom{' '}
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
          <label for="view-keywords">What to search, one per line</label>
          <textarea id="view-keywords" class="text" rows={3} value={form.keywords} placeholder={'idraulico\nelettricista'} onInput={(e) => set(e.currentTarget.value)} />
          <p class="estimate" aria-live="polite">
            <Icon name="hex" />
            {check.plan === null ? (
              <span>{parseKeywords(form.keywords).length === 0 ? 'Add at least one keyword to see the plan.' : 'This view cannot be searched as it is.'}</span>
            ) : (
              <span>
                <b>{count(check.plan.cells)}</b> cells × <b>{count(check.plan.keywords)}</b> {check.plan.keywords === 1 ? 'keyword' : 'keywords'} ={' '}
                <b>{count(check.plan.searches)}</b> searches. An estimate: a busy cell is split and searched again.
              </span>
            )}
          </p>
          <p class="help">Only places inside this rectangle are kept in exports. The strip under the Google Maps side panel is part of it.</p>
          {shown.length > 0 ? (
            <ul class="errors" role="alert">
              {shown.map((e) => (
                <li key={e}>
                  <Icon name="alert" />
                  {e}
                </li>
              ))}
            </ul>
          ) : null}
          <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
        </form>
      ) : null}
      <Actions>
        <Button label="Cancel" kind="glassy" onClick={p.close} />
        <Button label="Read the view again" icon="refresh" kind="glassy" iconOnly busy={p.pending === 'view-read'} onClick={() => void read()} />
        <Button label="Start search" icon="search" kind="tinted" disabled={blocked} busy={p.pending === 'view'} onClick={start} />
      </Actions>
    </SheetShell>
  );
}

function EmailSheet() {
  const p = usePanel();
  const t = p.snapshot.totals;
  const s = p.snapshot.settings.email;
  const scope = t.emailPending > 0 ? 'pending' : 'retry-failed';
  const n = scope === 'pending' ? t.emailPending : t.emailRetryable;
  return (
    <SheetShell titleId="sheet-email-title" title="Find emails" icon="mail" onClose={p.close}>
      {n === 0 ? (
        <p>Every saved website has been checked, and none can be retried. Add places with a website first.</p>
      ) : (
        <>
          <p>
            Ghost Map opens the website of {scope === 'pending' ? `${plural(n, 'place')} not checked yet` : `${plural(n, 'place')} that gave no email before`} and
            looks for addresses on its pages.
          </p>
          <p class="muted">
            {s.concurrency} sites at once, {s.requestsPerMinute} requests a minute, {s.timeoutMs / 1000} s per page. Change this in Settings.
          </p>
        </>
      )}
      <Actions>
        <Button label="Cancel" kind="glassy" onClick={p.close} />
        <Button
          label={n === 0 ? 'Nothing to check' : `Check ${plural(n, 'site')}`}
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
  const p = usePanel();
  const d = drafts.reviews;
  const check = checkReviews(d);
  const names = p.snapshot.settings.reviews.collectAuthorName;
  return (
    <SheetShell titleId="sheet-reviews-title" title="Download reviews" icon="star" onClose={p.close}>
      <div class="form-rows">
        <div class="field">
          <div class="field-text">
            <label for="rev-per">Reviews per business</label>
            <p>Newest first. A later download stops at the first review it already has.</p>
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
            {check.error}
          </p>
        ) : null}
        <fieldset class="radios">
          <legend>Which businesses</legend>
          <label>
            <input type="radio" name="rev-scope" checked={d.scope === 'without-reviews'} onChange={() => drafts.setReviews({ ...d, scope: 'without-reviews' })} />
            <span>Only those without reviews yet</span>
          </label>
          <label>
            <input type="radio" name="rev-scope" checked={d.scope === 'all'} onChange={() => drafts.setReviews({ ...d, scope: 'all' })} />
            <span>All, adding only newer reviews</span>
          </label>
        </fieldset>
        <p class="muted small">Reviewer names are {names ? 'saved' : 'not saved'}. Change this in Settings.</p>
      </div>
      <Actions>
        <Button label="Cancel" kind="glassy" onClick={p.close} />
        <Button
          label="Download reviews"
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

function useFilePick(accept: string, onText: (name: string, text: string, size: number) => void) {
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
        void file.text().then((text) => onText(file.name, text, file.size));
        e.currentTarget.value = '';
      }}
    />
  );
  return { el, pick: () => input.current?.click() };
}

function ImportSheet({ initial }: { readonly initial: { readonly name: string; readonly text: string } | null }) {
  const p = usePanel();
  const [file, setFile] = useState<{ name: string; preview: ImportPreview } | null>(initial === null ? null : { name: initial.name, preview: parseWebsites(initial.text) });
  const [result, setResult] = useState<string | null>(null);
  const picker = useFilePick(IMPORT_ACCEPT, (name, text) => {
    setResult(null);
    setFile({ name, preview: parseWebsites(text) });
  });
  const hosts = file?.preview.hosts ?? [];
  return (
    <SheetShell titleId="sheet-import-title" title="Import websites" icon="upload" onClose={p.close}>
      {picker.el}
      <p>Choose a .txt, .csv or .md file. Ghost Map reads every website address in it, one place per site, and can then search them for emails.</p>
      <div class="file-row">
        <Button label={file === null ? 'Choose a file' : 'Choose another file'} icon="file" onClick={picker.pick} />
        {file === null ? null : <span class="file-name">{file.name}</span>}
      </div>
      {file === null ? null : (
        <div class="preview" aria-live="polite">
          <p>
            <b>{plural(hosts.length, 'website')}</b> found
            {file.preview.repeated > 0 ? `, ${count(file.preview.repeated)} repeated` : ''}
            {file.preview.skippedLines > 0 ? `. ${plural(file.preview.skippedLines, 'line')} had no website and will be skipped` : ''}.
          </p>
          {hosts.length > 0 ? (
            <ul class="host-list" aria-label="First websites in the file">
              {hosts.slice(0, 6).map((h) => (
                <li key={h}>{h}</li>
              ))}
              {hosts.length > 6 ? <li class="more">and {count(hosts.length - 6)} more</li> : null}
            </ul>
          ) : null}
        </div>
      )}
      {result === null ? null : (
        <p class="result ok" role="status">
          <Icon name="check" />
          {result}
        </p>
      )}
      <Actions>
        <Button label={result === null ? 'Cancel' : 'Done'} kind="glassy" onClick={p.close} />
        <Button
          label={hosts.length > 0 ? `Import ${plural(hosts.length, 'website')}` : 'Import'}
          icon="upload"
          kind="tinted"
          disabled={hosts.length === 0 || result !== null}
          busy={p.pending === 'import'}
          onClick={() => {
            if (file === null) return;
            void p.send({ type: 'import-websites', fileName: file.name, hosts }, 'import').then((r) => {
              if (r.ok) setResult(`${plural(r.value.added, 'place')} added. ${count(r.value.duplicates)} already saved, ${count(r.value.rejected)} refused.`);
            });
          }}
        />
      </Actions>
    </SheetShell>
  );
}

function RestoreSheet() {
  const p = usePanel();
  const [file, setFile] = useState<{ name: string; text: string; size: number } | null>(null);
  const picker = useFilePick('.jsonl,.json', (name, text, size) => setFile({ name, text, size }));
  return (
    <SheetShell titleId="sheet-restore-title" title="Restore a backup" icon="database" onClose={p.close}>
      {picker.el}
      <p>Choose a Ghost Map backup (.jsonl). Restoring adds what is missing and never overwrites a value you already have.</p>
      <div class="file-row">
        <Button label={file === null ? 'Choose a backup' : 'Choose another file'} icon="file" onClick={picker.pick} />
        {file === null ? null : (
          <span class="file-name">
            {file.name} · {bytes(file.size)}
          </span>
        )}
      </div>
      <Actions>
        <Button label="Cancel" kind="glassy" onClick={p.close} />
        <Button
          label="Restore"
          icon="upload"
          kind="tinted"
          disabled={file === null}
          busy={p.pending === 'restore'}
          onClick={() => {
            if (file === null) return;
            void p.send({ type: 'restore-backup', fileName: file.name, text: file.text }, 'restore').then((r) => {
              if (!r.ok) return;
              p.notify({ text: `Restoring ${plural(r.value.declaredRows, 'row')} from ${file.name}.`, tone: 'ok' });
              p.close();
            });
          }}
        />
      </Actions>
    </SheetShell>
  );
}

// ---- Files out ------------------------------------------------------------------------

type FormatInfo = { readonly format: ExportFormat; readonly icon: IconName; readonly name: string; readonly rows: (t: Totals) => number | null; readonly detail: (t: Totals) => string };

export const FORMATS: readonly FormatInfo[] = [
  { format: 'places-csv', icon: 'file', name: 'Places CSV', rows: (t) => t.exportablePlaces, detail: () => 'Every field, opens in Excel' },
  { format: 'places-json', icon: 'list', name: 'Places JSON', rows: (t) => t.exportablePlaces, detail: () => 'Every field, for scripts' },
  { format: 'emails-md', icon: 'mail', name: 'Email list', rows: (t) => t.exportableEmails, detail: () => 'Markdown, one address per line' },
  { format: 'reviews-csv', icon: 'star', name: 'Reviews CSV', rows: (t) => t.reviews, detail: (t) => `${plural(t.placesWithReviews, 'business', 'businesses')}, one row per review` },
  { format: 'reviews-jsonl', icon: 'list', name: 'Reviews JSON Lines', rows: (t) => t.reviews, detail: () => 'One review per line, for scripts' },
  { format: 'failed-csv', icon: 'alert', name: 'Sites with no email', rows: (t) => t.emailFailed, detail: (t) => `${count(t.emailRetryable)} can be retried` },
  {
    format: 'backup-jsonl',
    icon: 'database',
    name: 'Backup',
    rows: () => null,
    detail: (t) => `${plural(t.places, 'place')} and ${plural(t.reviews, 'review')}, nothing filtered`,
  },
];

type RowResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly text: string };

export function exportResultText(file: { fileName: string; rows: number; outOfRadius: number }): string {
  const left = file.outOfRadius > 0 ? ` ${count(file.outOfRadius)} left out by the area filter.` : '';
  return `Saved ${file.fileName}, ${plural(file.rows, 'row')}.${left}`;
}

function ExportSheet() {
  const p = usePanel();
  const t = p.snapshot.totals;
  const [results, setResults] = useState<Partial<Record<ExportFormat, RowResult>>>({});
  const save = (format: ExportFormat): void => {
    void p.send({ type: 'export', format }, `export-${format}`).then((r) => {
      if (r.ok) {
        saveFile(r.value);
        setResults((x) => ({ ...x, [format]: { ok: true, text: exportResultText(r.value) } }));
      } else setResults((x) => ({ ...x, [format]: { ok: false, text: `Not saved: ${r.error.message}` } }));
    });
  };
  return (
    <SheetShell titleId="sheet-export-title" title="Export" icon="download" onClose={p.close}>
      <ul class="files">
        {FORMATS.map((f) => {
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
                <p>{empty ? 'Nothing to export yet' : f.detail(t)}</p>
              </div>
              <span class="rows-n">{rows === null ? '' : count(rows)}</span>
              <Button
                label={`Save ${f.name}`}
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
                  {res.text}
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
            {count(t.outOfRadius)} left out by the area filter: {t.outOfRadius === 1 ? 'a place' : 'places'} outside the area of the search that found{' '}
            {t.outOfRadius === 1 ? 'it' : 'them'}. Every file leaves them out except the backup.
          </span>
        </p>
      ) : null}
      <Actions>
        <Button label="Close" kind="glassy" onClick={p.close} />
      </Actions>
    </SheetShell>
  );
}

// ---- Destructive ----------------------------------------------------------------------

function StopSheet({ runId }: { readonly runId: string }) {
  const p = usePanel();
  const rv = p.snapshot.runs.find((r) => r.run.id === runId);
  if (rv === undefined) {
    return (
      <SheetShell titleId="sheet-stop-title" title="This run has ended" icon="stop" onClose={p.close}>
        <p>There is nothing left to stop.</p>
        <Actions>
          <Button label="Close" kind="glassy" autofocus onClick={p.close} />
        </Actions>
      </SheetShell>
    );
  }
  const m = mainTally(rv);
  const left = m === null ? 0 : m.tally.pending + m.tally.leased;
  const name = KIND_NAME[rv.run.config.kind].toLowerCase();
  return (
    <SheetShell titleId="sheet-stop-title" title={`Stop the ${name}?`} icon="stop" danger onClose={p.close}>
      <p>
        Everything saved so far stays.{' '}
        {m !== null && left > 0 ? `${plural(left, JOB_UNIT[m.kind][0], JOB_UNIT[m.kind][1])} will not be done. ` : ''}A stopped run does not restart by itself.
      </p>
      <p class="muted">To carry on later, use Pause instead.</p>
      <Actions>
        <Button label="Cancel" kind="glassy" autofocus onClick={p.close} />
        <Button
          label="Stop run"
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
  const p = usePanel();
  const [days, setDays] = useState('30');
  const [onlyWithEmail, setOnly] = useState(true);
  const [result, setResult] = useState<string | null>(null);
  const n = Number(days);
  const valid = days.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 3650;
  return (
    <SheetShell titleId="sheet-cleanup-title" title="Clean up old places" icon="broom" onClose={p.close}>
      <p>Removes old places and their reviews from this browser. It cannot be undone.</p>
      <div class="form-rows">
        <div class="field">
          <div class="field-text">
            <label for="clean-days">Older than</label>
            <p>Days since the place was first saved. 0 matches every place.</p>
          </div>
          <span class="num">
            <input id="clean-days" type="number" min={0} max={3650} value={days} aria-invalid={!valid} onInput={(e) => setDays(e.currentTarget.value)} />
            <em>days</em>
          </span>
        </div>
        <label class="check">
          <input type="checkbox" checked={onlyWithEmail} onChange={(e) => setOnly(e.currentTarget.checked)} />
          <span>
            Only places that already have an email
            <small>Places without one stay, so a later email search can still check them.</small>
          </span>
        </label>
      </div>
      {!valid ? (
        <p class="field-error" role="alert">
          Use a whole number of days, 0 to 3650.
        </p>
      ) : null}
      {result === null ? null : (
        <p class="result ok" role="status">
          <Icon name="check" />
          {result}
        </p>
      )}
      <Actions>
        <Button label={result === null ? 'Cancel' : 'Done'} kind="glassy" autofocus onClick={p.close} />
        <Button
          label="Remove places"
          icon="trash"
          kind="danger"
          disabled={!valid || result !== null}
          busy={p.pending === 'cleanup'}
          onClick={() =>
            void p.send({ type: 'cleanup', olderThanDays: n, onlyWithEmail }, 'cleanup').then((r) => {
              if (r.ok) setResult(r.value.removed === 0 ? 'No place matched. Nothing was removed.' : `${plural(r.value.removed, 'place')} removed.`);
            })
          }
        />
      </Actions>
    </SheetShell>
  );
}

function DeleteSheet() {
  const p = usePanel();
  const t = p.snapshot.totals;
  const [typed, setTyped] = useState('');
  const [resetSettings, setReset] = useState(false);
  const live = p.snapshot.runs.filter(isLive);
  const ready = typed.trim() === DELETE_WORD;
  return (
    <SheetShell titleId="sheet-delete-title" title="Delete all data?" icon="trash" danger onClose={p.close}>
      <p>
        This removes <b>{plural(t.places, 'place')}</b>, <b>{plural(t.reviews, 'review')}</b> and <b>{plural(t.withEmail, 'place')} with an email</b> from this
        browser. It cannot be undone.
      </p>
      {live.length > 0 ? (
        <div class="callout warn">
          <Icon name="alert" />
          <p>
            {live.map((rv) => KIND_NAME[rv.run.config.kind]).join(' and ')} {live.length === 1 ? 'is' : 'are'} running. It stops first, and nothing it finds afterwards is
            saved.
          </p>
        </div>
      ) : null}
      <p class="muted backup-first">
        <span>Want a copy first?</span>
        <Button
          label="Save a backup"
          kind="link"
          busy={p.pending === 'backup-first'}
          onClick={() =>
            void p.send({ type: 'export', format: 'backup-jsonl' }, 'backup-first').then((r) => {
              if (r.ok) {
                saveFile(r.value);
                p.notify({ text: exportResultText(r.value), tone: 'ok' });
              }
            })
          }
        />
      </p>
      <label class="check">
        <input type="checkbox" checked={resetSettings} onChange={(e) => setReset(e.currentTarget.checked)} />
        <span>Also reset settings to their defaults</span>
      </label>
      <label class="type-to" for="delete-word">
        Type <b>{DELETE_WORD}</b> to confirm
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
        <Button label="Cancel" kind="glassy" autofocus onClick={p.close} />
        <Button
          label="Delete everything"
          icon="trash"
          kind="danger-fill"
          disabled={!ready}
          busy={p.pending === 'delete'}
          onClick={() =>
            void p.send(resetSettings ? { type: 'factory-reset' } : { type: 'delete-all' }, 'delete').then((r) => {
              if (!r.ok) return;
              p.notify({ text: resetSettings ? 'All data deleted and settings reset.' : 'All data deleted.', tone: 'ok' });
              p.close();
            })
          }
        />
      </Actions>
    </SheetShell>
  );
}
