import { useEffect, useRef, useState } from 'preact/hooks';
import { LIBRARY_PAGE_SIZE, type EmailContact, type EmailStatus, type ExportFormat, type LibraryFilter, type LibraryPage, type LibraryRow, type PlaceKey, type ExportMeta, type UiLanguage } from '../contract';
import { BulkBar, ContactEditor, ContactFilters, PickBox, RowMarks, usePicker } from './annotations';
import { usePanel } from './context';
import { PlaceMap } from './place-map';
import { formatFor, useFormat } from './format';
import { errorText, useLanguage, type Message } from './i18n';
import { ReviewInsightsPanel } from './review-insights';
import { ChangedFilter, PlaceChanges } from './changes';
import { Button, SheetShell, saveFile } from './widgets';

const flags: readonly ('phone' | 'website' | 'reviews')[] = ['phone', 'website', 'reviews'];
const defaults: LibraryFilter = { area: null, query: '', source: 'all', email: 'all', website: false, phone: false, reviews: false, contact: 'all', tag: '', changed: false };

const kinds: Record<EmailContact['kind'], Message | 'PEC'> = {
  generic: 'Generic', likely_personal: 'Likely personal', pec: 'PEC', uncertain: 'Uncertain',
};
const checks: Record<EmailStatus, Message> = {
  found: 'Address found', no_email: 'No address found on the pages checked',
  blocked: 'Website blocked access', error: 'Website check failed', none: 'Not checked',
};

