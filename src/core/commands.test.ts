import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parseFeatureId, placeKeyFromCid, reviewId, type PlaceKey, type PlacePatch, type RunConfig } from '../contract';
import { COVERING_SPACING_KM, planGrid, rectGrid } from './geo';
import type { JobRow } from './ledger';
import { Harness, TRIESTE_VIEW, area, boot, rectArea, start } from './test-kit';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

async function seed(h: Harness, places: readonly PlacePatch[]): Promise<void> {
  const runId = await start(h, { kind: 'manual' });
  const e = await h.epoch();
  const r = await h.live().commands.handle({ type: 'sightings', epoch: e, runId, places });
  expect(r).toEqual({ ok: true, value: { accepted: places.length } });
  await h.live().commands.handle({ type: 'stop-run', runId });
}

async function jobsOf(h: Harness, runId: string): Promise<JobRow[]> {
  return (await h.live().ledger.snapshotRows(0)).jobs.filter((j) => j.runId === runId);
}

describe('start-run: an area from a Maps view', () => {
  /** Bounds `dLat` x `dLon` degrees around Trieste. */
  const around = (dLat: number, dLon: number) => ({ south: 45.65 - dLat / 2, west: 13.77 - dLon / 2, north: 45.65 + dLat / 2, east: 13.77 + dLon / 2 });

  async function refusalOf(config: RunConfig): Promise<string> {
    const h = new Harness();
    await boot(h);
    const r = await h.live().commands.handle({ type: 'start-run', config });
    expect((await h.live().ledger.snapshotRows(0)).runs).toEqual([]);
    return r.ok ? '' : r.error.message;
  }

  it('a rect area run queues one cell job per planned cell and keyword', async () => {
    const h = new Harness();
    await boot(h);
    const cells = rectGrid(TRIESTE_VIEW, COVERING_SPACING_KM).length;
    expect(cells).toBeGreaterThan(1);
    const r = await h.live().commands.handle({ type: 'start-run', config: rectArea(['pizza', 'bar']) });
    if (!r.ok) throw new Error(r.error.message);
    const jobs = await jobsOf(h, r.value.runId);
    expect(jobs.length).toBe(cells * 2);
    expect(new Set(jobs.map((j) => (j.input.kind === 'cell' ? `${j.input.cell}|${j.input.keyword}` : ''))).size).toBe(cells * 2);
  });

  it('refuses a view that needs more than 1000 cells, with the count', async () => {
    const bounds = around(1.8, 3.9);
    const cells = rectGrid(bounds, COVERING_SPACING_KM).length;
    expect(cells).toBeGreaterThan(1000);
    expect(await refusalOf(rectArea(['pizza'], bounds))).toContain(`This view needs ${cells} cells (max 1000).`);
  });

  it('refuses a view past 5000 searches', async () => {
    const bounds = around(0.9, 1.95);
    const cells = rectGrid(bounds, COVERING_SPACING_KM).length;
    expect(cells).toBeLessThan(1000);
    const keywords = Array.from({ length: 13 }, (_, i) => `k${i}`);
    expect(cells * 13).toBeGreaterThan(5000);
    const [first = 'k', ...rest] = keywords;
    expect(await refusalOf(rectArea([first, ...rest], bounds))).toContain(`This view needs ${cells * 13} searches (max 5000).`);
  });

  it('refuses a far too large view without planning it', async () => {
    expect(await refusalOf(rectArea(['pizza'], { south: -80, west: -170, north: 80, east: 170 }))).toBe('This view is far too large to search. Zoom in on Google Maps and read the view again.');
  });

  it('refuses bounds with south above north', async () => {
    expect(await refusalOf(rectArea(['pizza'], { ...TRIESTE_VIEW, south: 45.7 }))).toContain('not a valid rectangle');
  });
});

