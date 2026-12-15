import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, epoch, placeKeyFromImport, runId, type MapView, type RunView, type Snapshot } from '../contract';
import { parseEnvelope } from '../shell/envelope';
import { activeLabel, age, bytes, duration, eta, placesFoundLine } from './format';
import { rectGrid, COVERING_SPACING_KM } from '../core/geo';
import { validateConfig } from '../core/plan';
import { boundsOf } from '../maps/view';
import { DEFAULT_DRAFT, checkArea, checkReviews, checkSettings, checkView, parseKeywords, parseWebsites, viewLabel } from './forms';
import { exportResultText } from './sheets';
import { edgeAt, lensField } from './lens';
import { isNewer, noticeIsNews } from './store';
import { announcements, displayedCoverage, nextActions, primaryFor, runTruth, saturatedLeaves } from './truth';

const NOW = Date.parse('2026-12-14T16:20:00Z');

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  epoch: epoch(1),
  seq: 10,
  totals: {
    places: 10, withPhone: 0, withWebsite: 0, withEmail: 0, emailPending: 0, emailFailed: 0, emailRetryable: 0,
    reviews: 0, placesWithReviews: 0, exportablePlaces: 10, exportableEmails: 0, outOfRadius: 0,
  },
  runs: [],
  activity: [],
  settings: DEFAULT_SETTINGS,
  storage: { usedBytes: 0, quotaBytes: 1 },
  failures: [],
  ...over,
});

const run = (over: Partial<RunView> & { status?: RunView['run']['status'] } = {}): RunView => ({
  run: { id: runId('r1'), epoch: epoch(1), config: { kind: 'email', scope: 'pending' }, status: over.status ?? 'running', createdAt: NOW - 60_000, endedAt: over.status === 'done' ? NOW - 60_000 : null },
  jobs: { 'site-email': { pending: 5, leased: 1, done: 3, failed: 1, retryable: 1 } },
  yielded: 2,
  outcomes: {},
  active: [],
  coveragePct: null,
  missingCells: [],
  cells: [],
  etaMs: null,
  attention: [],
  ...over,
});

describe('format', () => {
  it('names a job in flight from its detail, and never shows a place key', () => {
    const key = placeKeyFromImport('bellentani.example', 'x');
    expect(activeLabel({ kind: 'cell', subject: 'idraulico @ cell 4.2', detail: { kind: 'cell', keyword: 'idraulico', cell: '4.2' } })).toBe('Cell 4.2 · idraulico');
    expect(activeLabel({ kind: 'reviews', subject: key, detail: { kind: 'reviews', placeKey: key, title: 'Pasticceria Bellentani' } })).toBe('Pasticceria Bellentani');
    expect(activeLabel({ kind: 'site-email', subject: 'ottica.example', detail: { kind: 'site-email', placeKey: key, host: 'ottica.example', title: 'Ottica Sereni' } })).toBe('ottica.example');
    expect(activeLabel({ kind: 'reviews', subject: 'cid:12345678901234567890', detail: { kind: 'reviews', placeKey: key, title: null } })).toBe('A business not named yet');
    expect(activeLabel({ kind: 'reviews', subject: 'cid:12345678901234567890' })).toBe('A business not named yet');
    expect(activeLabel({ kind: 'cell', subject: 'idraulico @ cell 4.2' })).toBe('idraulico @ cell 4.2');
    expect(activeLabel({ kind: 'restore-batch', subject: 'x', detail: { kind: 'restore-batch', places: 8, reviews: 1 } })).toBe('8 places, 1 review');
  });

  it('says how many places a page saved before naming one of them', () => {
    expect(placesFoundLine('Cm Service Di Celeste Michele', 20)).toBe('20 places saved, including Cm Service Di Celeste Michele');
    expect(placesFoundLine('Cetia Srl', 1)).toBe('Cetia Srl: saved');
  });

  it('says durations the way people do', () => {
    expect(duration(20_000)).toBe('less than a minute');
    expect(duration(38 * 60_000)).toBe('38 min');
    expect(duration(70 * 60_000)).toBe('1 h 10 min');
    expect(duration(120 * 60_000)).toBe('2 h');
  });
  it('labels every ETA as an estimate, and has none without a pace', () => {
    expect(eta(38 * 60_000)).toBe('about 38 min left (estimate)');
    expect(eta(null)).toBeNull();
  });
  it('gives short ages and readable sizes', () => {
    expect(age(NOW - 10_000, NOW)).toBe('now');
    expect(age(NOW - 4 * 60_000, NOW)).toBe('4 min');
    expect(age(NOW - 3 * 3_600_000, NOW)).toBe('3 h');
    expect(bytes(41_900_000)).toBe('41.9 MB');
    expect(bytes(2_147_483_648)).toBe('2.1 GB');
  });
});

