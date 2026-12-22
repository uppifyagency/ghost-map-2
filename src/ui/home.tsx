// The home page: what is running now, what to do next, the library and the activity log.
import { useLanguage, type Message } from './i18n';
import { formatFor, missingText } from './format';
import type { UiLanguage } from '../contract';
import { Fragment, type ComponentChildren } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import type { Activity, RunConfig, RunId, RunKind, RunView } from '../contract';
import { rectSizeKm } from '../core/geo';
import { Icon, type IconName } from './icons';
import { HexLegend, HexMap } from './hexmap';
import { usePanel } from './context';
import { displayedCoverage, saturatedLeaves, truthFor, type Truth } from './truth';
import { Button, Fact, Num, Pill, TallyBar } from './widgets';

const KIND_ICON: Readonly<Record<RunKind, IconName>> = {
  manual: 'eye',
  area: 'hex',
  enrich: 'globe',
  reviews: 'star',
  email: 'mail',
  restore: 'database',
};

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The run whose map continues under the glass header. */
export function heroRun(runs: readonly RunView[]): RunView | null {
  const top = runs[0];
  return top !== undefined && top.run.config.kind === 'area' && top.cells.length > 0 ? top : null;
}

export function MapHero({ rv }: { readonly rv: RunView }) {
  const language = useLanguage();
  const { runTruth } = truthFor(language);
  return (
    <div class="map-hero">
      <HexMap cells={rv.cells} numbered={runTruth(rv).tag === 'incomplete'} class="hero" />
    </div>
  );
}

function blockedSince(activity: readonly Activity[], cause: string): number | null {
  const hit = activity.find((a) => a.type === 'blocked' && a.outcome === cause);
  return hit === undefined ? null : hit.at;
}

/** The card's second line, as phrases that each wrap as one piece: "53 of 97 searches done", "about 38 min left (estimate)". */
function subtitle(language: UiLanguage, rv: RunView, truth: Truth, now: number): readonly string[] {
  const { it, ago, eta } = formatFor(language);
  const { progressLine } = truthFor(language);
  const progress = progressLine(rv);
  if (truth.tag === 'working' || truth.tag === 'waiting') return [progress, eta(rv.etaMs)].filter((x) => x !== null);
  if (rv.run.endedAt !== null) return [`${it ? 'Fine:' : 'Ended'} ${ago(rv.run.endedAt, now)}`];
  return [progress ?? `${it ? 'Inizio:' : 'Started'} ${ago(rv.run.createdAt, now)}`];
}

function Callout({ tone, icon, title, children }: { readonly tone: 'warn' | 'info'; readonly icon: IconName; readonly title: string; readonly children?: ComponentChildren }) {
  return (
    <div class={`callout ${tone}`}>
      <Icon name={icon} />
      <div>
        <b>{title}</b>
        {children}
      </div>
    </div>
  );
}

