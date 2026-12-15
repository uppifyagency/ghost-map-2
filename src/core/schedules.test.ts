// Seeded random schedules of user actions, network answers, kills and wakes, with
// the model's rules checked after every operation. A failure prints its seed:
// rerun one with SEED=<n> npx vitest run src/core/schedules.test.ts
import { describe, expect, it } from 'vitest';
import { epoch as toEpoch, type Epoch, type RunId } from '../contract';
import type { JobRow, SnapshotRows } from './ledger';
import { fromRows } from './snapshot';
import { Harness, area, nullExporter, boot, finalKey, pageKey, refusal, rng, testHandlers, type WireAnswer } from './test-kit';

type Op =
  | 'tick'
  | 'deliver'
  | 'advance'
  | 'kill'
  | 'wake'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'delete-all'
  | 'sightings'
  | 'start';

const WEIGHTS: readonly [Op, number][] = [
  ['tick', 14],
  ['deliver', 26],
  ['advance', 12],
  ['kill', 5],
  ['wake', 12],
  ['pause', 6],
  ['resume', 6],
  ['stop', 3],
  ['delete-all', 2],
  ['sightings', 5],
  ['start', 9],
];

const ANSWERS: readonly [WireAnswer, number][] = [
  [{ ok: true, next: null }, 40],
  [{ ok: true, next: 'p2' }, 20],
  [refusal('rate_limited', 5_000), 6],
  [refusal('network'), 6],
  [refusal('deadline'), 3],
  [refusal('captcha'), 2],
  [refusal('consent'), 2],
  [refusal('parse_error'), 2],
  [refusal('not_found'), 2],
];

function pick<T>(random: () => number, table: readonly (readonly [T, number])[]): T {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let r = random() * total;
  for (const [v, w] of table) {
    r -= w;
    if (r < 0) return v;
  }
  const last = table[table.length - 1];
  if (last === undefined) throw new Error('empty table');
  return last[0];
}

const OPEN: ReadonlySet<string> = new Set(['pending', 'leased']);

/** The rows a run has written, ignoring the leased/pending flips that a wake does. */
function fingerprint(rows: SnapshotRows, runId: RunId): string {
  const jobs = rows.jobs.filter((j) => j.runId === runId);
  const ids = new Set<string>(jobs.map((j) => j.id));
  const jobPart = jobs.map((j) => [j.id, OPEN.has(j.state.tag) ? 'open' : j.state, j.cursor, j.yielded, j.attempt]);
  const placePart = rows.places.filter((p) => p.title !== null && ids.has(p.title));
  return JSON.stringify([jobPart, placePart]);
}

type World = {
  readonly h: Harness;
  readonly random: () => number;
  /** keyword -> run, so a request on the wire can be traced to its run. */
  readonly runOfKeyword: Map<string, RunId>;
  /** Runs whose Pause or Stop has been confirmed and not resumed since, with what they had written. */
  readonly quiet: Map<RunId, { epoch: Epoch; print: string }>;
  /** Runs that may not start a request: Pause or Stop confirmed and not resumed, or deleted. */
  readonly silenced: Set<RunId>;
  readonly violations: string[];
  readonly deleted: Set<RunId>;
  readonly runs: RunId[];
  starts: number;
  /** Life (number of wakes) in which each request started. */
  readonly startedIn: Map<number, number>;
  readonly seen: Coverage;
};

async function rowsOf(w: World): Promise<SnapshotRows> {
  const ledger = w.h.core?.ledger ?? w.h.lives[w.h.lives.length - 1]?.ledger;
  if (ledger === undefined) throw new Error('no ledger');
  return ledger.snapshotRows(1_000_000);
}

