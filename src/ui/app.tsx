// The panel. It holds the page, the open sheet and form drafts; everything it shows comes from the snapshot.
import { useLanguage, LanguageContext, translator, errorText } from './i18n';
import { formatFor } from './format';
import type { ComponentChildren } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Command, CommandResult, ExportFormat, LibraryFilter, MapView, Reply, ReplyOf, Snapshot } from '../contract';
import type { SavedExport } from './transfer';
import { AreaFields, type AreaForm } from './area-form';
import type { PanelClient } from './client';
import { PanelContext, usePanel, type Notice, type Panel } from './context';
import { BLANK_VIEW, EMPTY_AREA, checkArea, checkSettings, checkView, draftFromSettings, sameSettings, type ReviewsDraft, type SettingsDraft, type ViewForm } from './forms';
import { ActivitySection, LibrarySection, MapHero, NextSection, NowSection, heroRun } from './home';
import { Icon } from './icons';
import { useLens } from './lens';
import { SettingsPage } from './settings';
import { SheetView } from './sheets';
import type { Sheet, UiState } from './state';
import { usePanelData } from './store';
import { useAutoBackup } from './auto-backup';
import { QueueSection, plansOf, queuedText, suggestedName } from './plans';
import { truthFor, type Action, type Primary } from './truth';
import { Button } from './widgets';

export type InitialUi = {
  readonly view?: UiState['view'];
  readonly sheet?: Sheet | null;
  readonly area?: AreaForm;
  readonly mapView?: ViewForm;
  readonly settings?: SettingsDraft;
  readonly reviews?: ReviewsDraft;
  /** A file already chosen in the import sheet. */
  readonly importFile?: { readonly name: string; readonly text: string };
};

export type AppProps = {
  readonly client: PanelClient;
  readonly clock: () => number;
  readonly initial?: InitialUi | undefined;
  /** Refraction through the SVG lens on the glass. Off unless it is measured not to cost frames. */
  readonly lens: boolean;
};

const NOTICE_MS = 6_000;
/**
 * Refraction on the glass rim (lens.tsx). Off: with the CPU slowed 4x, src/ui/tools/frames.mjs saw scenes drop
 * frames with it and none without it (docs/ux/STUDY.md section 10). The demo turns it on with `&lens=1`.
 */
export const LENS_DEFAULT = false;
const blankArea: AreaForm = { draft: EMPTY_AREA, tried: false, error: null };

function FirstRun({ area, setArea, startArea }: { readonly area: AreaForm; readonly setArea: (f: AreaForm) => void; readonly startArea: () => void }) {
  const language = useLanguage();
  const { tr } = formatFor(language);
  const p = usePanel();
  return (
    <>
      <div class="hero-empty">
        <span class="mark">
          <Icon name="mark" />
        </span>
        <h2>{tr('Find businesses in an area')}</h2>
        <p>{tr('Pick a place and what to look for. Ghost Map searches it cell by cell, and you can close this panel while it works.')}</p>
      </div>
      <section class="card form-card" aria-label={tr('Area search')}>
        <AreaFields form={area} onChange={setArea} onSubmit={startArea} />
      </section>
      <section aria-labelledby="sec-other">
        <h2 class="sec" id="sec-other">
          {tr('Other ways to start')}
        </h2>
        <div class="card list-card">
          {plansOf(p.snapshot).saved.length > 0 ? <Button kind="row" icon="search" label={language === 'it' ? 'Ricerche salvate' : 'Saved searches'} onClick={() => p.open({ kind: 'saved' })} /> : null}
          <Button kind="row" icon="pin" label={tr('Search this Maps view')} onClick={() => p.open({ kind: 'view' })} />
          <Button kind="row" icon="eye" label={tr('Watch Google Maps while I scroll')} busy={p.pending === 'manual'} onClick={() => void p.send({ type: 'start-run', config: { kind: 'manual' } }, 'manual')} />
          <Button kind="row" icon="upload" label={tr('Import a list of websites')} onClick={() => p.open({ kind: 'import' })} />
          <Button kind="row" icon="database" label={tr('Restore a backup')} onClick={() => p.open({ kind: 'restore' })} />
        </div>
      </section>
    </>
  );
}

