// What customers like and complain about, read from the saved reviews when the user asks.
import { useState } from 'preact/hooks';
import type { InsightScope, ReviewInsights, StarCounts, TrendBucket, TrendPeriod, WordGroup } from '../contract';
import { averageStars } from '../core/review-insights';
import { usePanel } from './context';
import { formatFor } from './format';
import { errorText, useLanguage } from './i18n';
import { Button } from './widgets';
import './review-insights.css';

type Format = ReturnType<typeof formatFor>;

/** A button that computes the analysis on demand, then the analysis with its bases. */
export function ReviewInsightsPanel({ scope }: { readonly scope: InsightScope }) {
  const language = useLanguage();
  const f = formatFor(language);
  const { it } = f;
  const p = usePanel();
  const [state, setState] = useState<{ data: ReviewInsights; at: number } | { error: string } | null>(null);
  const busyKey = scope.tag === 'place' ? `insights:${scope.placeKey}` : 'insights:library';
  const load = async () => {
    const reply = await p.send({ type: 'review-insights', scope }, busyKey);
    setState(reply.ok ? { data: reply.value, at: Date.now() } : { error: reply.error.message });
  };
  const busy = p.pending === busyKey;
  if (state === null || 'error' in state) {
    return <div class="insights-open">
      <Button label={it ? 'Analizza le recensioni' : 'Analyze reviews'} icon="star" kind="tinted" busy={busy} onClick={() => void load()} />
      {state !== null && <p role="alert">{errorText(state.error, language)}</p>}
    </div>;
  }
  const { data, at } = state;
  return <section class="insights" aria-label={it ? 'Analisi delle recensioni' : 'Review analysis'}>
    <div class="insights-head">
      <strong>{it ? 'Analisi delle recensioni' : 'Review analysis'}</strong>
      <div>
        <Button label={it ? 'Aggiorna' : 'Refresh'} kind="link" busy={busy} onClick={() => void load()} />
        <Button label={it ? 'Chiudi' : 'Hide'} kind="link" onClick={() => setState(null)} />
      </div>
    </div>
    <p class="insights-base" data-testid="insights-base">
      {scope.tag === 'library'
        ? it ? `Basata su ${f.plural(data.reviews, 'review')} di ${f.plural(data.places, 'business', 'businesses')} che rispettano i filtri, alle ${time(at, f)}.`
          : `Based on ${f.plural(data.reviews, 'review')} from ${f.plural(data.places, 'business', 'businesses')} matching the filters, as of ${time(at, f)}.`
        : it ? `Basata su ${f.plural(data.reviews, 'review')} scaricate, alle ${time(at, f)}.`
          : `Based on ${f.plural(data.reviews, 'review')} downloaded, as of ${time(at, f)}.`}
    </p>
    {data.reviews === 0 ? <p role="status">{it ? 'Nessuna recensione scaricata da analizzare.' : 'No downloaded reviews to analyze.'}</p> : <>
      <Ratings stars={data.stars} f={f} />
      <Replies data={data} f={f} />
      <Trend data={data} f={f} />
      <Words data={data} f={f} />
    </>}
  </section>;
}