async function check(w: World, label: string): Promise<void> {
  const rows = await rowsOf(w);
  const e = rows.meta.epoch;
  const fail = (rule: string, detail: string): void => {
    w.violations.push(`${rule} after ${label}: ${detail}`);
  };
  // NoComeback
  for (const p of rows.places) if (p.epoch !== e) fail('NoComeback', `place ${p.key} epoch ${p.epoch} != ${e}`);
  for (const j of rows.jobs) if (j.epoch !== e) fail('NoComeback', `job ${j.id} epoch ${j.epoch}`);
  for (const r of rows.runs) if (r.epoch !== e) fail('NoComeback', `run ${r.id} epoch ${r.epoch}`);
  for (const a of rows.activity) if (a.epoch !== e) fail('NoComeback', `activity epoch ${a.epoch}`);
  // SavedIsDone and DoneIsSaved
  const jobsById = new Map<string, JobRow>(rows.jobs.map((j) => [j.id, j]));
  const keys = new Set<string>(rows.places.map((p) => p.key));
  for (const p of rows.places) {
    if (p.title === null || p.title.startsWith('sight')) continue;
    const job = jobsById.get(p.title);
    if (job === undefined) fail('SavedIsDone', `place ${p.key} of missing job ${p.title}`);
    else if (p.key === finalKey(job.id) && job.state.tag !== 'done') fail('SavedIsDone', `job ${job.id} saved but ${job.state.tag}`);
    else if (p.key === pageKey(job.id) && job.cursor === null) fail('SavedIsDone', `job ${job.id} page saved but no cursor`);
  }
  for (const j of rows.jobs) {
    if (j.state.tag === 'done' && !keys.has(finalKey(j.id))) fail('DoneIsSaved', `job ${j.id} done without its row`);
  }
  // Leases of dead lives are reclaimed on wake.
  for (const j of rows.jobs) {
    if (j.state.tag !== 'leased') continue;
    if (j.state.life > rows.meta.life) fail('Lease', `job ${j.id} leased by future life`);
    if (w.h.core !== null && j.state.life !== rows.meta.life) fail('NoOrphanLease', `job ${j.id} leased by dead life ${j.state.life}`);
  }
  // Honest counts: what a run says it saved is what is there.
  for (const run of rows.runs) {
    const jobs = rows.jobs.filter((j) => j.runId === run.id);
    const ids = new Set<string>(jobs.map((j) => j.id));
    const saved = rows.places.filter((p) => p.title !== null && ids.has(p.title)).length;
    const claimed = jobs.reduce((s, j) => s + j.yielded, 0);
    if (saved !== claimed) fail('HonestCount', `run ${run.id} claims ${claimed}, has ${saved}`);
    const open = jobs.filter((j) => OPEN.has(j.state.tag)).length;
    if (run.status === 'done' && open > 0) fail('HonestExit', `run ${run.id} done with ${open} open jobs`);
    if (run.status === 'running' && jobs.length > 0 && open === 0) fail('HonestExit', `run ${run.id} running with no open job`);
  }
  // QuietAfterStop
  for (const [runId, q] of w.quiet) {
    if (q.epoch !== e) continue;
    if (fingerprint(rows, runId) !== q.print) fail('QuietAfterStop', `run ${runId} changed after its stop was confirmed`);
  }
  // Snapshot numbers equal a recount.
  const snap = fromRows(rows, nullExporter, { usedBytes: 0, quotaBytes: 0 });
  if (snap.totals.places !== rows.places.length) fail('Snapshot', 'places');
  for (const view of snap.runs) {
    const jobs = rows.jobs.filter((j) => j.runId === view.run.id);
    const tally = view.jobs.cell;
    const count = (tag: string): number => jobs.filter((j) => j.state.tag === tag).length;
    if (jobs.length > 0 && (tally?.pending !== count('pending') || tally.leased !== count('leased') || tally.done !== count('done') || tally.failed !== count('failed'))) {
      fail('Snapshot', `tally of ${view.run.id}`);
    }
    if (view.missingCells.length !== jobs.length - count('done')) fail('Snapshot', `missing cells of ${view.run.id}`);
  }
}