function Header({ snapshot, connection, onSettings, onBack, view, sheetOpen, condensed, lens }: {
  readonly snapshot: Snapshot | null;
  readonly connection: string;
  readonly onSettings: () => void;
  readonly onBack: () => void;
  readonly view: UiState['view'];
  readonly sheetOpen: boolean;
  /** Content is passing under the header: it tightens and its glass wakes up. */
  readonly condensed: boolean;
  readonly lens: boolean;
}) {
  const language = useLanguage();
  const { tr } = formatFor(language);
  const { headerStatus, isLibraryEmpty } = truthFor(language);
  const p = useContext(PanelContext);
  const glass = useLens<HTMLElement>('lens-header', lens);
  const cls = `g-header glass${condensed ? ' condensed' : ''}`;
  if (view === 'settings') {
    return (
      <header class={cls} inert={sheetOpen} ref={glass.ref} style={glass.style}>
        {glass.defs}
        <Button label={tr('Back, discarding changes')} icon="back" iconOnly kind="quiet" onClick={onBack} />
        <h1 class="h-title">{tr('Settings')}</h1>
      </header>
    );
  }
  const status =
    connection === 'reconnecting'
      ? { text: tr('Reconnecting'), tone: 'warn' as const }
      : snapshot === null
        ? { text: connection === 'connecting' ? tr('Connecting') : tr('Not connected'), tone: 'neutral' as const }
        : headerStatus(snapshot);
  return (
    <header class={cls} inert={sheetOpen} ref={glass.ref} style={glass.style}>
      {glass.defs}
      <span class="brand">
        <Icon name="mark" />
        <h1>Ghost Map</h1>
      </span>
      <span class={`hstatus t-${status.tone}`} aria-live="off">
        {status.tone === 'live' ? <i class="live-dot" aria-hidden="true" /> : status.tone === 'warn' ? <Icon name={connection === 'reconnecting' ? 'wifi' : 'alert'} /> : null}
        <span>{status.text}</span>
      </span>
      {snapshot !== null && p !== null && !isLibraryEmpty(snapshot) ? <Button label={tr('New')} icon="plus" kind="quiet" class="new-btn" onClick={() => p.open({ kind: 'new' })} /> : null}
      <Button label={tr('Settings')} icon="gear" iconOnly kind="quiet" disabled={snapshot === null} onClick={onSettings} />
    </header>
  );
}

/** How the action bar sits: away under a sheet, compact while the person reads down, calm when nothing is under it. */
type DockPose = { readonly away: boolean; readonly compact: boolean; readonly calm: boolean };

function Dock({ children, label, pose, lens }: { readonly children: ComponentChildren; readonly label: string; readonly pose: DockPose; readonly lens: boolean }) {
  const glass = useLens<HTMLElement>('lens-dock', lens);
  const cls = ['g-dock glass', pose.away ? 'away' : '', pose.compact ? 'compact' : '', pose.calm ? 'calm' : ''].filter(Boolean).join(' ');
  return (
    <nav class={cls} aria-label={label} inert={pose.away} ref={glass.ref} style={glass.style}>
      {glass.defs}
      {children}
    </nav>
  );
}

/** The primary action keeps its place and its element: label, icon and fill change in place, so it morphs. */
function PrimaryButton({ primary, onAct, busy }: { readonly primary: Primary; readonly onAct: (a: Action) => void; readonly busy: boolean }) {
  return <Button label={primary.label} icon={primary.icon} kind={primary.tint ? 'tinted' : 'glassy'} class="grow primary morph" busy={busy} onClick={() => onAct(primary.action)} />;
}

type ScrollPose = { readonly under: boolean; readonly down: boolean; readonly atEnd: boolean };
const REST: ScrollPose = { under: false, down: false, atEnd: false };

/** Where the page is: content under the header, reading down, or at the end with nothing under the action bar. */
function useScrollPose(key: string): ScrollPose {
  const [pose, setPose] = useState<ScrollPose>(REST);
  useLayoutEffect(() => {
    const el = document.getElementById('scroller');
    if (el === null) return;
    let last = el.scrollTop;
    let frame = 0;
    const read = (): void => {
      frame = 0;
      const top = el.scrollTop;
      const delta = top - last;
      last = top;
      setPose((p) => {
        const next: ScrollPose = {
          under: top > 8,
          // Only a deliberate move flips the direction, so a trackpad's jitter does not make the bar pump.
          down: Math.abs(delta) < 4 ? p.down : delta > 0,
          atEnd: top + el.clientHeight >= el.scrollHeight - 8,
        };
        return next.under === p.under && next.down === p.down && next.atEnd === p.atEnd ? p : next;
      });
    };
    const onScroll = (): void => {
      if (frame === 0) frame = requestAnimationFrame(read);
    };
    read();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
    };
  }, [key]);
  return pose;
}

