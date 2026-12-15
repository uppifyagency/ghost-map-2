import { describe, expect, it } from 'vitest';
import type { Outcome, Place } from '../contract';
import { fromRows } from './snapshot';
import { Harness, allCounts, area, boot, rectArea, refusal, rng, start, testHandlers, type WireAnswer } from './test-kit';

const ANSWERS: readonly WireAnswer[] = [
  { ok: true, next: null },
  { ok: true, next: 'p2' },
  refusal('parse_error'),
  refusal('not_found'),
  refusal('rate_limited', 1_000),
];

describe('snapshot', () => {
  it('every number equals a recount of the rows after a random run', async () => {
    const random = rng(7);
    const h = new Harness(testHandlers(), random);
    await boot(h, 0, 3);
    const runId = await start(h, area(['pizza', 'bar']));
    for (let i = 0; i < 400 && h.wire.open.length > 0; i++) {
      const call = h.wire.open[Math.floor(random() * h.wire.open.length)];
      call?.settle(ANSWERS[Math.floor(random() * ANSWERS.length)] ?? { ok: true, next: null });
      await h.settle();
      if (random() < 0.1) {
        h.kill();
        await h.wake();
      }
      await h.time.advance(60_000);
      await h.settle();
    }
    const rows = await h.live().ledger.snapshotRows(1_000);
    // Half the places count as out of radius, to check the totals that follow the export rule.
    const includes = (p: Place): boolean => p.key.endsWith('0') || p.key.endsWith('2') || p.key.endsWith('4');
    const snap = fromRows(rows, { count: (s) => allCounts({ ...s, places: s.places.filter(includes) }) }, { usedBytes: 0, quotaBytes: 0 });
    const view = snap.runs.find((r) => r.run.id === runId);
    if (view === undefined) throw new Error('run not shown');
    const jobs = rows.jobs.filter((j) => j.runId === runId);
    const by = (tag: string) => jobs.filter((j) => j.state.tag === tag).length;

    expect(view.jobs.cell).toEqual({
      pending: by('pending'),
      leased: by('leased'),
      done: by('done'),
      failed: by('failed'),
      retryable: jobs.filter((j) => j.state.tag === 'failed' && j.state.retryable).length,
    });
    expect(view.yielded).toBe(rows.places.length);
    const recountOutcomes = new Map<Outcome, number>();
    for (const j of jobs) {
      const o = j.state.tag === 'done' || j.state.tag === 'failed' ? j.state.outcome : j.lastOutcome;
      if (o !== null) recountOutcomes.set(o, (recountOutcomes.get(o) ?? 0) + 1);
    }
    expect(view.outcomes).toEqual(Object.fromEntries(recountOutcomes));
    expect(view.missingCells.length).toBe(jobs.length - by('done'));
    expect(by('done')).toBeGreaterThan(0);
    expect(by('failed')).toBeGreaterThan(0);
    const included = rows.places.filter(includes).length;
    expect(snap.totals).toMatchObject({
      places: rows.places.length,
      exportablePlaces: included,
      outOfRadius: rows.places.length - included,
      reviews: 0,
    });
    expect(view.coveragePct).not.toBeNull();
    expect(view.coveragePct ?? 101).toBeLessThan(100);
  });

  it('a finished area run covers the whole disc and lists no missing cell', async () => {
    const h = new Harness();
    await boot(h, 0, 2);
    const runId = await start(h);
    while (h.wire.open.length > 0) {
      h.wire.open[0]?.settle({ ok: true, next: null });
      await h.settle();
      await h.time.advance(0);
      await h.settle();
    }
    const snap = await h.live().commands.handle({ type: 'snapshot' });
    if (!snap.ok) throw new Error('snapshot');
    const view = snap.value.runs.find((r) => r.run.id === runId);
    expect(view?.run.status).toBe('done');
    expect(view?.coveragePct).toBe(100);
    expect(view?.missingCells).toEqual([]);
    expect(snap.value.totals.places).toBe(7);
    expect(snap.value.activity.some((a) => a.type === 'run-ended')).toBe(true);
  });

  it('coverage of a rect run goes from 0 to 100 as its cells finish', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h, rectArea());
    const coverage = async (): Promise<number | null> => {
      const snap = await h.live().commands.handle({ type: 'snapshot' });
      if (!snap.ok) throw new Error('snapshot');
      return snap.value.runs.find((r) => r.run.id === runId)?.coveragePct ?? null;
    };
    const seen = [await coverage()];
    while (h.wire.open.length > 0) {
      h.wire.open[0]?.settle({ ok: true, next: null });
      await h.settle();
      await h.time.advance(0);
      await h.settle();
      seen.push(await coverage());
    }
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(100);
    expect(seen.some((c) => c !== null && c > 0 && c < 100)).toBe(true);
    expect(seen).toEqual([...seen].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });

  it('a stopped area run lists every cell not done with its outcome', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    const runId = await start(h);
    h.wire.open[0]?.settle(refusal('parse_error'));
    await h.settle();
    await h.live().commands.handle({ type: 'stop-run', runId });
    const snap = await h.live().commands.handle({ type: 'snapshot' });
    if (!snap.ok) throw new Error('snapshot');
    const view = snap.value.runs.find((r) => r.run.id === runId);
    expect(view?.missingCells.map((m) => m.outcome).sort()).toEqual(['parse_error', ...Array.from({ length: 6 }, () => 'not_visited')].sort());
    expect(view?.coveragePct).toBe(0);
    expect(view?.attention).toEqual(['parse_error']);
  });
});