describe('start-run: area limits as in F05', () => {
  const cfg = ({ radiusKm = 5, ...over }: Partial<Omit<Extract<RunConfig, { kind: 'area' }>, 'shape'>> & { readonly radiusKm?: number }): RunConfig => ({
    ...area(['pizza'], radiusKm),
    ...over,
  });

  it('refuses 200 km at 6.9 km with the circle estimate', async () => {
    const h = new Harness();
    await boot(h);
    const r = await h.live().commands.handle({ type: 'start-run', config: cfg({ radiusKm: 200 }) });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('invalid');
      expect(r.error.message).toContain('~2638 grid points (max 1000)');
    }
    expect((await h.live().ledger.snapshotRows(0)).runs).toEqual([]);
  });

  it('plans 823 cells for 100 km at 6.9 km, one job per cell and keyword', async () => {
    const h = new Harness();
    await boot(h);
    expect(planGrid({ lat: 0, lon: 0 }, 100, COVERING_SPACING_KM).length).toBe(823);
    const r = await h.live().commands.handle({ type: 'start-run', config: cfg({ radiusKm: 100, keywords: ['pizza', 'bar'] }) });
    if (!r.ok) throw new Error(r.error.message);
    const jobs = await jobsOf(h, r.value.runId);
    expect(jobs.length).toBe(823 * 2);
    expect(new Set(jobs.map((j) => (j.input.kind === 'cell' ? `${j.input.cell}|${j.input.keyword}` : ''))).size).toBe(823 * 2);
  });

  it.each([
    [{ spacingKm: 4 }, 'Spacing must be at least 5 km'],
    [{ label: '' }, 'Please enter a city'],
    [{ label: 'Trieste<script>' }, 'not allowed'],
    [{ keywords: Array.from({ length: 21 }, (_, i) => `k${i}`) as [string, ...string[]] }, 'Too many keywords'],
    [{ keywords: [' '] as [string] }, 'Please enter keywords'],
    [{ radiusKm: 0 }, 'Radius must be a positive number'],
    [{ radiusKm: 100, keywords: Array.from({ length: 10 }, (_, i) => `k${i}`) as [string, ...string[]] }, 'total searches (max 5000)'],
  ])('refuses %j', async (over, message) => {
    const h = new Harness();
    await boot(h);
    const r = await h.live().commands.handle({ type: 'start-run', config: cfg(over) });
    expect(r.ok ? '' : r.error.message).toContain(message);
  });

  it('accepts accented city names and plans with spacing raised to 6.9 km', async () => {
    const h = new Harness();
    await boot(h);
    const r = await h.live().commands.handle({ type: 'start-run', config: cfg({ label: "Sant'Antonio Abate, Città", spacingKm: 5, radiusKm: 20 }) });
    if (!r.ok) throw new Error(r.error.message);
    expect((await jobsOf(h, r.value.runId)).length).toBe(planGrid(area().kind === 'area' ? { lat: 45.65, lon: 13.77 } : { lat: 0, lon: 0 }, 20, 6.9).length);
  });
});