const time = (at: number, f: Format): string => new Date(at).toLocaleTimeString(f.it ? 'it-IT' : 'en-US', { hour: '2-digit', minute: '2-digit' });
const decimal = (n: number, f: Format): string => n.toLocaleString(f.it ? 'it-IT' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const sum = (stars: StarCounts): number => stars.reduce((a, b) => a + b, 0);

function Ratings({ stars, f }: { readonly stars: StarCounts; readonly f: Format }) {
  const total = sum(stars);
  const avg = averageStars(stars);
  const most = Math.max(...stars);
  return <div class="insights-block">
    <h3>{f.it ? 'Voti' : 'Ratings'}</h3>
    <p class="insights-big" data-testid="insights-average">
      {avg === null ? '' : decimal(avg, f)} <span aria-hidden="true">★</span>
      <small>{f.it ? `media su ${f.plural(total, 'review')}` : `average of ${f.plural(total, 'review')}`}</small>
    </p>
    <ul class="insights-bars" aria-label={f.it ? 'Recensioni per voto' : 'Reviews per rating'}>
      {[5, 4, 3, 2, 1].map((star) => {
        const n = stars[star - 1] ?? 0;
        return <li key={star} data-stars={star}>
          <span class="insights-label">{star} <span aria-hidden="true">★</span><span class="sr-only">{f.it ? (star === 1 ? ' stella' : ' stelle') : (star === 1 ? ' star' : ' stars')}</span></span>
          <span class="insights-track" aria-hidden="true"><span style={{ width: `${most > 0 ? (n / most) * 100 : 0}%` }} /></span>
          <span class="insights-value">{f.count(n)} · {f.percent(n, total)}%</span>
        </li>;
      })}
    </ul>
  </div>;
}

function Replies({ data, f }: { readonly data: ReviewInsights; readonly f: Format }) {
  const low = data.stars[0] + data.stars[1];
  return <div class="insights-block">
    <h3>{f.it ? 'Risposte del titolare' : 'Owner replies'}</h3>
    <p data-testid="insights-replies">{f.it
      ? `Il titolare ha risposto a ${f.count(data.replied)} recensioni su ${f.count(data.reviews)} (${f.percent(data.replied, data.reviews)}%).`
      : `The owner replied to ${f.count(data.replied)} of ${f.plural(data.reviews, 'review')} (${f.percent(data.replied, data.reviews)}%).`}</p>
    {low > 0 && <p>{f.it
      ? `Alle recensioni da 1 o 2 stelle: ${f.count(data.repliedLow)} su ${f.count(low)} (${f.percent(data.repliedLow, low)}%).`
      : `To 1 and 2 star reviews: ${f.count(data.repliedLow)} of ${f.count(low)} (${f.percent(data.repliedLow, low)}%).`}</p>}
  </div>;
}

function periodLabel(start: number, period: TrendPeriod, f: Format): string {
  const d = new Date(start);
  const year = d.getUTCFullYear();
  if (period === 'year') return String(year);
  if (period === 'quarter') return `${f.it ? 'T' : 'Q'}${Math.floor(d.getUTCMonth() / 3) + 1} ${year}`;
  return d.toLocaleDateString(f.it ? 'it-IT' : 'en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const PERIOD_WORD: Readonly<Record<TrendPeriod, readonly [string, string]>> = {
  month: ['month', 'mese'], quarter: ['quarter', 'trimestre'], year: ['year', 'anno'],
};

const W = 320;
const H = 96;
const PAD_TOP = 6;

function Trend({ data, f }: { readonly data: ReviewInsights; readonly f: Format }) {
  const { buckets, period } = data.trend;
  const undated = data.reviews - data.dated.reviews;
  const [en, it] = PERIOD_WORD[period];
  const first = data.dated.first;
  const last = data.dated.last;
  const day = (ms: number) => new Date(ms).toLocaleDateString(f.it ? 'it-IT' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return <div class="insights-block">
    <h3>{f.it ? `Andamento per ${it}` : `Over time, by ${en}`}</h3>
    <p class="insights-note" data-testid="insights-dated">
      {first === null || last === null
        ? f.it ? 'Nessuna recensione ha una data: l’andamento non si può mostrare.' : 'No review has a date, so there is no trend to show.'
        : f.it ? `${f.plural(data.dated.reviews, 'review')} con data, dal ${day(first)} al ${day(last)}.` : `${f.plural(data.dated.reviews, 'review')} with a date, ${day(first)} to ${day(last)}.`}
      {undated > 0 && (f.it ? ` ${f.count(undated)} senza data contano solo nei voti.` : ` ${f.count(undated)} without a date count only in the ratings.`)}
    </p>
    {buckets.length > 0 && <>
      <VolumeChart buckets={buckets} period={period} f={f} />
      <AverageChart buckets={buckets} period={period} f={f} />
      <details class="insights-table">
        <summary>{f.it ? 'Mostra come tabella' : 'Show as table'}</summary>
        <table>
          <thead><tr><th>{f.it ? 'Periodo' : 'Period'}</th><th>{f.it ? 'Recensioni' : 'Reviews'}</th><th>{f.it ? 'Media' : 'Average'}</th><th>{f.it ? 'Risposte' : 'Replies'}</th></tr></thead>
          <tbody>{buckets.map((b) => {
            const avg = averageStars(b.stars);
            return <tr key={b.start}><td>{periodLabel(b.start, period, f)}</td><td>{f.count(b.reviews)}</td><td>{avg === null ? '–' : decimal(avg, f)}</td><td>{f.count(b.replied)}</td></tr>;
          })}</tbody>
        </table>
      </details>
    </>}
  </div>;
}

function Axis({ buckets, period, f }: { readonly buckets: readonly TrendBucket[]; readonly period: TrendPeriod; readonly f: Format }) {
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  if (first === undefined || last === undefined) return null;
  return <div class="insights-axis" aria-hidden="true">
    <span>{periodLabel(first.start, period, f)}</span>
    {last !== first && <span>{periodLabel(last.start, period, f)}</span>}
  </div>;
}

function VolumeChart({ buckets, period, f }: { readonly buckets: readonly TrendBucket[]; readonly period: TrendPeriod; readonly f: Format }) {
  const max = Math.max(1, ...buckets.map((b) => b.reviews));
  const slot = W / buckets.length;
  const bar = Math.max(1, Math.min(24, slot - 2));
  const label = f.it
    ? `Recensioni per periodo, da ${periodLabel(buckets[0]?.start ?? 0, period, f)}: massimo ${f.count(max)} in un periodo. I valori sono nella tabella.`
    : `Reviews per period from ${periodLabel(buckets[0]?.start ?? 0, period, f)}: at most ${f.count(max)} in one period. Values are in the table.`;
  return <figure class="insights-chart">
    <figcaption>{f.it ? 'Recensioni' : 'Reviews'} <small>{f.it ? `max ${f.count(max)}` : `max ${f.count(max)}`}</small></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} class="insights-grid" />
      {buckets.map((b, i) => {
        const h = b.reviews === 0 ? 0 : Math.max(2, ((H - PAD_TOP) * b.reviews) / max);
        return <g key={b.start}>
          <rect x={i * slot + (slot - bar) / 2} y={H - h} width={bar} height={h} rx={Math.min(2, bar / 2)} class="insights-mark" />
          <rect x={i * slot} y="0" width={slot} height={H} class="insights-hit"><title>{`${periodLabel(b.start, period, f)}: ${f.plural(b.reviews, 'review')}`}</title></rect>
        </g>;
      })}
    </svg>
    <Axis buckets={buckets} period={period} f={f} />
  </figure>;
}

function AverageChart({ buckets, period, f }: { readonly buckets: readonly TrendBucket[]; readonly period: TrendPeriod; readonly f: Format }) {
  const slot = W / buckets.length;
  const y = (avg: number) => PAD_TOP + ((5 - avg) / 4) * (H - 2 * PAD_TOP);
  const points = buckets.map((b, i) => ({ b, x: i * slot + slot / 2, avg: averageStars(b.stars) }));
  const segments: string[] = [];
  let current = '';
  for (const pt of points) {
    if (pt.avg === null) {
      if (current !== '') segments.push(current);
      current = '';
      continue;
    }
    current += `${current === '' ? 'M' : 'L'}${pt.x.toFixed(1)},${y(pt.avg).toFixed(1)}`;
  }
  if (current !== '') segments.push(current);
  const known = points.flatMap((pt) => (pt.avg === null ? [] : [pt.avg]));
  const label = f.it
    ? `Voto medio per periodo, scala da 1 a 5: da ${decimal(Math.min(...known), f)} a ${decimal(Math.max(...known), f)}. I valori sono nella tabella.`
    : `Average rating per period on a 1 to 5 scale: from ${decimal(Math.min(...known), f)} to ${decimal(Math.max(...known), f)}. Values are in the table.`;
  return <figure class="insights-chart">
    <figcaption>{f.it ? 'Voto medio' : 'Average rating'} <small>1–5 ★</small></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {[1, 3, 5].map((v) => <g key={v}>
        <line x1="14" x2={W} y1={y(v)} y2={y(v)} class="insights-grid" />
        <text x="0" y={y(v) + 3.5} class="insights-tick">{v}</text>
      </g>)}
      {segments.map((d) => <path key={d} d={d} class="insights-line" />)}
      {points.map(({ b, x, avg }) => avg === null ? null : <g key={b.start}>
        <circle cx={x} cy={y(avg)} r={buckets.length > 40 ? 2 : 3.5} class="insights-dot" />
        <rect x={x - slot / 2} y="0" width={slot} height={H} class="insights-hit">
          <title>{`${periodLabel(b.start, period, f)}: ${decimal(avg, f)} ★, ${f.plural(b.reviews, 'review')}`}</title>
        </rect>
      </g>)}
    </svg>
    <Axis buckets={buckets} period={period} f={f} />
  </figure>;
}

function Words({ data, f }: { readonly data: ReviewInsights; readonly f: Format }) {
  const { text } = data;
  const other = text.withText - text.read;
  return <div class="insights-block">
    <h3>{f.it ? 'Parole ricorrenti' : 'Common words'}</h3>
    <p class="insights-note" data-testid="insights-words-base">{f.it
      ? `Dalle ${f.count(text.read)} recensioni con testo in italiano o inglese, su ${f.count(text.withText)} con testo.${other > 0 ? ` ${f.count(other)} in altre lingue, o in una lingua non riconosciuta, contano solo nei voti e nell’andamento.` : ''} Il numero accanto a ogni parola conta le recensioni che la contengono.`
      : `From ${f.plural(text.read, 'review')} with text in Italian or English, of ${f.count(text.withText)} with text.${other > 0 ? ` ${f.count(other)} in other languages, or in one not recognized, count only in ratings and the trend.` : ''} The number next to each word counts the reviews that contain it.`}</p>
    <div class="insights-words">
      <WordList title={f.it ? 'Nelle recensioni da 1 o 2 stelle' : 'In 1 and 2 star reviews'} group={text.low} testId="insights-low" f={f} />
      <WordList title={f.it ? 'Nelle recensioni da 4 o 5 stelle' : 'In 4 and 5 star reviews'} group={text.high} testId="insights-high" f={f} />
    </div>
  </div>;
}

function WordList({ title, group, testId, f }: { readonly title: string; readonly group: WordGroup; readonly testId: string; readonly f: Format }) {
  return <div data-testid={testId}>
    <h4>{title} <small>{f.plural(group.read, 'review')}</small></h4>
    {group.words.length === 0
      ? <p class="insights-note">{f.it ? 'Nessuna parola compare in almeno 2 recensioni.' : 'No word appears in at least 2 reviews.'}</p>
      : <ol class="insights-bars" aria-label={title}>
        {group.words.map((w) => <li key={w.word}>
          <span class="insights-label" title={w.word}>{w.word}</span>
          <span class="insights-track" aria-hidden="true"><span style={{ width: `${group.read > 0 ? (w.reviews / group.read) * 100 : 0}%` }} /></span>
          <span class="insights-value">{f.count(w.reviews)}</span>
        </li>)}
      </ol>}
  </div>;
}