describe('the seq rule', () => {
  const shown = snap({ seq: 10 });
  it('ignores a snapshot older than the one on screen', () => {
    expect(isNewer(shown, snap({ seq: 9 }))).toBe(false);
    expect(isNewer(shown, snap({ seq: 10 }))).toBe(false);
    expect(isNewer(shown, snap({ seq: 11 }))).toBe(true);
  });
  it('takes any snapshot of a newer archive generation, and none of an older one', () => {
    expect(isNewer(shown, snap({ epoch: epoch(2), seq: 1 }))).toBe(true);
    expect(isNewer(snap({ epoch: epoch(2), seq: 1 }), snap({ epoch: epoch(1), seq: 99 }))).toBe(false);
  });
  it('takes the first snapshot', () => {
    expect(isNewer(null, snap())).toBe(true);
  });
  it('asks for a snapshot only when a notice has news', () => {
    expect(noticeIsNews(shown, { type: 'changed', seq: 10, epoch: epoch(1) })).toBe(false);
    expect(noticeIsNews(shown, { type: 'changed', seq: 11, epoch: epoch(1) })).toBe(true);
    expect(noticeIsNews(shown, { type: 'changed', seq: 2, epoch: epoch(2) })).toBe(true);
  });
});

describe('Maps view form', () => {
  const at = (zoom: number, lat = 44.647, lon = 10.925): MapView => {
    const bounds = boundsOf({ lat, lon }, zoom, 1400, 900);
    if (bounds === null) throw new Error('no bounds');
    return { bounds, center: { lat, lon }, zoom, widthPx: 1400, heightPx: 900 };
  };

  it('a view with two keywords plans cells x 2 searches and builds a rect config', () => {
    const view = at(12);
    const c = checkView(view, 'idraulico\nelettricista');
    const cells = rectGrid(view.bounds, COVERING_SPACING_KM).length;
    expect(c.errors).toEqual([]);
    expect(c.plan).toEqual({ cells, keywords: 2, searches: cells * 2 });
    expect(c.config).toEqual({ kind: 'area', label: 'Map view 44.647, 10.925', shape: { kind: 'rect', bounds: view.bounds }, spacingKm: COVERING_SPACING_KM, keywords: ['idraulico', 'elettricista'] });
    expect(c.sizeKm.widthKm).toBeGreaterThan(c.sizeKm.heightKm);
  });

  it('a view with no keyword has no plan and no config', () => {
    const c = checkView(at(13), '  \n ');
    expect(c.plan).toBeNull();
    expect(c.config).toBeNull();
    expect(c.refusal).toEqual([]);
    expect(c.errors).toEqual(['Please enter keywords']);
  });

  it('a view too large reports the worker\'s reason', () => {
    const view = at(9);
    const c = checkView(view, 'idraulico');
    const cells = rectGrid(view.bounds, COVERING_SPACING_KM).length;
    expect(c.refusal).toEqual([`This view needs ${cells} cells (max 1000). Zoom in on Google Maps and read the view again.`]);
    expect(c.plan).toBeNull();
    expect(c.config).toBeNull();
    expect(checkView(view, '').refusal).toEqual(c.refusal);
    expect(checkView(at(5), 'idraulico').refusal).toEqual(['This view is far too large to search. Zoom in on Google Maps and read the view again.']);
  });

  it('the label of a view passes the worker\'s validation', () => {
    for (const view of [at(13), at(13, -33.8688, 151.2093), at(13, 40.4168, -3.7038)]) {
      const c = checkView(view, 'bar');
      expect(viewLabel(view)).toMatch(/^Map view -?\d+\.\d{3}, -?\d+\.\d{3}$/);
      expect(c.config).not.toBeNull();
      if (c.config !== null) expect(validateConfig(c.config)).toEqual([]);
    }
  });

  it('exportResultText says "left out by the area filter"', () => {
    expect(exportResultText({ fileName: 'a.csv', rows: 3, outOfRadius: 2 })).toBe('Saved a.csv, 3 rows. 2 left out by the area filter.');
    expect(exportResultText({ fileName: 'a.csv', rows: 1, outOfRadius: 0 })).toBe('Saved a.csv, 1 row.');
  });
});

