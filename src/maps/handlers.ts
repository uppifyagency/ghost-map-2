// The three Maps jobs. Each step is one request through the gate; the rules that
// decide what comes next are the pure functions of ./rules.
import type { ActivityDraft, Job, KindHandler, MapsLocale, Outcome, Refusal, Settings, Step, StepContext, StepNext } from '../contract';
import { childCells, farPages, offsetOf, readCellCursor, takeReviews, tooFar, writeCellCursor } from './rules';

const step = (outcome: Outcome, next: StepNext, rest: Partial<Pick<Step, 'places' | 'reviews' | 'spawn' | 'events'>> = {}): Step => ({
  outcome,
  places: rest.places ?? [],
  reviews: rest.reviews ?? [],
  spawn: rest.spawn ?? [],
  events: rest.events ?? [],
  next,
});

/** A refusal from the gate. The engine's policy decides by outcome; the step says only how long to wait. */
function refused(r: Refusal): Step {
  switch (r.outcome) {
    case 'parse_error':
    case 'not_found':
    case 'forbidden':
      return step(r.outcome, { tag: 'fail', retryable: false });
    case 'consent':
    case 'captcha':
    case 'rate_limited':
    case 'html':
    case 'network':
    case 'deadline':
    case 'breaker_open':
      return step(r.outcome, { tag: 'retry', afterMs: r.retryAfterMs ?? 0 });
  }
}

const localeOf = ({ maps }: Settings): MapsLocale => ({ language: maps.language, country: maps.country });

/** Stop, Pause and lease loss end the step without a word: the engine discards a halted step. */
function halt(ctx: StepContext): void {
  if (ctx.signal.aborted) throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new DOMException('aborted', 'AbortError');
}

async function cell(job: Job<'cell'>, ctx: StepContext): Promise<Step> {
  halt(ctx);
  const { keyword, center, zoom } = job.input;
  const at = readCellCursor(job.cursor);
  const res = await ctx.gate.search({ keyword, center, zoom, cursor: String(at.offset), locale: localeOf(ctx.settings) }, ctx.signal);
  halt(ctx);
  if (!res.ok) return refused(res);
  const page = res.value;
  const first = page.places[0]?.title ?? null;
  const events: ActivityDraft[] = first === null ? [] : [{ type: 'place-found', title: first, count: page.places.length }];
  const found = { places: page.places, events };

  if (page.saturated) return step('saturated', { tag: 'done' }, { ...found, spawn: childCells(job.input) });
  if (page.next === null) return step(at.offset === 0 && page.places.length === 0 ? 'empty' : 'ok', { tag: 'done' }, found);
  const far = farPages(at.far, page.places, center, zoom);
  if (tooFar(far)) return step('ok', { tag: 'done' }, found);
  return step('ok', { tag: 'continue', cursor: writeCellCursor({ offset: offsetOf(page.next), far }) }, found);
}

async function place(job: Job<'place'>, ctx: StepContext): Promise<Step> {
  halt(ctx);
  const hint = await ctx.place(job.input.placeKey);
  if (hint === null) return step('not_found', { tag: 'fail', retryable: false });
  const res = await ctx.gate.place({ placeKey: job.input.placeKey, hint, locale: localeOf(ctx.settings) }, ctx.signal);
  halt(ctx);
  if (!res.ok) return refused(res);
  if (res.value.key !== job.input.placeKey) return step('parse_error', { tag: 'fail', retryable: false });
  return step('ok', { tag: 'done' }, { places: [res.value] });
}

async function reviews(job: Job<'reviews'>, ctx: StepContext): Promise<Step> {
  halt(ctx);
  const { placeKey, limit } = job.input;
  const known = await ctx.place(placeKey);
  if (known === null || known.featureId === null) return step('not_found', { tag: 'fail', retryable: false });
  const room = limit - job.yielded;
  if (room <= 0) return step('ok', { tag: 'done' });
  const res = await ctx.gate.reviews(
    { placeKey, featureId: known.featureId, cursor: job.cursor, collectAuthorName: ctx.settings.reviews.collectAuthorName },
    ctx.signal,
  );
  halt(ctx);
  if (!res.ok) return refused(res);
  const history = job.input.history === true;
  const seen = new Set(job.historyProgress?.ids);
  const page = res.value;
  const reviews = history ? page.reviews.filter((r) => {
    if (r.placeKey !== placeKey || seen.has(r.reviewId)) return false;
    seen.add(r.reviewId);
    return true;
  }) : page.reviews;
  const kept = takeReviews({ reviews, next: page.next }, { room, knownId: history ? null : known.newestReviewId });
  if (history && kept.next !== null && job.historyProgress?.cursors.includes(kept.next)) {
    return step('parse_error', { tag: 'fail', retryable: false }, { reviews: kept.reviews });
  }
  const events: ActivityDraft[] = kept.reviews.length === 0 ? [] : [{ type: 'reviews-saved', title: known.title ?? placeKey, count: kept.reviews.length }];
  const next: StepNext = kept.next === null ? { tag: 'done' } : { tag: 'continue', cursor: kept.next };
  const outcome: Outcome = job.cursor === null && res.value.reviews.length === 0 ? 'empty' : 'ok';
  return step(outcome, next, { reviews: kept.reviews, events });
}

export const cellHandler: KindHandler<'cell'> = { kind: 'cell', run: cell };
export const placeHandler: KindHandler<'place'> = { kind: 'place', run: place };
export const reviewsHandler: KindHandler<'reviews'> = { kind: 'reviews', run: reviews };