describe('start-run: one running or paused run per kind', () => {
  it('refuses a second area run until the first is stopped', async () => {
    const h = new Harness();
    await boot(h);
    const first = await start(h);
    expect(await h.live().commands.handle({ type: 'start-run', config: area() })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await h.live().commands.handle({ type: 'pause-run', runId: first });
    expect(await h.live().commands.handle({ type: 'start-run', config: area() })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await h.live().commands.handle({ type: 'start-run', config: { kind: 'manual' } })).toMatchObject({ ok: true });
    await h.live().commands.handle({ type: 'stop-run', runId: first });
    expect(await h.live().commands.handle({ type: 'start-run', config: area() })).toMatchObject({ ok: true });
  });
});

describe('start-run: planners', () => {
  const fid = parseFeatureId('0x0:0x2a');
  const places: PlacePatch[] = [
    { key: key(1), source: 'maps', title: 'web only', website: 'https://uno.it' },
    { key: key(2), source: 'maps', title: 'checked', website: 'https://due.it', phone: '1', emailStatus: 'no_email' },
    { key: key(3), source: 'maps', title: 'no site', phone: '3', featureId: fid ?? null },
    { key: key(4), source: 'maps', title: 'full', website: 'https://quattro.it', phone: '4', featureId: fid ?? null },
  ];

  it('email: one site-email job per place with a website and no finished check', async () => {
    const h = new Harness();
    await boot(h);
    await seed(h, places);
    const runId = await start(h, { kind: 'email', scope: 'pending' });
    const jobs = await jobsOf(h, runId);
    expect(jobs.map((j) => (j.input.kind === 'site-email' ? j.input.placeKey : '')).sort()).toEqual([key(1), key(4)].sort());
  });

  it('email retry-failed: only the retryable failures', async () => {
    const h = new Harness();
    await boot(h, 0, 1);
    await h.live().commands.handle({ type: 'save-settings', settings: { ...DEFAULT_SETTINGS, email: { ...DEFAULT_SETTINGS.email, concurrency: 5, requestsPerMinute: 1e9 } } });
    await seed(h, places);
    const first = await start(h, { kind: 'email', scope: 'pending' });
    // The test handler for site-email fails without retry; a real retryable failure is staged by the wire.
    const jobs = await jobsOf(h, first);
    expect(jobs.every((j) => j.state.tag === 'failed')).toBe(true);
    expect((await h.live().ledger.snapshotRows(0)).runs.find((r) => r.id === first)?.status).toBe('done');
    const retry = await h.live().commands.handle({ type: 'start-run', config: { kind: 'email', scope: 'retry-failed' } });
    if (!retry.ok) throw new Error(retry.error.message);
    expect(await jobsOf(h, retry.value.runId)).toEqual([]);
    const snap = await h.live().commands.handle({ type: 'snapshot' });
    if (!snap.ok) throw new Error('snapshot');
    expect(snap.value.totals.emailFailed).toBe(2);
    expect(snap.value.totals.emailRetryable).toBe(0);
    expect(snap.value.failures.map((f) => f.placeKey).sort()).toEqual([key(1), key(4)].sort());
  });

  it('reviews: one job per place with a featureId; enrich: one per place missing phone or website', async () => {
    const h = new Harness();
    await boot(h);
    await seed(h, places);
    const rev = await start(h, { kind: 'reviews', perPlace: 50, scope: 'all' });
    expect((await jobsOf(h, rev)).map((j) => j.input)).toEqual([
      { kind: 'reviews', placeKey: key(3), limit: 50 },
      { kind: 'reviews', placeKey: key(4), limit: 50 },
    ]);
    const enr = await start(h, { kind: 'enrich', scope: 'missing-phone-or-website' });
    expect((await jobsOf(h, enr)).map((j) => (j.input.kind === 'place' ? j.input.placeKey : '')).sort()).toEqual([key(1), key(3)].sort());
  });
});

describe('sightings', () => {
  it('refuses with conflict outside a running manual run and writes nothing', async () => {
    const h = new Harness();
    await boot(h);
    const manual = await start(h, { kind: 'manual' });
    const areaRun = await start(h);
    const e = await h.epoch();
    const p = [{ key: key(9), source: 'maps' as const }];
    expect(await h.live().commands.handle({ type: 'sightings', epoch: e, runId: areaRun, places: p })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await h.live().commands.handle({ type: 'pause-run', runId: manual });
    expect(await h.live().commands.handle({ type: 'sightings', epoch: e, runId: manual, places: p })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await h.live().ledger.place(key(9))).toBeNull();
  });
});

describe('delete-all and factory-reset', () => {
  it('clear rows, jobs, reviews and activity, raise the epoch, and abort what is in flight', async () => {
    const h = new Harness();
    await boot(h);
    await seed(h, [{ key: key(1), source: 'maps', title: 'a' }]);
    await start(h);
    const inFlight = [...h.wire.open];
    expect(inFlight.length).toBeGreaterThan(0);
    const r = await h.live().commands.handle({ type: 'delete-all' });
    expect(r).toEqual({ ok: true, value: { epoch: 1 } });
    expect(inFlight.every((c) => c.signal.aborted)).toBe(true);
    const rows = await h.live().ledger.snapshotRows(100);
    expect([rows.places.length, rows.jobs.length, rows.runs.length, rows.activity.length, rows.reviewCount]).toEqual([0, 0, 0, 0, 0]);
    expect(rows.settings.maps.minGapMs).toBe(0);
    expect(await h.live().commands.handle({ type: 'factory-reset' })).toEqual({ ok: true, value: { epoch: 2 } });
    expect((await h.live().ledger.settings()).maps).toEqual(DEFAULT_SETTINGS.maps);
  });
});

describe('restore-backup, export, import, cleanup, geocode', () => {
  it('restores places and their reviews through restore-batch jobs, idempotently', async () => {
    const h = new Harness();
    await boot(h);
    const places = Array.from({ length: 1100 }, (_, i): PlacePatch => ({ key: key(i + 1), source: 'maps', title: `p${i}` }));
    const reviews = [{ placeKey: key(7), reviewId: reviewId('r1'), rating: 4, text: 't', language: null, publishedAt: 5, editedAt: null, ownerReply: null, author: null }];
    const text = JSON.stringify({ places, reviews });
    const r = await h.live().commands.handle({ type: 'restore-backup', fileName: 'b.jsonl', text });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.declaredRows).toBe(1100);
    for (let i = 0; i < 8; i++) {
      await h.time.advance(0);
      await h.settle();
    }
    const rows = await h.live().ledger.snapshotRows(0);
    expect(rows.places.length).toBe(1100);
    expect(rows.reviewCount).toBe(1);
    expect((await h.live().ledger.place(key(7)))?.reviewsFetched).toBe(1);
    expect(rows.runs.find((x) => x.id === r.value.runId)?.status).toBe('done');
    expect(rows.jobs.filter((j) => j.runId === r.value.runId).length).toBe(6);

    const again = await h.live().commands.handle({ type: 'restore-backup', fileName: 'b.jsonl', text });
    expect(again.ok).toBe(true);
    for (let i = 0; i < 8; i++) {
      await h.time.advance(0);
      await h.settle();
    }
    expect((await h.live().ledger.snapshotRows(0)).places.length).toBe(1100);
    expect(await h.live().commands.handle({ type: 'export', format: 'places-csv' })).toMatchObject({ ok: true, value: { rows: 1100 } });
    expect(await h.live().commands.handle({ type: 'restore-backup', fileName: 'x', text: '{}' })).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('export hands the exporter every place', async () => {
    const h = new Harness();
    await boot(h);
    await seed(h, [{ key: key(1), source: 'maps' }, { key: key(2), source: 'maps' }]);
    expect(await h.live().commands.handle({ type: 'export', format: 'places-csv' })).toMatchObject({ ok: true, value: { rows: 2 } });
  });

  it('imports websites with duplicates and rejects counted', async () => {
    const h = new Harness();
    await boot(h);
    const r = await h.live().commands.handle({ type: 'import-websites', fileName: 'a.csv', hosts: ['uno.it', 'https://www.uno.it/x', 'not a host', 'due.com'] });
    expect(r).toEqual({ ok: true, value: { added: 2, duplicates: 1, rejected: 1 } });
    const again = await h.live().commands.handle({ type: 'import-websites', fileName: 'a.csv', hosts: ['due.com'] });
    expect(again).toEqual({ ok: true, value: { added: 0, duplicates: 1, rejected: 0 } });
  });

  it('cleanup removes old places only', async () => {
    const h = new Harness();
    await boot(h);
    await seed(h, [{ key: key(1), source: 'maps', emails: ['a@b.it'] }, { key: key(2), source: 'maps' }]);
    await h.time.advance(31 * 86_400_000);
    await seed(h, [{ key: key(3), source: 'maps' }]);
    expect(await h.live().commands.handle({ type: 'cleanup', olderThanDays: 30, onlyWithEmail: true })).toEqual({ ok: true, value: { removed: 1 } });
    expect(await h.live().commands.handle({ type: 'cleanup', olderThanDays: 30, onlyWithEmail: false })).toEqual({ ok: true, value: { removed: 1 } });
    expect((await h.live().ledger.snapshotRows(0)).places.map((p) => p.key)).toEqual([key(3)]);
  });

  it('geocode calls the injected function', async () => {
    const h = new Harness();
    await boot(h);
    expect(await h.live().commands.handle({ type: 'geocode', query: 'Trieste' })).toMatchObject({ ok: true, value: { label: 'Trieste' } });
    expect(await h.live().commands.handle({ type: 'geocode', query: 'Nowhere' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('read-map-view', () => {
  it('read-map-view answers what the Maps runtime reads', async () => {
    const h = new Harness();
    await boot(h);
    expect(await h.live().commands.handle({ type: 'read-map-view' })).toEqual({ ok: true, value: { tag: 'no-maps-tab' } });
    const view = { bounds: TRIESTE_VIEW, center: { lat: 45.65, lon: 13.77 }, zoom: 13, widthPx: 1400, heightPx: 900 };
    h.mapView = { tag: 'view', view };
    expect(await h.live().commands.handle({ type: 'read-map-view' })).toEqual({ ok: true, value: { tag: 'view', view } });
    expect((await h.live().ledger.snapshotRows(0)).runs).toEqual([]);
  });
});