function RunState({ rv, truth }: { readonly rv: RunView; readonly truth: Truth }) {
  const language = useLanguage();
  const { tr, it, plural, ago, duration, JOB_UNIT } = formatFor(language);
  const { BLOCKED_TEXT, mainTally } = truthFor(language);
  const p = usePanel();
  const m = mainTally(rv);
  const notDone = m === null ? 0 : m.tally.total - m.tally.done;
  const unit = m === null ? (it ? 'lavori' : 'jobs') : JOB_UNIT[m.kind][1];
  switch (truth.tag) {
    case 'needs-you': {
      const text = BLOCKED_TEXT[truth.cause];
      const since = blockedSince(p.snapshot.activity, truth.cause);
      return (
        <Callout tone="warn" icon="shield" title={text.headline}>
          <p>{text.todo}</p>
          <p class="small">
            {since === null ? '' : `${it ? 'Blocco:' : 'Blocked'} ${ago(since, p.now)}. `}
            {it ? 'I dati salvati sono al sicuro. Alla ripresa verranno ritentate le operazioni bloccate.' : `Saved data is safe, and blocked ${unit} are tried again on resume.`}
          </p>
          {truth.cause === 'rate_limited' ? null : (
            <div class="row-btns">
              <Button label={tr('Resume')} icon="play" busy={p.pending === `resume-${rv.run.id}`} onClick={() => void p.send({ type: 'resume-run', runId: rv.run.id }, `resume-${rv.run.id}`)} />
            </div>
          )}
        </Callout>
      );
    }
    case 'no-network':
      return (
        <Callout tone="warn" icon="wifi" title={tr('No network')}>
          <p>{tr('The run stopped because requests could not reach the internet. Check the connection, then press Resume.')}</p>
        </Callout>
      );
    case 'waiting': {
      const left = truth.until - p.now;
      const when = left > 0 ? (it ? `tra ${duration(left)}` : `in ${duration(left)}`) : it ? 'adesso' : 'now';
      return truth.cause === 'network' ? (
        <Callout tone="warn" icon="wifi" title={tr('No network')}>
          <p>{it ? `Le richieste non raggiungono internet. La ricerca riparte da sola quando la connessione torna: prossimo tentativo ${when}.` : `Requests cannot reach the internet. The search goes on by itself when the connection is back: next try ${when}.`}</p>
        </Callout>
      ) : (
        <Callout tone="warn" icon="shield" title={tr('Google is limiting requests')}>
          <p>{it ? `La ricerca aspetta prima di chiedere di nuovo a Google: prossimo tentativo ${when}. I dati salvati sono al sicuro.` : `The search waits before asking Google again: next try ${when}. Saved data is safe.`}</p>
        </Callout>
      );
    }
    case 'paused':
      return <p class="state-line">{tr('Paused by you. Nothing runs until you resume.')}</p>;
    case 'stopped':
      return <p class="state-line">{tr('Stopped by you.')} {notDone > 0 ? it ? `Da completare: ${plural(notDone, JOB_UNIT[m?.kind ?? 'cell'][0], unit)}.` : `${plural(notDone, JOB_UNIT[m?.kind ?? 'cell'][0], unit)} ${notDone === 1 ? 'was' : 'were'} not done.` : ''}</p>;
    case 'incomplete':
      return (
        <Callout tone="warn" icon="alert" title={it ? plural(truth.missing, 'missing search') : `${plural(truth.missing, 'search', 'searches')} missing`}>
          <p>{displayedCoverage(rv)}% {it ? 'della zona coperto. Sotto trovi le ricerche mancanti e i motivi.' : 'of the area is covered. The missing searches are listed below with the reason.'}</p>
        </Callout>
      );
    case 'working':
    case 'finished':
      return null;
  }
}