async function step(w: World, op: Op): Promise<string> {
  const { h, random } = w;
  const core = h.core;
  const someRun = (): RunId | undefined => w.runs[Math.floor(random() * w.runs.length)];
  switch (op) {
    case 'tick':
      if (core !== null) await core.engine.tick();
      return op;
    case 'deliver': {
      const call = h.wire.open[Math.floor(random() * h.wire.open.length)];
      if (call === undefined) return 'deliver(none)';
      const answer = pick(random, ANSWERS);
      if (h.core === null || (w.startedIn.get(call.id) ?? 0) < h.lives.length) w.seen.lateAnswers++;
      call.settle(answer);
      return `deliver(${call.id},${answer.ok ? `ok:${answer.next}` : answer.outcome})`;
    }
    case 'advance': {
      const ms = Math.floor(random() * 120_000);
      await h.time.advance(ms);
      return `advance(${ms})`;
    }
    case 'kill':
      if (core !== null) h.kill();
      return op;
    case 'wake':
      if (core === null) await h.wake();
      return op;
    case 'pause':
    case 'stop': {
      const runId = someRun();
      if (core === null || runId === undefined) return `${op}(none)`;
      // Nothing moves between commands (answers wait on the wire, timers wait for time), so the
      // rows before the command are the rows at its confirmation: Pause and Stop write no job row.
      const rows = await core.ledger.snapshotRows(0);
      const r = await core.commands.handle({ type: op === 'pause' ? 'pause-run' : 'stop-run', runId });
      if (r.ok && (r.value.status === 'paused' || r.value.status === 'stopped')) {
        w.seen.confirmedStops++;
        if (!w.quiet.has(runId)) w.quiet.set(runId, { epoch: rows.meta.epoch, print: fingerprint(rows, runId) });
        w.silenced.add(runId);
      }
      return `${op}(${runId})`;
    }
    case 'resume': {
      const runId = someRun();
      if (core === null || runId === undefined) return 'resume(none)';
      const q = w.quiet.get(runId);
      const silenced = w.silenced.has(runId);
      w.quiet.delete(runId);
      if (!w.deleted.has(runId)) w.silenced.delete(runId);
      const r = await core.commands.handle({ type: 'resume-run', runId });
      if (!r.ok && q !== undefined) w.quiet.set(runId, q);
      if (!r.ok && silenced) w.silenced.add(runId);
      return `resume(${runId})`;
    }
    case 'delete-all': {
      if (core === null) return 'delete-all(dead)';
      const r = await core.commands.handle({ type: 'delete-all' });
      if (!r.ok) w.violations.push(`delete-all refused: ${r.error.message}`);
      w.seen.deletes++;
      for (const runId of w.runs) {
        w.silenced.add(runId);
        w.deleted.add(runId);
      }
      return op;
    }
    case 'sightings': {
      if (core === null) return 'sightings(dead)';
      const rows = await core.ledger.snapshotRows(0);
      const runId = someRun();
      if (runId === undefined) return 'sightings(none)';
      const stale = random() < 0.3 && rows.meta.epoch > 0;
      const e = stale ? toEpoch(rows.meta.epoch - 1) : rows.meta.epoch;
      const run = rows.runs.find((r) => r.id === runId);
      const key = finalKey(`sight-${Math.floor(random() * 1e9)}`);
      const r = await core.commands.handle({ type: 'sightings', epoch: e, runId, places: [{ key, source: 'maps', title: `sight ${key}` }] });
      const shouldAccept = !stale && run !== undefined && run.config.kind === 'manual' && run.status === 'running';
      if (r.ok) w.seen.sightingsAccepted++;
      else w.seen.sightingsRefused++;
      if (r.ok !== shouldAccept) w.violations.push(`sightings for ${runId} (stale ${stale}) answered ${JSON.stringify(r)}`);
      const after = await core.ledger.snapshotRows(0);
      if (!r.ok && after.places.length !== rows.places.length) w.violations.push('refused sightings wrote rows');
      return `sightings(${runId},${stale})`;
    }
    case 'start': {
      if (core === null) return 'start(dead)';
      const manual = random() < 0.25;
      const keyword = `k${++w.starts}`;
      const r = await core.commands.handle({ type: 'start-run', config: manual ? { kind: 'manual' } : area([keyword], random() < 0.5 ? 1 : 5) });
      if (r.ok) {
        w.runs.push(r.value.runId);
        if (!manual) w.runOfKeyword.set(keyword, r.value.runId);
      }
      return `start(${manual ? 'manual' : keyword})=${r.ok ? r.value.runId : r.error.code}`;
    }
  }
}