export function App({ client, clock, initial, lens }: AppProps) {
  const data = usePanelData(client, clock);
  const [ui, setUi] = useState<UiState>({ view: initial?.view ?? 'home', sheet: initial?.sheet ?? null });
  const [area, setArea] = useState<AreaForm>(initial?.area ?? blankArea);
  const [mapView, setMapView] = useState<ViewForm>(initial?.mapView ?? BLANK_VIEW);
  const [reviews, setReviews] = useState<ReviewsDraft | null>(initial?.reviews ?? null);
  const [settingsDraft, setSettingsDraft] = useState<SettingsDraft | null>(initial?.settings ?? null);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [said, setSaid] = useState('');
  const [now, setNow] = useState(clock);
  const shownBefore = useRef<Snapshot | null>(null);
  const scroll = useScrollPose(`${ui.view}`);
  const opener = useRef<HTMLElement | null>(null);
  const snapshot = data.snapshot;
  const language = snapshot?.settings.uiLanguage ?? 'en';
  const { tr, it, ago, KIND_NAME } = formatFor(language);
  const { isLive, nowRuns, isLibraryEmpty, primaryFor, announcements } = truthFor(language);
  useLayoutEffect(() => {
    document.documentElement.lang = language;
    setSaid('');
  }, [language]);

  useEffect(() => {
    const t = setInterval(() => setNow(clock()), 15_000);
    return () => clearInterval(t);
  }, [clock]);

  useEffect(() => setNow(clock()), [data.connection, clock]);

  useEffect(() => {
    if (snapshot === null) return;
    setNow(clock());
    const lines = announcements(shownBefore.current, snapshot);
    if (lines.length > 0) setSaid(lines.join(' '));
    shownBefore.current = snapshot;
  }, [snapshot, clock]);

  useEffect(() => {
    if (notice === null) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  useAutoBackup(client, snapshot?.autoBackup?.every ?? 'off', (fileName) => {
    setNotice({ text: (lang) => lang === 'it' ? `Backup automatico salvato: ${fileName}.` : `Automatic backup saved: ${fileName}.`, tone: 'ok' });
  }, data.refresh);

  useEffect(() => {
    if (ui.sheet !== null) return;
    const el = opener.current;
    opener.current = null;
    if (el !== null && el.isConnected) el.focus();
  }, [ui.sheet]);

  /** Marks `key` as working while `ask` runs, refreshes, and reports a refusal as a notice. */
  const track = async <T,>(ask: () => Promise<Reply<T>>, key: string | undefined, refresh: boolean): Promise<Reply<T>> => {
    if (key !== undefined) setPending(key);
    const reply = await ask();
    if (key !== undefined) setPending((k) => (k === key ? null : k));
    if (refresh) data.refresh();
    if (!reply.ok) setNotice({ text: (lang) => lang === 'it' ? `Operazione non riuscita. ${errorText(reply.error.message, lang)}` : `Not done: ${reply.error.message}`, tone: 'error' });
    return reply;
  };
  const send = <C extends Command>(command: C, key?: string): Promise<ReplyOf<C>> => track(() => client.send(command), key, command.type !== 'library' && command.type !== 'review-insights');
  const exportFile = (format: ExportFormat, filter: LibraryFilter | undefined, key: string): Promise<Reply<SavedExport>> =>
    track(() => client.exportFile(format, filter), key, true);
  const restoreFile = (fileName: string, file: Blob, key: string): Promise<Reply<CommandResult['restore-backup']>> =>
    track(() => client.restoreFile(fileName, file), key, true);

  const open = (sheet: Sheet): void => {
    if (ui.sheet === null && document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    setUi((u) => ({ ...u, sheet }));
  };
  const close = (): void => setUi((u) => ({ ...u, sheet: null }));

  const startArea = async (): Promise<void> => {
    const check = checkArea(area.draft);
    if (check.build === null) {
      setArea({ ...area, tried: true });
      return;
    }
    const where = area.draft.where.trim();
    setPending('area');
    const place = await client.send({ type: 'geocode', query: where });
    if (!place.ok) {
      setPending(null);
      setArea({ ...area, tried: true, error: `Could not find "${where}". Try the name of a town or city.` });
      return;
    }
    const reply = await send({ type: 'queue-search', config: check.build(place.value.center, where) }, 'area');
    if (reply.ok) {
      const outcome = reply.value;
      setArea(blankArea);
      close();
      setNotice({
        text: (lang) => outcome.tag === 'queued' ? queuedText(lang, outcome.position) : lang === 'it' ? `Ricerca avviata intorno a ${place.value.label}.` : `Area search started around ${place.value.label}.`,
        tone: 'ok',
      });
    } else setArea({ ...area, tried: true, error: reply.error.message });
  };

  /** Builds the config a start would send, the same way, and offers to save it under a name. */
  const saveArea = async (): Promise<void> => {
    const check = checkArea(area.draft);
    if (check.build === null) {
      setArea({ ...area, tried: true });
      return;
    }
    const where = area.draft.where.trim();
    setPending('area-save');
    const place = await client.send({ type: 'geocode', query: where });
    setPending(null);
    if (!place.ok) {
      setArea({ ...area, tried: true, error: `Could not find "${where}". Try the name of a town or city.` });
      return;
    }
    const config = check.build(place.value.center, where);
    if (config.kind === 'area') open({ kind: 'save-search', config, name: suggestedName(language, config) });
  };

  const saveView = (view: MapView): void => {
    const check = checkView(view, mapView.keywords);
    if (check.config === null || check.config.kind !== 'area') {
      setMapView({ ...mapView, tried: true });
      return;
    }
    open({ kind: 'save-search', config: check.config, name: suggestedName(language, check.config) });
  };

  const startView = async (view: MapView): Promise<void> => {
    const check = checkView(view, mapView.keywords);
    if (check.config === null) {
      setMapView({ ...mapView, tried: true });
      return;
    }
    const reply = await send({ type: 'queue-search', config: check.config }, 'view');
    if (reply.ok) {
      const outcome = reply.value;
      setMapView(BLANK_VIEW);
      close();
      setNotice({ text: (lang) => outcome.tag === 'queued' ? queuedText(lang, outcome.position) : translator(lang)('Area search started on this Maps view.'), tone: 'ok' });
    } else setMapView({ ...mapView, tried: true, error: reply.error.message });
  };

  const act = (action: Action, key?: string): void => {
    switch (action.kind) {
      case 'command':
        void send(action.command, key ?? 'primary');
        return;
      case 'sheet':
        open(action.sheet);
        return;
      case 'start-area':
        void startArea();
        return;
    }
  };

  const goHome = (): void => {
    setSettingsDraft(null);
    setUi({ view: 'home', sheet: null });
  };

  const sheetOpen = ui.sheet !== null;
  const dockPose: DockPose = { away: sheetOpen, compact: scroll.down && scroll.under && !scroll.atEnd, calm: scroll.atEnd };
  const panel: Panel | null =
    snapshot === null ? null : { snapshot, now, send, exportFile, restoreFile, act, pending, open, close, notify: setNotice, lens };

  const runs = snapshot === null ? [] : nowRuns(snapshot, now);
  const hero = ui.view === 'home' && snapshot !== null ? heroRun(runs) : null;
  const sDraft = settingsDraft ?? (snapshot === null ? null : draftFromSettings(snapshot.settings));
  const sCheck = sDraft === null ? null : checkSettings(sDraft);
  const dirty = sCheck !== null && snapshot !== null && (!sCheck.ok || !sameSettings(sCheck.settings, snapshot.settings));

  let main;
  if (snapshot === null || panel === null) {
    main =
      data.error === null ? (
        <div class="state-page" role="status">
          <i class="spin big" aria-hidden="true" />
          <p>{tr('Connecting to Ghost Map.')}</p>
        </div>
      ) : (
        <div class="state-page">
          <span class="state-ic warn">
            <Icon name="alert" />
          </span>
          <h2>{tr('Ghost Map is not answering')}</h2>
          <p>{tr('The background worker did not reply, so there is nothing to show yet. Your data is safe: it is stored in this browser.')}</p>
          <p class="muted small">{tr('Reason given:')} {errorText(data.error.message, language)}</p>
          <p class="muted">{tr('Press Try again. If it keeps failing, reload the extension from chrome://extensions.')}</p>
        </div>
      );
  } else if (ui.view === 'settings' && sDraft !== null) {
    main = <SettingsPage draft={sDraft} onChange={setSettingsDraft} />;
  } else if (isLibraryEmpty(snapshot)) {
    main = <FirstRun area={area} setArea={setArea} startArea={() => void startArea()} />;
  } else {
    main = (
      <>
        {hero === null ? null : <MapHero rv={hero} />}
        <NowSection runs={runs} hero={hero} />
        <QueueSection />
        <NextSection />
        <LibrarySection />
        <ActivitySection />
      </>
    );
  }

  let dock = null;
  if (snapshot === null) {
    dock =
      data.error === null ? null : (
        <Dock label={tr('Actions')} pose={dockPose} lens={lens}>
          <Button label={tr('Try again')} icon="refresh" kind="tinted" class="grow primary" onClick={data.refresh} />
        </Dock>
      );
  } else if (ui.view === 'settings') {
    dock = (
      <Dock label={tr('Settings actions')} pose={dockPose} lens={lens}>
        <Button label={tr('Cancel')} kind="glassy" class="grow" onClick={goHome} />
        <Button
          label={tr('Save')}
          icon="check"
          kind="tinted"
          class="grow primary"
          disabled={!dirty || sCheck === null || !sCheck.ok}
          busy={pending === 'settings'}
          onClick={() => {
            if (sCheck === null || !sCheck.ok) return;
            void send({ type: 'save-settings', settings: sCheck.settings }, 'settings').then((r) => {
              if (!r.ok) return;
              setNotice({ text: (lang) => translator(lang)('Settings saved. New jobs use them.'), tone: 'ok' });
              goHome();
            });
          }}
        />
      </Dock>
    );
  } else {
    const primary = primaryFor(snapshot, now);
    const stoppable = runs.find(isLive);
    dock = (
      <Dock label={tr('Actions')} pose={dockPose} lens={lens}>
        {stoppable === undefined ? null : (
          <Button
            label={`${it ? 'Ferma' : 'Stop'} ${KIND_NAME[stoppable.run.config.kind].toLowerCase()}`}
            icon="stop"
            iconOnly
            kind="quiet"
            class="lead"
            onClick={() => open({ kind: 'stop', runId: stoppable.run.id })}
          />
        )}
        <PrimaryButton primary={primary} busy={pending === 'primary' || (primary.action.kind === 'start-area' && pending === 'area')} onAct={(a) => act(a)} />
      </Dock>
    );
  }

  const drafts = {
    area,
    setArea,
    startArea: () => void startArea(),
    view: mapView,
    setView: setMapView,
    startView: (view: MapView) => void startView(view),
    saveArea: () => void saveArea(),
    saveView,
    reviews: reviews ?? { perPlace: String(snapshot?.settings.reviews.perPlace ?? 50), scope: 'without-reviews' as const },
    setReviews,
    importFile: initial?.importFile ?? null,
  };

  const shell = (
    <div class={`panel view-${ui.view}${lens ? ' lens' : ''}`} id="panel">
      <Header
        snapshot={snapshot}
        connection={data.connection}
        view={ui.view}
        sheetOpen={sheetOpen}
        condensed={scroll.under}
        lens={lens}
        onSettings={() => setUi({ view: 'settings', sheet: null })}
        onBack={goHome}
      />
      <div class="edge-top" aria-hidden="true" />
      <main class={`scroller${hero === null ? '' : ' has-hero'}`} id="scroller" inert={sheetOpen} key={ui.view}>
        {data.connection === 'reconnecting' && snapshot !== null ? (
          <p class="banner" role="status">
            <Icon name="wifi" />
            <span>
              {it ? `Ultimo aggiornamento: ${data.receivedAt === null ? 'precedente' : ago(data.receivedAt, now)}. Riconnessione al processo in background.` :
                `Showing the last update, from ${data.receivedAt === null ? 'earlier' : ago(data.receivedAt, now)}. Reconnecting to the background worker.`}
            </span>
          </p>
        ) : null}
        {main}
        <div class="dock-space" />
      </main>
      <div class="edge-bottom" aria-hidden="true" />
      {dock}
      {ui.sheet !== null && panel !== null ? <SheetView sheet={ui.sheet} drafts={drafts} /> : null}
      {notice === null ? null : (
        <p class={`toast t-${notice.tone}${sheetOpen ? ' over-sheet' : ''}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <Icon name={notice.tone === 'error' ? 'alert' : 'check'} />
          <span>{notice.text(language)}</span>
        </p>
      )}
      <div class="sr-only" role="status" aria-live="polite">
        {said}
      </div>
    </div>
  );
  return <LanguageContext.Provider value={language}>{panel === null ? shell : <PanelContext.Provider value={panel}>{shell}</PanelContext.Provider>}</LanguageContext.Provider>;
}