function AreaBody({ rv, truth, hero }: { readonly rv: RunView; readonly truth: Truth; readonly hero: boolean }) {
  const language = useLanguage();
  const { tr, it, plural, count, OUTCOME_TEXT } = formatFor(language);
  const { mainTally } = truthFor(language);
  const c = rv.run.config;
  if (c.kind !== 'area') return null;
  const m = mainTally(rv);
  const capped = saturatedLeaves(rv);
  return (
    <>
      {hero ? null : (
        <div class="map-wrap">
          <HexMap cells={rv.cells} numbered={truth.tag === 'incomplete'} />
        </div>
      )}
      <HexLegend cells={rv.cells} />
      {capped > 0 ? (
        <Callout tone="warn" icon="alert" title={it ? `${plural(capped, 'search')} al limite dei risultati` : `${plural(capped, 'search', 'searches')} hit the result limit`}>
          <p>{it ? 'Queste celle non si possono suddividere ancora. Anche con copertura completa potrebbero mancare attività.' : 'These cells cannot be split further. Some places may be missing even with full area coverage.'}</p>
        </Callout>
      ) : null}
      <dl class="facts">
        <Fact label={tr('Places found')}>
          <Num value={rv.yielded} />
        </Fact>
        <Fact label={tr('Searches done')}>
          <Num value={m?.tally.done ?? 0} />
          <small>/{count(m?.tally.total ?? 0)}</small>
        </Fact>
        <Fact label={tr('Area covered')}>
          <Num value={displayedCoverage(rv)} />
          <small>%</small>
        </Fact>
      </dl>
      <p class="meta">
        {areaLine(language, c)} · {c.keywords.join(', ')}
      </p>
      {(truth.tag === 'incomplete' || truth.tag === 'stopped') && rv.missingCells.length > 0 ? (
        <ul class="missing" aria-label={tr('Missing searches')}>
          {rv.missingCells.map((mc) => (
            <li key={`${mc.cell}-${mc.keyword}`}>
              <span class="cell-id">{tr('Cell')} {mc.cell}</span>
              <span class="kw">{mc.keyword}</span>
              <span class={mc.outcome === 'captcha' || mc.outcome === 'consent' || mc.outcome === 'rate_limited' ? 'why warn' : 'why'}>{mc.outcome === 'ok' ? (it ? 'Altre pagine in attesa' : 'More pages pending') : OUTCOME_TEXT[mc.outcome]}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function JobBody({ rv, truth }: { readonly rv: RunView; readonly truth: Truth }) {
  const language = useLanguage();
  const { tr, it, count, JOB_UNIT, YIELD_UNIT } = formatFor(language);
  const { isLive, mainTally } = truthFor(language);
  const p = usePanel();
  const c = rv.run.config;
  const m = mainTally(rv);
  const [, yieldMany] = YIELD_UNIT[c.kind];
  const settings = p.snapshot.settings;
  const live = isLive(rv);
  return (
    <>
      {m === null ? null : <TallyBar tally={m.tally} unit={JOB_UNIT[m.kind][1]} />}
      <dl class="facts">
        <Fact label={it ? yieldMany : `${cap(yieldMany)} saved`}>
          <Num value={rv.yielded} />
        </Fact>
        {m === null ? null : (
          <Fact label={cap(JOB_UNIT[m.kind][1])}>
            <Num value={m.tally.done} />
            <small>/{count(m.tally.total)}</small>
          </Fact>
        )}
        {m === null ? null : (
          <Fact label={tr('Gave nothing')}>
            <Num value={m.tally.failed} />
          </Fact>
        )}
      </dl>
      {c.kind === 'manual' ? <p class="meta">{tr('Scroll a search in Google Maps. Every place you see is saved here.')}</p> : null}
      {c.kind === 'email' && live ? (
        <p class="meta">
          {tr(EMAIL_SCOPE_TEXT[c.scope])} · {settings.email.concurrency} {it ? 'in parallelo' : 'at once'} ·{' '}
          {settings.email.requestsPerMinute} {it ? 'richieste al minuto' : 'requests a minute'}
        </p>
      ) : null}
      {c.kind === 'reviews' && live ? (
        <p class="meta">
          {it ? `Fino a ${c.perPlace} per attività` : `Newest ${c.perPlace} per business`} · {c.scope === 'history' ? (it ? 'incluse le recensioni precedenti' : 'including older reviews') : c.scope === 'all' ? tr('all businesses') : tr('only businesses without reviews')} · {it ? 'nomi degli autori' : 'reviewer names'}{' '}
          {settings.reviews.collectAuthorName ? (it ? 'attivati' : 'on') : (it ? 'disattivati' : 'off')}
        </p>
      ) : null}
      {c.kind === 'email' && (truth.tag === 'finished' || truth.tag === 'stopped') && m !== null && m.tally.failed > 0 ? <EmailFailures retryable={m.tally.retryable} failed={m.tally.failed} /> : null}
    </>
  );
}

const EMAIL_SCOPE_TEXT = {
  pending: 'Sites not checked yet',
  'retry-failed': 'Sites that gave no email before',
  recheck: 'Sites that gave nothing, asked again',
} as const satisfies Readonly<Record<Extract<RunConfig, { kind: 'email' }>['scope'], Message>>;

function EmailFailures({ failed, retryable }: { readonly failed: number; readonly retryable: number }) {
  const language = useLanguage();
  const { tr, it, count, plural, OUTCOME_TEXT } = formatFor(language);
  const p = usePanel();
  const shown = p.snapshot.failures.slice(0, 4);
  return (
    <div class="failures">
      <p>
        {plural(failed, 'site')} {it ? 'senza email.' : 'gave no email.'} {retryable > 0 ? it ? `Siti da riprovare: ${count(retryable)}.` : `${count(retryable)} can be retried.` : tr('None can be retried.')}
      </p>
      {shown.length > 0 ? (
        <ul class="missing" aria-label={tr('Sites without an email')}>
          {shown.map((f) => (
            <li key={f.placeKey}>
              <span class="kw">{f.website ?? f.title}</span>
              <span class="why">{OUTCOME_TEXT[f.outcome]}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {retryable > 0 ? (
        <div class="row-btns">
          <Button
            label={`${it ? 'Ricontrolla' : 'Retry'} ${plural(retryable, 'site')}`}
            icon="refresh"
            busy={p.pending === 'email-retry'}
            onClick={() => void p.send({ type: 'start-run', config: { kind: 'email', scope: 'retry-failed' } }, 'email-retry')}
          />
        </div>
      ) : null}
    </div>
  );
}

export function RunCard({ rv, hero }: { readonly rv: RunView; readonly hero: boolean }) {
  const language = useLanguage();
  const { tr, it, count, plural, activeLabel } = formatFor(language);
  const { runTruth, runName } = truthFor(language);
  const p = usePanel();
  const truth = runTruth(rv);
  const sub = subtitle(language, rv, truth, p.now);
  const headId = `run-h-${rv.run.id}`;
  const tone = truth.tag === 'needs-you' || truth.tag === 'incomplete' || truth.tag === 'no-network' || truth.tag === 'waiting' ? 'warn' : truth.tag === 'working' ? 'live' : 'neutral';
  return (
    <article class={`card run t-${tone}`} id={`run-${rv.run.id}`} aria-labelledby={headId} tabIndex={-1}>
      <header class="card-head">
        <span class="kind-ic">
          <Icon name={KIND_ICON[rv.run.config.kind]} />
        </span>
        <div class="ttl">
          <h3 id={headId}>{runName(rv)}</h3>
          {sub.length === 0 ? null : (
            <p>
              {sub.map((part, i) => (
                <Fragment key={part}>
                  {i > 0 ? ' · ' : null}
                  <span class="phrase">{part}</span>
                </Fragment>
              ))}
            </p>
          )}
        </div>
        <Pill truth={truth} />
      </header>
      <RunState rv={rv} truth={truth} />
      {(rv.outcomes.parse_error ?? 0) > 0 ? (
        <Callout tone="warn" icon="alert" title={it ? `Struttura cambiata: ${plural(rv.outcomes.parse_error ?? 0, 'page')}` : `${plural(rv.outcomes.parse_error ?? 0, 'page')} changed shape`}>
          <p>{tr('Google answered with a page Ghost Map cannot read. Retrying will not help until the extension is updated.')}</p>
        </Callout>
      ) : null}
      {rv.run.config.kind === 'restore' && (rv.run.config.missingRows ?? 0) > 0 ? (
        <Callout tone="warn" icon="alert" title={it ? 'File incompleto' : 'Incomplete file'}>
          <p>{missingText(language, rv.run.config.missingRows ?? 0, rv.run.config.declaredRows)}</p>
        </Callout>
      ) : null}
      {rv.run.config.kind === 'area' ? <AreaBody rv={rv} truth={truth} hero={hero} /> : <JobBody rv={rv} truth={truth} />}
      {rv.active.length > 0 ? (
        <div class="active">
          <h4>{tr('Working on')}</h4>
          <ul>
            {rv.active.slice(0, 5).map((a, i) => (
              <li key={`${a.subject}#${i}`}>
                <i class="spin" aria-hidden="true" />
                <span>{activeLabel(a)}</span>
              </li>
            ))}
            {rv.active.length > 5 ? <li class="more">{it ? `e altri ${count(rv.active.length - 5)}` : `and ${count(rv.active.length - 5)} more`}</li> : null}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

/** A second live run, one line at the top of "Now", while its own card is off screen. */
function Strip({ rv, away }: { readonly rv: RunView; readonly away: boolean }) {
  const language = useLanguage();
  const { KIND_NAME } = formatFor(language);
  const { runTruth, progressLine } = truthFor(language);
  const truth = runTruth(rv);
  const progress = progressLine(rv);
  return (
    <button
      type="button"
      inert={away}
      class={`strip t-${truth.tag === 'needs-you' ? 'warn' : truth.tag === 'working' ? 'live' : 'neutral'}${away ? ' away' : ''}`}
      onClick={() => {
        const card = document.getElementById(`run-${rv.run.id}`);
        card?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        card?.focus({ preventScroll: true });
      }}
    >
      <Icon name={KIND_ICON[rv.run.config.kind]} />
      <span class="strip-text">
        <b>{KIND_NAME[rv.run.config.kind]}</b>
        {progress === null ? null : <span> · {progress}</span>}
      </span>
      <Pill truth={truth} />
      <Icon name="chevron" class="chev" />
    </button>
  );
}

/** The header covers the top of the scroller and the action bar its bottom. */
const BAND_TOP = 64;
const BAND_BOTTOM = 88;

/** The run cards whose heading is out of the readable band between the header and the action bar. */
function useOffscreenCards(ids: readonly RunId[]): ReadonlySet<RunId> {
  const [off, setOff] = useState<ReadonlySet<RunId>>(() => new Set());
  const key = ids.join(' ');
  useLayoutEffect(() => {
    const scroller = document.getElementById('scroller');
    if (scroller === null || ids.length === 0) return;
    const heads = new Map<Element, RunId>();
    for (const id of ids) {
      const h = document.querySelector(`#run-${CSS.escape(id)} .card-head`);
      if (h !== null) heads.set(h, id);
    }
    const band = scroller.getBoundingClientRect();
    const hidden = (r: DOMRectReadOnly): boolean => r.top < band.top + BAND_TOP || r.bottom > band.bottom - BAND_BOTTOM;
    // First answer before paint, so a strip never flashes in or out on load.
    setOff(new Set([...heads].filter(([h]) => hidden(h.getBoundingClientRect())).map(([, id]) => id)));
    const io = new IntersectionObserver(
      (entries) =>
        setOff((prev) => {
          const next = new Set(prev);
          for (const e of entries) {
            const id = heads.get(e.target);
            if (id === undefined) continue;
            if (e.intersectionRatio > 0.99) next.delete(id);
            else next.add(id);
          }
          return next.size === prev.size && [...next].every((x) => prev.has(x)) ? prev : next;
        }),
      { root: scroller, rootMargin: `-${BAND_TOP}px 0px -${BAND_BOTTOM}px 0px`, threshold: [0, 0.99, 1] },
    );
    for (const h of heads.keys()) io.observe(h);
    return () => io.disconnect();
  }, [key]);
  return off;
}

export function NowSection({ runs, hero }: { readonly runs: readonly RunView[]; readonly hero: RunView | null }) {
  const language = useLanguage();
  const { tr } = formatFor(language);
  const { isLive } = truthFor(language);
  const live = runs.filter(isLive);
  const strips = live.length > 1 ? live.slice(1) : [];
  const off = useOffscreenCards(strips.map((rv) => rv.run.id));
  if (runs.length === 0) return null;
  return (
    <section aria-labelledby="sec-now">
      <h2 class="sec" id="sec-now">
        {tr('Now')}
      </h2>
      {strips.length > 0 ? (
        <div class="strips">
          {strips.map((rv) => (
            <Strip key={rv.run.id} rv={rv} away={!off.has(rv.run.id)} />
          ))}
        </div>
      ) : null}
      {runs.map((rv) => (
        <RunCard key={rv.run.id} rv={rv} hero={rv === hero} />
      ))}
    </section>
  );
}

export function NextSection() {
  const language = useLanguage();
  const { tr } = formatFor(language);
  const { nextActions } = truthFor(language);
  const p = usePanel();
  const items = nextActions(p.snapshot, p.now);
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="sec-next">
      <h2 class="sec" id="sec-next">
        {tr('Next')}
      </h2>
      <div class="card list-card">
        {items.map((it) => (
          <Button key={it.id} kind="row" label={it.label} icon={it.icon} busy={p.pending === it.id} onClick={() => p.act(it.action, it.id)} />
        ))}
      </div>
    </section>
  );
}

export function LibrarySection() {
  const language = useLanguage();
  const { tr, it, percent, plural } = formatFor(language);
  const { primaryFor } = truthFor(language);
  const p = usePanel();
  const t = p.snapshot.totals;
  const exportIsPrimary = primaryFor(p.snapshot, p.now).action.kind === 'sheet';
  const row = (icon: IconName, label: string, value: number, of: number | null) => (
    <li>
      <Icon name={icon} />
      <span>{label}</span>
      <b>
        <Num value={value} />
      </b>
      <small>{of === null ? '' : `${percent(value, of)}%`}</small>
    </li>
  );
  return (
    <section aria-labelledby="sec-library">
      <h2 class="sec" id="sec-library">
        {tr('Library')}
      </h2>
      <div class="card">
        {t.places === 0 && t.reviews === 0 ? (
          <p class="empty-note">{tr('No places yet. They arrive from an area search, from Google Maps while you scroll, or from an imported list of websites.')}</p>
        ) : (
          <ul class="rows">
            {row('pin', tr('Places'), t.places, null)}
            {row('download', it ? 'Luoghi nel CSV' : 'Places in CSV', t.exportablePlaces, null)}
            {row('pin', it ? 'Fuori zona' : 'Outside search area', t.outOfRadius, null)}
            {row('mail', it ? 'Indirizzi email esportabili' : 'Exportable email addresses', t.exportableEmails, null)}
            {row('phone', tr('With phone'), t.withPhone, t.places)}
            {row('globe', tr('With website'), t.withWebsite, t.places)}
            {row('mail', tr('With email'), t.withEmail, t.places)}
            {row('star', `${tr('Reviews')}, ${plural(t.placesWithReviews, 'business', 'businesses')}`, t.reviews, null)}
          </ul>
        )}
        <div class="card-foot">
          <Button kind="link" label={it ? 'Sfoglia archivio' : 'Browse library'} icon="list" onClick={() => p.open({ kind: 'library' })} />
        </div>
        {exportIsPrimary || t.places === 0 ? null : (
          <div class="card-foot">
            <Button kind="link" label={tr('Export files')} icon="download" onClick={() => p.open({ kind: 'export' })} />
          </div>
        )}
      </div>
    </section>
  );
}

function activityLine(language: UiLanguage, a: Activity): { readonly icon: IconName; readonly text: string; readonly tone: 'plain' | 'warn' | 'ok' } {
  const { it, plural, jobLabel, placesFoundLine, OUTCOME_TEXT, KIND_NAME } = formatFor(language);
  switch (a.type) {
    case 'place-found':
      return { icon: 'pin', text: placesFoundLine(a.title, a.count), tone: 'plain' };
    case 'email-found':
      return { icon: 'mail', text: `${a.title}: ${plural(a.count, 'email')}`, tone: 'plain' };
    case 'reviews-saved':
      return { icon: 'star', text: `${a.title}: ${plural(a.count, 'review')}`, tone: 'plain' };
    case 'job-failed':
      return { icon: 'alert', text: `${jobLabel(a.jobKind, a.subject)}: ${OUTCOME_TEXT[a.outcome]}`, tone: a.outcome === 'captcha' || a.outcome === 'consent' || a.outcome === 'rate_limited' ? 'warn' : 'plain' };
    case 'blocked':
      return { icon: 'shield', text: it ? `Blocco su ${a.host}: ${OUTCOME_TEXT[a.outcome]}` : `Blocked by ${OUTCOME_TEXT[a.outcome].toLowerCase()} on ${a.host}`, tone: 'warn' };
    case 'run-ended': {
      const feminine = a.runKind === 'area' || a.runKind === 'email';
      const status = {
        done: feminine ? 'conclusa' : 'concluso',
        stopped: feminine ? 'interrotta' : 'interrotto',
        paused: 'in pausa',
        running: 'in corso',
      }[a.status];
      return { icon: a.status === 'done' ? 'check' : 'stop', text: it ? `${KIND_NAME[a.runKind]} ${status}` : `${KIND_NAME[a.runKind]} ${a.status === 'done' ? 'finished' : a.status}`, tone: a.status === 'done' ? 'ok' : 'plain' };
    }
  }
}

export function ActivitySection() {
  const language = useLanguage();
  const { tr, age } = formatFor(language);
  const p = usePanel();
  const list = p.snapshot.activity.slice(0, 12);
  return (
    <section aria-labelledby="sec-activity">
      <h2 class="sec" id="sec-activity">
        {tr('Recent activity')}
      </h2>
      <div class="card">
        {list.length === 0 ? (
          <p class="empty-note">{tr('Nothing yet. Every place, email and review saved shows up here with its time, and stays after you close the panel.')}</p>
        ) : (
          <ol class="timeline">
            {list.map((a) => {
              const line = activityLine(language, a);
              return (
                <li key={a.seq} class={`t-${line.tone}`}>
                  <Icon name={line.icon} />
                  <span>{line.text}</span>
                  <time dateTime={new Date(a.at).toISOString()}>{age(a.at, p.now)}</time>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}

function areaLine(language: UiLanguage, c: Extract<RunConfig, { kind: 'area' }>): string {
  const { it, areaLabel } = formatFor(language);
  switch (c.shape.kind) {
    case 'circle':
      return `${c.shape.radiusKm} km ${it ? 'intorno a' : 'around'} ${c.label}`;
    case 'rect': {
      const { widthKm, heightKm } = rectSizeKm(c.shape.bounds);
      return `${widthKm.toFixed(1)} × ${heightKm.toFixed(1)} km · ${areaLabel(c)}`;
    }
  }
}