type Coverage = { lateAnswers: number; confirmedStops: number; deletes: number; sightingsAccepted: number; sightingsRefused: number; doneJobs: number };

export const newCoverage = (): Coverage => ({ lateAnswers: 0, confirmedStops: 0, deletes: 0, sightingsAccepted: 0, sightingsRefused: 0, doneJobs: 0 });

export async function runSchedule(seed: number, length: number, coverage: Coverage = newCoverage()): Promise<{ violations: string[]; trace: string[] }> {
  const random = rng(seed);
  const h = new Harness(testHandlers(), rng(seed ^ 0x9e3779b9));
  const w: World = {
    h,
    random,
    runOfKeyword: new Map(),
    quiet: new Map(),
    silenced: new Set(),
    deleted: new Set(),
    violations: [],
    runs: [],
    starts: 0,
    startedIn: new Map(),
    seen: coverage,
  };
  h.wire.ignoresAbort = (call) => call.id % 2 === 0;
  h.wire.onStart = (call) => {
    w.startedIn.set(call.id, h.lives.length);
    const keyword = call.subject.split('|')[0] ?? '';
    const runId = w.runOfKeyword.get(keyword);
    if (runId !== undefined && w.silenced.has(runId)) w.violations.push(`NoStartAfterStop: request ${call.id} of ${runId} started after its stop was confirmed`);
  };
  await boot(h, 0, 2);
  const trace: string[] = [];
  for (let i = 0; i < length && w.violations.length === 0; i++) {
    const op = pick(random, WEIGHTS);
    trace.push(await step(w, op));
    await h.settle();
    await check(w, `${i}:${trace[trace.length - 1] ?? op}`);
  }
  coverage.doneJobs += (await rowsOf(w)).jobs.filter((j) => j.state.tag === 'done').length;
  return { violations: w.violations, trace };
}

function envVar(name: string): string | undefined {
  const proc: unknown = Reflect.get(globalThis, 'process');
  if (typeof proc !== 'object' || proc === null) return undefined;
  const env: unknown = Reflect.get(proc, 'env');
  if (typeof env !== 'object' || env === null) return undefined;
  const v: unknown = Reflect.get(env, name);
  return typeof v === 'string' ? v : undefined;
}

const SCHEDULES = Number(envVar('SCHEDULES') ?? 2000);
const ONE_SEED = envVar('SEED');
const LENGTH = 30;

describe('random schedules', () => {
  it(`keeps every rule over ${ONE_SEED === undefined ? SCHEDULES : 1} seeded schedules`, async () => {
    const seeds = ONE_SEED === undefined ? Array.from({ length: SCHEDULES }, (_, i) => i + 1) : [Number(ONE_SEED)];
    let ops = 0;
    const seen = newCoverage();
    for (const seed of seeds) {
      const { violations, trace } = await runSchedule(seed, LENGTH, seen);
      ops += trace.length;
      if (violations.length > 0) {
        expect.fail(`seed ${seed} broke a rule.\n${violations.join('\n')}\ntrace: ${trace.join(' ')}`);
      }
    }
    expect(ops).toBe(seeds.length * LENGTH);
    // The schedules are not vacuous: each hazard happened.
    if (ONE_SEED === undefined) {
      for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(seeds.length / 20);
    }
    console.info(`schedules=${seeds.length} ops=${ops} ${JSON.stringify(seen)}`);
  }, 600_000);
});