function sourcePage(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

function Contacts({ row }: { readonly row: LibraryRow }) {
  const { tr, date, OUTCOME_TEXT } = useFormat();
  const { snapshot } = usePanel();
  const { place, included } = row;
  const failure = place.emailStatus === 'blocked' || place.emailStatus === 'error'
    ? snapshot.failures.find(f => f.placeKey === place.key) : undefined;
  const contacts = new Map(place.emailContacts?.map(c => [c.address.trim().toLowerCase(), c]));
  const emails = new Set(place.emails ?? []);
  const pec = new Set(place.pec ?? []);
  const addresses = new Set([...emails, ...pec, ...contacts.keys()]);
  return <section class="lib-contacts" aria-label={tr('Saved contacts')}>
    <strong>{tr('Email check')} · {place.emailStatus === 'none' && !place.website ? tr('No website saved') : tr(checks[place.emailStatus])}</strong>
    {failure && <p>{OUTCOME_TEXT[failure.outcome]}</p>}
    {place.emailCheckedAt != null && <small>{date(place.emailCheckedAt)}</small>}
    {Array.from(addresses, address => {
      const contact = contacts.get(address);
      const kind = contact ? kinds[contact.kind] : pec.has(address) ? 'PEC' : 'Type unknown';
      const status = emails.has(address) ? 'Exportable email' : pec.has(address) ? 'Exportable PEC'
        : included ? 'Saved only · excluded by email rules' : 'Saved only · outside area';
      return <div key={address}>
        <b>{address}</b>
        <p>{kind === 'PEC' ? kind : tr(kind)} · {tr(status)}</p>
        <small>{tr('Source')} · {sourcePage(contact?.sourceUrl) ?? tr('Unavailable')}</small>
      </div>;
    })}
  </section>;
}

function Details({ row }: { readonly row: LibraryRow }) {
  const { tr, date, count, coordinates, it } = useFormat();
  const { place: p, observedAt } = row;
  const fields = [
    [tr('Key'), p.key], [tr('Source'), p.source === 'maps' ? 'Maps' : it ? 'Importazione' : 'Import'], [tr('Category'), p.category], [tr('Address'), p.addressFormatted || p.address],
    [tr('City'), [p.postcode, p.city, p.province, p.countryCode].filter(Boolean).join(' ')],
    [tr('Phone'), p.phone], [tr('Website'), sourcePage(p.website)],
    [tr('Rating'), p.rating == null ? null : count(p.rating)], [tr('Reviews'), p.reviewCount == null ? null : count(p.reviewCount)], [tr('Downloaded'), count(p.reviewsFetched)],
    [tr('Hours'), p.openingHours], [tr('Coordinates'), coordinates(p.latitude, p.longitude)],
    [tr('First seen'), date(p.firstSeenAt)], [tr('Observed in search'), observedAt === null ? null : date(observedAt)], [tr('Updated'), date(p.updatedAt)],
  ];
  return <div class="lib-details"><ContactEditor row={row} /><Contacts row={row} /><dl>{fields.map(([label, value]) => value
    ? <div key={label}><dt>{label}</dt><dd>{value}</dd></div> : null)}</dl>
    <PlaceChanges placeKey={p.key} />
    {p.reviewsFetched > 0 && <ReviewInsightsPanel scope={{ tag: 'place', placeKey: p.key }} />}</div>;
}

export function LibrarySheet({ formats, feedback }: {
  readonly feedback: (file: ExportMeta) => (language: UiLanguage) => string;
  readonly formats: readonly { format: ExportFormat; name: string }[];
}) {
  const language = useLanguage();
  const { tr, it, count, plural, date, areaLabel, nextPage } = formatFor(language);
  const statuses = { done: tr('Finished'), stopped: tr('Stopped'), running: tr('Working'), paused: tr('Paused') };
  const p = usePanel();
  const [filter, setFilter] = useState(defaults);
  const [map, setMap] = useState(false);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<PlaceKey | null>(null);
  const [data, setData] = useState<LibraryPage | null>(null);
  const picker = usePicker(data);
  const [history, setHistory] = useState<LibraryPage['history']>([]);
  const refresh = useRef<() => void>(() => undefined);
  const [error, setError] = useState('');
  const [format, setFormat] = useState<Exclude<ExportFormat, 'backup-jsonl'>>('places-csv');
  const detail = useRef<HTMLButtonElement>(null);
  const reset = (patch: Partial<LibraryFilter>) => {
    setError('');
    setFilter({ ...filter, ...patch });
    setSelected(null);
    setPage(0);
    setData(null);
  };
  const go = (next: number, key: PlaceKey | null = null) => {
    setSelected(key);
    if (next !== page) setData(null);
    setPage(next);
  };
  useEffect(() => {
    let current = true;
    let pending = false;
    let again = false;
    const load = async () => {
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      do {
        again = false;
        const reply = await p.send({ type: 'library', filter, page });
        if (!current) return;
        setError(reply.ok ? '' : reply.error.message);
        setData(previous => {
          if (!reply.ok) return null;
          const next = reply.value;
          // PlaceMap resets zoom and groups whenever the points array changes.
          if (previous && previous.points.length === next.points.length && previous.points.every((a, i) => {
            const b = next.points[i];
            return b && a.key === b.key && a.title === b.title && a.latitude === b.latitude && a.longitude === b.longitude;
          })) return { ...next, points: previous.points };
          return next;
        });
        setHistory(reply.ok ? reply.value.history : []);
      } while (again);
      pending = false;
    };
    refresh.current = () => undefined;
    const timer = setTimeout(() => {
      refresh.current = load;
      void load();
    }, filter.query ? 150 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [filter, page]);
  useEffect(() => { refresh.current(); }, [p.snapshot.epoch, p.snapshot.seq]);
  useEffect(() => {
    if (!selected || !data || map) return;
    if (detail.current) {
      detail.current.focus({ preventScroll: true });
      detail.current.scrollIntoView({ block: 'start' });
    } else {
      const point = data.points.find(pt => pt.key === selected);
      if (point && point.page !== data.page) setPage(point.page);
      else setSelected(null);
    }
  }, [selected, data?.page, map]);
  const save = async () => {
    const reply = await p.exportFile(format, filter, 'library-save');
    if (reply.ok) {
      saveFile(reply.value);
      p.notify({ tone: 'ok', text: feedback(reply.value) });
    }
  };
  const exportable = data?.preview['places-csv'] ?? 0;
  const pages = data ? Math.ceil(data.total / LIBRARY_PAGE_SIZE) : 0;
  return <SheetShell titleId="library-title" title={tr('Library')} icon="list" onClose={p.close}>
    <div class="library">
      <div class="lib-controls">
        <input class="text" type="search" data-autofocus="" aria-label={tr('Search library')} placeholder={tr('Search saved places')}
          value={filter.query} onInput={e => reset({ query: e.currentTarget.value })} />
        <Button label={tr('Close')} kind="quiet" onClick={p.close} />
      </div>
      <label>{tr('Area search history')}
        <select class="text" value={filter.area ?? ''} disabled={!history.length} onChange={e => {
          const id = e.currentTarget.value;
          reset({ area: history.find(h => h.run.id === id)?.run.id ?? null });
        }}>
          <option value="">{tr('All saved places')}</option>
          {history.map(({ run, tracked }) => run.config.kind === 'area' ?
            <option key={run.id} value={run.id} disabled={!tracked}>
              {date(run.createdAt)} · {areaLabel(run.config)} · {run.config.keywords.join(', ')} · {tracked ? statuses[run.status] : tr('Not tracked')}
            </option> : null)}
        </select>
      </label>
      <div class="lib-controls">
        <select class="text" aria-label={tr('Source')} value={filter.source} onChange={e => {
          const source = e.currentTarget.value;
          if (source === 'all' || source === 'import' || source === 'maps') reset({ source });
        }}>
          <option value="all">{tr('All sources')}</option><option value="maps">Maps</option><option value="import">{tr('Imported')}</option>
        </select>
        <select class="text" aria-label={tr('Exportable email')} value={filter.email} onChange={e => {
          const email = e.currentTarget.value;
          if (email === 'all' || email === 'with' || email === 'without') reset({ email });
        }}>
          <option value="all">{tr('Any email status')}</option><option value="with">{tr('Exportable email')}</option><option value="without">{tr('No export email')}</option>
        </select>
      </div>
      <div class="lib-controls">
        {flags.map(field =>
          <label key={field}><input type="checkbox" checked={filter[field]} onChange={e => reset({ [field]: e.currentTarget.checked })} />
            {field === 'phone' ? tr('Phone') : field === 'website' ? tr('Website') : tr('Downloaded reviews')}</label>)}
        <ChangedFilter checked={filter.changed === true} onChange={changed => reset({ changed })} />
        <Button label={tr('Reset')} kind="link" onClick={() => reset(defaults)} />
      </div>
      <ContactFilters filter={filter} tags={data?.tags ?? []} onChange={reset} />
      {!data ? <p role="status">{error ? errorText(error, language) : tr('Loading places…')}</p> : <>
        <div class="lib-preview">
          <b>{plural(data.total, 'match', 'matches')} · {count(exportable)} {it ? exportable === 1 ? 'esportabile' : 'esportabili' : 'exportable'}</b>
          {data.total > exportable && <p>{count(data.total - exportable)} {it ? 'fuori zona' : 'outside the area'}</p>}
          <div class="lib-controls">
            <select class="text" aria-label={tr('Export preview')} value={format} onChange={e => {
              const next = formats.find(f => f.format === e.currentTarget.value)?.format;
              if (next && next !== 'backup-jsonl') setFormat(next);
            }}>
              {formats.map(f => f.format === 'backup-jsonl' ? null :
                <option key={f.format} value={f.format}>{f.name} · {plural(data.preview[f.format], 'row')}</option>)}
            </select>
            <Button label={tr('Save')} icon="download" kind="tinted" onClick={save} disabled={!data.preview[format]} busy={p.pending === 'library-save'} />
          </div>
          <small>{tr('All matching pages. Full backup is available in Export.')}</small>
        </div>
        {data.preview['reviews-csv'] > 0 && <ReviewInsightsPanel key={JSON.stringify(filter)} scope={{ tag: 'library', filter }} />}
        <div class="lib-controls">
          <strong>{map ? tr('Map · all matches') : tr('Saved places')}</strong>
          <Button label={map ? tr('Show table') : tr('Show map')} kind="tinted" onClick={() => {
            setSelected(null);
            setMap(!map);
          }} />
        </div>
        {data.total === 0 ? <p role="status">{tr('No places match these filters.')}</p> : map ?
          <PlaceMap places={data.points} onSelect={key => {
            const point = data.points.find(pt => pt.key === key);
            if (!point) return;
            go(point.page, key);
            setMap(false);
          }} /> : <>
          {pages > 1 && <div class="lib-controls">
            <Button label={tr('Previous')} disabled={!data.page} onClick={() => go(data.page - 1)} />
            <span>{it ? 'Pagina' : 'Page'} {count(data.page + 1)} {it ? 'di' : 'of'} {count(pages)}</span>
            <Button label={nextPage} disabled={data.page + 1 >= pages} onClick={() => go(data.page + 1)} />
          </div>}
          <table aria-label={tr('Saved places')}>
            <thead><tr><th>{tr('Business')}</th><th>{tr('City')}</th><th aria-label={tr('Export emails')}>{it ? 'Email' : tr('Export emails')}</th></tr></thead>
            {data.rows.map(row => {
              const place = row.place;
              const open = selected === place.key;
              return <tbody key={place.key}>
                <tr><td><PickBox picker={picker} row={row} /><button type="button" ref={open ? detail : null} aria-expanded={open} onClick={() => setSelected(open ? null : place.key)}>
                  {place.title || place.websiteDomain || place.key}</button>
                  <RowMarks row={row} />{!row.included && <small>{tr('Outside area')}</small>}</td>
                  <td>{place.city || tr('N/A')}</td><td>{count(place.emails?.length ?? 0)}</td></tr>
                {open && <tr><td colSpan={3}><Details row={row} /></td></tr>}
              </tbody>;
            })}
          </table>
        </>}
        {data.total > 0 && <BulkBar picker={picker} data={data} />}
      </>}
    </div>
  </SheetShell>;
}