describe('area form', () => {
  it('estimates cells and searches with the real planner', () => {
    const c = checkArea({ where: 'Modena', radiusKm: '15', keywords: 'idraulico\nelettricista, panificio\nidraulico' });
    expect(c.errors).toEqual([]);
    expect(c.plan).toEqual({ cells: 31, keywords: 3, searches: 93 });
    expect(c.build).not.toBeNull();
  });
  it('reports what the worker would refuse, and builds nothing', () => {
    const c = checkArea({ where: '', radiusKm: '250', keywords: ' ' });
    expect(c.errors).toEqual(expect.arrayContaining(['Please enter a city', 'Please enter keywords', 'Radius exceeds maximum (200 km)']));
    expect(c.build).toBeNull();
    expect(c.plan).toBeNull();
  });
  it('keeps keywords once each', () => {
    expect(parseKeywords('Bar\nbar, pizzeria\n\n')).toEqual(['Bar', 'pizzeria']);
  });
});

describe('settings draft', () => {
  it('turns the default draft back into the default settings', () => {
    expect(checkSettings(DEFAULT_DRAFT)).toEqual({ ok: true, settings: DEFAULT_SETTINGS });
  });
  it('names each field out of range or off step', () => {
    const c = checkSettings({ ...DEFAULT_DRAFT, rpm: '90', gapS: '1.25', sites: '' });
    expect(c).toEqual({ ok: false, errors: { rpm: 'Use 2 to 60.', gapS: 'Use steps of 0.5.', sites: 'Enter a number.' } });
  });
  it('validates the reviews limit', () => {
    expect(checkReviews({ perPlace: '0', scope: 'all' }).config).toBeNull();
    expect(checkReviews({ perPlace: '20', scope: 'all' }).config).toEqual({ kind: 'reviews', perPlace: 20, scope: 'all' });
  });
});

describe('website import', () => {
  it('reads URLs, Markdown links and bare domains, once each', () => {
    const p = parseWebsites('name,website\nA,https://www.a.example/contact\nB,b.example\n[C](https://c.example)\nA again,http://a.example\nnone,\nmail,info@d.example\n');
    expect(p.hosts).toEqual(['a.example', 'b.example', 'c.example']);
    expect(p.repeated).toBe(1);
    expect(p.skippedLines).toBe(3);
  });
  it('does not take file names for websites', () => {
    expect(parseWebsites('see notes.txt and data.csv').hosts).toEqual([]);
  });
});

