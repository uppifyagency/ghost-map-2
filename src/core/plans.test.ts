// Saved searches, the queue of area searches, and the columns of the places CSV, through the
// commands a panel sends, on the real ledger (fake-indexeddb) and across worker deaths.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { expect, it } from 'vitest';
import type { CommandResult, QueueOutcome, Run, RunId, SearchPlans, Snapshot } from '../contract';
import { exporter } from '../export/exporter';
import { COLUMNS } from '../export/places-csv';
import { openCore } from './index';
import { FakeTime, Harness, area, boot, jsonBackup, rectArea, refusal, start, testHandlers } from './test-kit';

type Cmd = Parameters<ReturnType<Harness['live']>['commands']['handle']>[0];

async function must<C extends Cmd>(h: Harness, command: C): Promise<CommandResult[C['type']]> {
  const r = await h.live().commands.handle(command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.code} ${r.error.message}`);
  await h.settle();
  return r.value as CommandResult[C['type']];
}

async function snapshot(h: Harness): Promise<Snapshot> {
  return must(h, { type: 'snapshot' });
}

async function plans(h: Harness): Promise<SearchPlans> {
  const p = (await snapshot(h)).plans;
  if (p === undefined) throw new Error('snapshot without plans');
  return p;
}

async function areaRuns(h: Harness): Promise<Run[]> {
  const runs = (await h.live().ledger.snapshotRows(0)).runs.filter((r) => r.config.kind === 'area');
  return runs.sort((a, b) => a.createdAt - b.createdAt);
}

const queue = (h: Harness, config = area(['x'], 3)): Promise<QueueOutcome> => must(h, { type: 'queue-search', config });

async function statusOf(h: Harness, id: RunId): Promise<Run['status']> {
  const run = (await areaRuns(h)).find((r) => r.id === id);
  if (run === undefined) throw new Error(`no run ${id}`);
  return run.status;
}

/** Answers every Maps request with an empty last page until `id` is no longer running. */
async function finish(h: Harness, id: RunId): Promise<void> {
  for (let i = 0; i < 400 && (await statusOf(h, id)) === 'running'; i++) {
    for (const c of [...h.wire.open]) c.settle({ ok: true, next: null });
    await h.settle();
    await h.time.advance(1_000);
    await h.settle();
  }
}

const startedId = (o: QueueOutcome): RunId => {
  if (o.tag !== 'started') throw new Error(`expected started, got ${JSON.stringify(o)}`);
  return o.runId;
};

it('today a second area search is refused; queued, it waits in a visible list', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const first = await start(h, area(['x'], 3));
  const direct = await h.live().commands.handle({ type: 'start-run', config: area(['y'], 3) });
  expect(direct.ok).toBe(false);
  if (!direct.ok) expect(direct.error.code).toBe('conflict');

  const second = await queue(h, area(['y'], 3));
  expect(second).toMatchObject({ tag: 'queued', position: 1 });
  const third = await queue(h, rectArea(['z']));
  expect(third).toMatchObject({ tag: 'queued', position: 2 });
  const p = await plans(h);
  expect(p.queue.map((q) => q.config.keywords[0])).toEqual(['y', 'z']);
  expect((await areaRuns(h)).map((r) => r.id)).toEqual([first]);
});

it('with nothing running, a queued start runs at once and passes the same checks as start-run', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const bad = await h.live().commands.handle({ type: 'queue-search', config: { ...area(['x'], 3), shape: { kind: 'circle', center: { lat: 45.65, lon: 13.77 }, radiusKm: 0 } } });
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.message).toBe('Radius must be a positive number');
  const notArea = await h.live().commands.handle({ type: 'queue-search', config: { kind: 'email', scope: 'pending' } });
  expect(notArea.ok).toBe(false);
  const id = startedId(await queue(h));
  expect(await statusOf(h, id)).toBe('running');
  expect((await plans(h)).queue).toEqual([]);
});

it('the next search starts by itself when the current one finishes, once, and the queue empties', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const first = startedId(await queue(h, area(['x'], 3)));
  await queue(h, area(['y'], 3));
  await finish(h, first);
  expect(await statusOf(h, first)).toBe('done');
  const runs = await areaRuns(h);
  expect(runs.map((r) => r.config.kind === 'area' && r.config.keywords[0])).toEqual(['x', 'y']);
  expect(runs[1]?.status).toBe('running');
  expect((await plans(h)).queue).toEqual([]);
  expect(h.wire.open.some((c) => c.subject.startsWith('y|'))).toBe(true);
});

it('Stop starts the next one; Pause does not, and a search held by Google does not either', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const first = startedId(await queue(h, area(['x'], 3)));
  await queue(h, area(['y'], 3));
  await must(h, { type: 'pause-run', runId: first });
  await h.time.advance(60_000);
  await h.settle();
  expect((await areaRuns(h)).length).toBe(1);
  await must(h, { type: 'resume-run', runId: first });
  for (const c of [...h.wire.open]) c.settle(refusal('rate_limited', 30_000));
  await h.settle();
  expect(await statusOf(h, first)).toBe('running');
  expect((await areaRuns(h)).length).toBe(1);
  await must(h, { type: 'stop-run', runId: first });
  const runs = await areaRuns(h);
  expect(runs.map((r) => r.status)).toEqual(['stopped', 'running']);
  await h.time.advance(1_000);
  await h.settle();
  expect(h.wire.open.some((c) => c.subject.startsWith('y|'))).toBe(true);
});

it('a run that ends with failed cells still hands over to the next', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const first = startedId(await queue(h, area(['x'], 3)));
  await queue(h, area(['y'], 3));
  for (let i = 0; i < 400 && (await statusOf(h, first)) === 'running'; i++) {
    for (const c of [...h.wire.open]) c.settle(refusal('parse_error'));
    await h.settle();
    await h.time.advance(1_000);
    await h.settle();
  }
  expect(await statusOf(h, first)).toBe('done');
  expect((await areaRuns(h)).map((r) => r.status)).toEqual(['done', 'running']);
});

it('a worker killed mid-run: the next life finishes the run and starts the queued one exactly once', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const first = startedId(await queue(h, area(['x'], 3)));
  await queue(h, area(['y'], 3));
  await queue(h, area(['z'], 3));
  h.kill();
  await h.wake();
  await h.settle();
  await finish(h, first);
  h.kill();
  await h.wake();
  await h.settle();
  const runs = await areaRuns(h);
  expect(runs.map((r) => r.config.kind === 'area' && r.config.keywords[0])).toEqual(['x', 'y']);
  expect(runs.map((r) => r.status)).toEqual(['done', 'running']);
  expect((await plans(h)).queue.map((q) => q.config.keywords[0])).toEqual(['z']);
});

it('removing a queued search keeps the others; Delete everything empties the queue and keeps saved searches', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const first = startedId(await queue(h, area(['x'], 3)));
  const y = await queue(h, area(['y'], 3));
  await queue(h, area(['z'], 3));
  if (y.tag !== 'queued') throw new Error('y not queued');
  expect(await must(h, { type: 'unqueue-search', id: y.id })).toEqual({ removed: true });
  expect(await must(h, { type: 'unqueue-search', id: y.id })).toEqual({ removed: false });
  expect((await plans(h)).queue.map((q) => q.config.keywords[0])).toEqual(['z']);
  await must(h, { type: 'save-search', name: 'Trieste x', config: area(['x'], 3), replace: false });
  await must(h, { type: 'delete-all' });
  const p = await plans(h);
  expect(p.queue).toEqual([]);
  expect(p.saved.map((s) => s.name)).toEqual(['Trieste x']);
  expect((await areaRuns(h)).length).toBe(0);
  expect(first).toBeTruthy();
});

it('saved searches: a second save under the same name is refused unless it replaces; rename and delete', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const a = await must(h, { type: 'save-search', name: '  Trieste pizza ', config: area(['pizza'], 3), replace: false });
  expect(a.search.name).toBe('Trieste pizza');
  const twin = await h.live().commands.handle({ type: 'save-search', name: 'trieste PIZZA', config: area(['bar'], 3), replace: false });
  expect(twin.ok).toBe(false);
  if (!twin.ok) expect(twin.error.code).toBe('conflict');
  expect((await plans(h)).saved.map((s) => s.config.keywords[0])).toEqual(['pizza']);
  const replaced = await must(h, { type: 'save-search', name: 'Trieste pizza', config: area(['bar'], 3), replace: true });
  expect(replaced.search.id).toBe(a.search.id);
  const view = await must(h, { type: 'save-search', name: 'Centre view', config: rectArea(['bar']), replace: false });
  expect((await plans(h)).saved.map((s) => [s.name, s.config.keywords[0], s.config.shape.kind])).toEqual([
    ['Centre view', 'bar', 'rect'],
    ['Trieste pizza', 'bar', 'circle'],
  ]);
  const clash = await h.live().commands.handle({ type: 'rename-search', id: view.search.id, name: 'TRIESTE pizza' });
  expect(clash.ok).toBe(false);
  if (!clash.ok) expect(clash.error.code).toBe('conflict');
  await must(h, { type: 'rename-search', id: view.search.id, name: 'Old town' });
  const empty = await h.live().commands.handle({ type: 'rename-search', id: view.search.id, name: '   ' });
  expect(empty.ok).toBe(false);
  expect(await must(h, { type: 'delete-search', id: a.search.id })).toEqual({ removed: true });
  expect((await plans(h)).saved.map((s) => s.name)).toEqual(['Old town']);
  const invalid = await h.live().commands.handle({ type: 'save-search', name: 'Bad', config: { ...area(['x'], 3), spacingKm: 1 }, replace: false });
  expect(invalid.ok).toBe(false);
});

it('launching a saved search queues the same config a typed search would', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const saved = await must(h, { type: 'save-search', name: 'View', config: rectArea(['bar']), replace: false });
  const id = startedId(await queue(h, saved.search.config));
  const run = (await areaRuns(h)).find((r) => r.id === id);
  expect(run?.config).toEqual(rectArea(['bar']));
});

it('CSV columns: no choice by default, an empty or unknown choice is refused, a new column is offered, not added', async () => {
  const h = new Harness();
  await boot(h, 0, 1);
  const before = await plans(h);
  expect(before.choice).toBeNull();
  expect(before.columns).toEqual(COLUMNS.map((c) => c.header));
  for (const chosen of [[], ['Nope'], ['Title', 'Title']]) {
    const r = await h.live().commands.handle({ type: 'save-csv-columns', chosen });
    expect(r.ok, JSON.stringify(chosen)).toBe(false);
  }
  const saved = await must(h, { type: 'save-csv-columns', chosen: ['Phone', 'Title'] });
  expect(saved.choice).toEqual({ chosen: ['Phone', 'Title'], seen: COLUMNS.map((c) => c.header) });
  expect((await plans(h)).choice?.chosen).toEqual(['Phone', 'Title']);
  await must(h, { type: 'save-csv-columns', chosen: null });
  expect((await plans(h)).choice).toBeNull();
  await must(h, { type: 'factory-reset' });
  expect((await plans(h)).saved).toEqual([]);
});

it('the export of the places CSV, filtered or not, follows the chosen columns, and goes back with reset', async () => {
  const time = new FakeTime();
  const core = await openCore({
    indexedDB: new IDBFactory(), keyRange: IDBKeyRange, dbName: 'plans-export', handlers: testHandlers(),
    maps: new Harness().wire.maps, site: new Harness().wire.site, clock: time, scheduler: time.scope(),
    exporter, backup: jsonBackup, geocode: async () => null, openMapsTab: async () => true, readMapView: async () => ({ tag: 'no-maps-tab' }),
  });
  const ask = async <C extends Cmd>(c: C): Promise<CommandResult[C['type']]> => {
    const r = await core.commands.handle(c);
    if (!r.ok) throw new Error(r.error.message);
    return r.value as CommandResult[C['type']];
  };
  await ask({ type: 'import-websites', fileName: 'x.txt', hosts: ['a.example.com', 'shop.example.com'] });
  const plain = await ask({ type: 'export', format: 'places-csv' });
  await ask({ type: 'save-csv-columns', chosen: ['Website', 'Title'] });
  const chosen = await ask({ type: 'export', format: 'places-csv' });
  expect(chosen.text).toMatch(/^\ufeffWebsite,Title\n/);
  expect(chosen.rows).toBe(plain.rows);
  const filter = { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false } as const;
  const filtered = await ask({ type: 'export', format: 'places-csv', filter });
  expect(filtered.text).toBe(chosen.text);
  const json = await ask({ type: 'export', format: 'places-json' });
  expect(json.text).toContain('"title"');
  await ask({ type: 'save-csv-columns', chosen: null });
  const back = await ask({ type: 'export', format: 'places-csv' });
  expect(back.text).toBe(plain.text);
  core.ledger.close();
});