describe('what the panel says', () => {
  it('tells a person pause from a block, using the most frequent reason', () => {
    expect(runTruth(run({ status: 'paused', attention: ['captcha', 'network'] }))).toEqual({ tag: 'needs-you', cause: 'captcha' });
    expect(runTruth(run({ status: 'paused', attention: ['network'] }))).toEqual({ tag: 'no-network' });
    expect(runTruth(run({ status: 'paused', attention: ['deadline'] }))).toEqual({ tag: 'paused' });
    expect(runTruth(run({ status: 'running' }))).toEqual({ tag: 'working' });
  });
  it('offers Pause untinted while working and the Maps tab when Google asks for a check', () => {
    expect(primaryFor(snap({ runs: [run()] }), NOW)).toMatchObject({ label: 'Pause', tint: false });
    expect(primaryFor(snap({ runs: [run({ status: 'paused', attention: ['consent'] })] }), NOW)).toMatchObject({
      label: 'Open the Maps tab',
      action: { kind: 'command', command: { type: 'open-maps-tab' } },
    });
  });
  it('keeps partial coverage below 100 and only warns about unsplit saturated searches per keyword', () => {
    const center = { lat: 0, lon: 0 };
    const parent: RunView['cells'][number] = { cell: '0', keyword: 'x', center, state: 'done', outcome: 'saturated', yielded: 1 };
    const rv = run({
      coveragePct: 100,
      missingCells: [{ cell: '0.1', keyword: 'x', center, outcome: 'not_visited' }],
      cells: [parent, { ...parent, keyword: 'y' }, { ...parent, cell: '0.1', state: 'waiting', outcome: null }],
    });
    expect(displayedCoverage(rv)).toBe(99.9);
    expect(displayedCoverage(run({ coveragePct: 99.8 }))).toBe(99.8);
    expect(displayedCoverage(run({ coveragePct: 100 }))).toBe(100);
    expect(saturatedLeaves(rv)).toBe(1);
  });

  it('offers an explicit retry after Stop only while no other area is live', () => {
    const center = { lat: 0, lon: 0 };
    const stopped = run({
      run: { id: runId('a'), epoch: epoch(1), config: { kind: 'area', label: 'X', shape: { kind: 'circle', center, radiusKm: 5 }, spacingKm: 6.9, keywords: ['k'] }, status: 'stopped', createdAt: NOW - 120_000, endedAt: NOW - 60_000 },
      missingCells: [{ cell: '1', keyword: 'k', center, outcome: 'not_visited' }],
    });
    const live = run({ run: { ...stopped.run, id: runId('b'), status: 'running', endedAt: null } });
    expect(nextActions(snap({ runs: [stopped] }), NOW)).toContainEqual(expect.objectContaining({
      action: { kind: 'command', command: { type: 'retry-missing-cells', runId: stopped.run.id } },
    }));
    expect(nextActions(snap({ runs: [live, stopped] }), NOW).map(a => a.id)).not.toContain('retry-a');
  });

  it('does not offer to retry pages that changed shape', () => {
    const center = { lat: 0, lon: 0 };
    const area = run({
      status: 'done',
      run: { id: runId('a'), epoch: epoch(1), config: { kind: 'area', label: 'X', shape: { kind: 'circle', center, radiusKm: 5 }, spacingKm: 6.9, keywords: ['k'] }, status: 'done', createdAt: NOW - 120_000, endedAt: NOW - 60_000 },
      missingCells: [{ cell: '1', keyword: 'k', center, outcome: 'parse_error' }],
    });
    expect(runTruth(area)).toEqual({ tag: 'incomplete', missing: 1, retryable: 0 });
    expect(primaryFor(snap({ runs: [area] }), NOW).label).toBe('Export');
  });
  it('announces a run that changes state, not one that stays the same', () => {
    const before = snap({ runs: [run()] });
    expect(announcements(before, snap({ seq: 11, runs: [run()] }))).toEqual([]);
    expect(announcements(before, snap({ seq: 11, runs: [run({ status: 'paused', attention: ['captcha'] })] }))).toEqual([
      'Email search: needs you. Google is asking for a CAPTCHA.',
    ]);
  });
  it('does not repeat a retry the run card already offers', () => {
    const s = snap({ totals: { ...snap().totals, emailRetryable: 1 }, runs: [run({ status: 'done' })] });
    expect(nextActions(s, NOW).map((a) => a.id)).not.toContain('email-retry');
    expect(nextActions(s, NOW + 3_600_000).map((a) => a.id)).toContain('email-retry');
  });
});

describe('lens', () => {
  const shape = { width: 200, height: 52, radius: 26 };
  const at = (f: Uint8ClampedArray, x: number, y: number) => {
    const k = (y * shape.width + x) * 4;
    return { r: f[k] ?? 0, g: f[k + 1] ?? 0, rim: f[k + 2] ?? 0 };
  };
  it('leaves the middle of the glass alone and bends only the rim, toward the middle', () => {
    const f = lensField(shape);
    expect(at(f, 100, 26)).toEqual({ r: 128, g: 128, rim: 0 });
    const top = at(f, 100, 0);
    expect(top.rim).toBeGreaterThan(200);
    expect(top.g).toBeGreaterThan(180);
    expect(Math.abs(top.r - 128)).toBeLessThanOrEqual(1);
    const left = at(f, 0, 26);
    expect(left.r).toBeGreaterThan(180);
    const right = at(f, 199, 26);
    expect(right.r).toBeLessThan(76);
  });
  it('follows the rounded corner instead of the bounding box', () => {
    expect(edgeAt(shape, 26, 26).d).toBeCloseTo(26, 5);
    const corner = edgeAt(shape, 8, 8);
    expect(corner.d).toBeLessThan(2);
    expect(corner.nx).toBeLessThan(0);
    expect(corner.ny).toBeLessThan(0);
  });
});

it('sends explicit history and refresh scopes through the command boundary', () => {
  const history = checkReviews({ perPlace: '80', scope: 'history' }).config;
  expect(history).toEqual({ kind: 'reviews', perPlace: 80, scope: 'history' });
  for (const config of [history, { kind: 'enrich', scope: 'refresh' }]) {
    const envelope = { gm2: 1, command: { type: 'start-run', config } };
    expect(parseEnvelope(envelope)).toEqual({ ok: true, envelope });
  }
  expect(parseEnvelope({ gm2: 1, command: { type: 'start-run', config: { kind: 'enrich', scope: 'history' } } }).ok).toBe(false);
});
