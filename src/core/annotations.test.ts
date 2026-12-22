// What the user writes by hand about a business: entry 8 of the 0.3 roadmap.
// The real core, exporter and backup reader on fake-indexeddb; only the network and the clock are fake.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { placeKeyFromCid, type Annotation, type LibraryFilter, type PlaceKey } from '../contract';
import { parseEnvelope } from '../shell/envelope';
import { Archive } from './archive-kit';
import { Ledger } from './ledger';

const ALL: LibraryFilter = { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false };
const DAY = 86_400_000;

async function keys(a: Archive): Promise<Record<string, PlaceKey>> {
  const page = await a.cmd({ type: 'library', filter: ALL, page: 0 });
  return Object.fromEntries(page.rows.map((r) => [r.place.websiteDomain ?? '', r.place.key]));
}

function need(k: Record<string, PlaceKey>, host: string): PlaceKey {
  const key = k[host];
  if (key === undefined) throw new Error(`no place for ${host}`);
  return key;
}

async function notes(a: Archive, ...placeKeys: PlaceKey[]): Promise<Record<string, Omit<Annotation, 'placeKey'>>> {
  const { annotations } = await a.cmd({ type: 'annotations', placeKeys });
  return Object.fromEntries(annotations.map(({ placeKey, ...rest }) => [placeKey, rest]));
}

async function archiveWith(hosts: string[]): Promise<{ a: Archive; k: Record<string, PlaceKey> }> {
  const a = await new Archive().open();
  await a.import(hosts);
  return { a, k: await keys(a) };
}

describe('hand-written data', () => {
  it('is written for one or many places, read back, and shown on the library row', async () => {
    const { a, k } = await archiveWith(['uno.test', 'due.test', 'tre.test']);
    const [uno, due, tre] = [need(k, 'uno.test'), need(k, 'due.test'), need(k, 'tre.test')];
    expect(await a.cmd({ type: 'annotate', placeKeys: [uno, due], edit: { status: 'contacted', addTags: ['Pizza', ' forno  a legna '] } })).toEqual({ updated: 2 });
    await a.time.advance(1000);
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { note: '  Call back on Monday ', addTags: ['pizza', 'Vip'], removeTags: ['FORNO A LEGNA'] } });

    const t = a.time.now();
    expect(await notes(a, uno, due, tre)).toEqual({
      [uno]: { status: 'contacted', note: 'Call back on Monday', tags: ['Pizza', 'Vip'], editedAt: t },
      [due]: { status: 'contacted', note: '', tags: ['Pizza', 'forno a legna'], editedAt: t - 1000 },
    });
    const rows = (await a.cmd({ type: 'library', filter: ALL, page: 0 })).rows;
    expect(Object.fromEntries(rows.map((r) => [r.place.websiteDomain, r.annotation?.status ?? null]))).toEqual({ 'uno.test': 'contacted', 'due.test': 'contacted', 'tre.test': null });
    expect((await a.totals()).annotated).toBe(2);
  });

  it('refuses unknown places and bad values, and then writes nothing', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    const uno = need(k, 'uno.test');
    const missing = placeKeyFromCid('42');
    if (missing === null) throw new Error('key');
    const r = await a.core.commands.handle({ type: 'annotate', placeKeys: [uno, missing], edit: { status: 'customer' } });
    expect(r).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await notes(a, uno)).toEqual({});

    const parse = (command: Record<string, unknown>) => parseEnvelope({ gm2: 1, command: { type: 'annotate', placeKeys: [uno], ...command } });
    expect(parse({ edit: { status: 'customer' } }).ok).toBe(true);
    expect(parse({ edit: { status: null, note: '', tags: [] } }).ok).toBe(true);
    for (const edit of [{ status: 'friend' }, { note: 'x'.repeat(5001) }, { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { tags: ['y'.repeat(41)] }, { note: 3 }, {}]) {
      expect(parse({ edit }).ok, JSON.stringify(edit).slice(0, 40)).toBe(false);
    }
    expect(parseEnvelope({ gm2: 1, command: { type: 'annotate', placeKeys: ['not a key'], edit: { status: 'customer' } } }).ok).toBe(false);
    expect(parseEnvelope({ gm2: 1, command: { type: 'annotate', placeKeys: [], edit: { status: 'customer' } } }).ok).toBe(false);
  });

  it('clearing keeps a dated empty row, so the place has no status and an older backup cannot bring it back', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    const uno = need(k, 'uno.test');
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { status: 'replied', note: 'Interested', tags: ['hot'] } });
    const older = await a.backup();
    await a.time.advance(60_000);
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { status: null, note: '', tags: [] } });
    const cleared = { status: null, note: '', tags: [], editedAt: a.time.now() };
    expect(await notes(a, uno)).toEqual({ [uno]: cleared });
    expect((await a.totals()).annotated).toBe(0);
    expect((await a.cmd({ type: 'library', filter: ALL, page: 0 })).rows[0]?.annotation).toBeUndefined();

    await a.restore(older);
    expect(await notes(a, uno)).toEqual({ [uno]: cleared });
  });

  it('Maps and email data merged into a place leave its hand-written data alone', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    const uno = need(k, 'uno.test');
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { status: 'to-contact', note: 'n' } });
    const before = await notes(a, uno);
    await a.findEmails(60_000);
    expect((await a.emailColumns())['uno.test']?.emails).toEqual(['info@uno.test']);
    expect(await notes(a, uno)).toEqual(before);
  });
});

describe('backup and restore', () => {
  it('carry hand-written data and the reviews gap; the later edit of each row wins', async () => {
    const { a, k } = await archiveWith(['uno.test', 'due.test']);
    const [uno, due] = [need(k, 'uno.test'), need(k, 'due.test')];
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { status: 'customer', note: 'Pays on time', tags: ['b2b'] } });
    await a.time.advance(1000);
    await a.cmd({ type: 'annotate', placeKeys: [due], edit: { status: 'not-interested' } });
    const withGap = (await a.backup()).replace(/("key":"import:uno\.test[^"]*")/, '$1,"reviewsGap":true');
    const original = await notes(a, uno, due);

    const b = await new Archive().open();
    const reply = await b.restore(withGap);
    expect(reply).toMatchObject({ declaredRows: 4, missingRows: 0, skipped: { rows: 0, kinds: [], fields: [] } });
    expect(await notes(b, uno, due)).toEqual(original);
    expect((await b.core.ledger.place(uno))?.reviewsGap).toBe(true);
    expect((await b.core.ledger.place(due))?.reviewsGap).toBeUndefined();
    expect((await b.backup()).includes('"reviewsGap":true')).toBe(true);

    // B edits one row later; restoring A's older copy keeps B's edit and takes A's other row as it is.
    await b.time.advance(5000);
    await b.cmd({ type: 'annotate', placeKeys: [uno], edit: { note: 'Pays late now' } });
    const newer = await notes(b, uno);
    await b.restore(withGap);
    expect(await notes(b, uno, due)).toEqual({ ...newer, [due]: original[due] });

    // A cleared row in a newer backup clears an older row elsewhere.
    await a.time.advance(10_000);
    await a.cmd({ type: 'annotate', placeKeys: [due], edit: { status: null } });
    const clearing = await a.backup();
    await b.restore(clearing);
    expect((await notes(b, due))[due]).toMatchObject({ status: null, note: '', tags: [] });
    expect((await b.totals()).annotated).toBe(1);
  });

  it('a backup without hand-written rows still reads and leaves the rows that are there', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    const uno = need(k, 'uno.test');
    const plain = await a.backup();
    expect(JSON.parse(plain.split('\n')[0] ?? '')).toMatchObject({ formatVersion: 1, places: 1, reviews: 0, annotations: 0 });
    const old = plain.replace(',"annotations":0', '');
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { tags: ['kept'] } });
    expect(await a.restore(old)).toMatchObject({ declaredRows: 1, missingRows: 0 });
    expect((await notes(a, uno))[uno]?.tags).toEqual(['kept']);
  });

  it('the header keeps counting places and reviews alone, so an older reader sees nothing missing', async () => {
    const { a, k } = await archiveWith(['uno.test', 'due.test']);
    await a.cmd({ type: 'annotate', placeKeys: [need(k, 'uno.test')], edit: { status: 'contacted' } });
    const lines = (await a.backup()).trim().split('\n').map((l) => JSON.parse(l));
    const [header, ...rows] = lines;
    const count = (type: string) => rows.filter((r) => r.type === type).length;
    expect(header).toMatchObject({ places: 2, reviews: 0, annotations: 1 });
    expect(count('place')).toBe(header.places);
    expect(count('annotation')).toBe(header.annotations);
    expect((await a.cmd({ type: 'snapshot' })).totals.exportRows?.['backup-jsonl']).toBe(3);
  });

  it('counts and names the rows and fields of a newer version instead of dropping them in silence', async () => {
    const { a } = await archiveWith(['uno.test']);
    const text = (await a.backup())
      .replace('"annotations":0', '"annotations":0,"history":1')
      .replace('"source":"import"', '"source":"import","mood":"sunny"')
      .concat('{"type":"history","history":{"placeKey":"cid:1","field":"title"}}\n');
    const b = await new Archive().open();
    const reply = await b.restore(text);
    expect(reply).toMatchObject({ declaredRows: 1, missingRows: 0, skipped: { rows: 1, kinds: ['history'], fields: ['header.history', 'place.mood'] } });
    expect((await b.totals()).places).toBe(1);
  });
});

describe('clean up and delete everything', () => {
  it('cleanup keeps places with hand-written data unless asked, and says how many before it runs', async () => {
    const { a, k } = await archiveWith(['uno.test', 'due.test', 'tre.test']);
    const [uno, due] = [need(k, 'uno.test'), need(k, 'due.test')];
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { note: 'Owner is Ada' } });
    await a.cmd({ type: 'annotate', placeKeys: [due], edit: { status: 'contacted' } });
    await a.cmd({ type: 'annotate', placeKeys: [due], edit: { status: null } });
    await a.time.advance(40 * DAY);

    expect(await a.cmd({ type: 'cleanup-preview', olderThanDays: 30, onlyWithEmail: false })).toEqual({ places: 2, annotated: 1 });
    expect(await a.cmd({ type: 'cleanup', olderThanDays: 30, onlyWithEmail: false })).toEqual({ removed: 2, kept: 1 });
    expect(Object.keys(await keys(a))).toEqual(['uno.test']);
    expect(await notes(a, due)).toEqual({});

    expect(await a.cmd({ type: 'cleanup-preview', olderThanDays: 30, onlyWithEmail: false })).toEqual({ places: 0, annotated: 1 });
    expect(await a.cmd({ type: 'cleanup', olderThanDays: 30, onlyWithEmail: false, keepAnnotated: false })).toEqual({ removed: 1 });
    expect(await notes(a, uno)).toEqual({});
    expect((await a.totals()).places).toBe(0);
  });

  it('a finished restore keeps no copy of hand-written rows after cleanup', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    await a.cmd({ type: 'annotate', placeKeys: [need(k, 'uno.test')], edit: { note: 'secret' } });
    const file = await a.backup();
    const b = await new Archive().open();
    await b.restore(file);
    await b.cmd({ type: 'cleanup', olderThanDays: 0, onlyWithEmail: false, keepAnnotated: false });
    const rows = await b.core.ledger.snapshotRows(0);
    expect(JSON.stringify(rows.jobs)).not.toContain('secret');
  });

  it('delete everything deletes hand-written data too', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    const uno = need(k, 'uno.test');
    await a.cmd({ type: 'annotate', placeKeys: [uno], edit: { note: 'gone' } });
    await a.cmd({ type: 'delete-all' });
    await a.import(['uno.test']);
    expect(await notes(a, uno)).toEqual({});
  });
});

describe('automatic backup', () => {
  it('is off at first, due once, claimed by one panel only, and counts only a save that worked', async () => {
    const { a, k } = await archiveWith(['uno.test']);
    expect((await a.cmd({ type: 'snapshot' })).autoBackup).toEqual({ every: 'off', lastAt: null, failedAt: null });
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });

    expect(await a.cmd({ type: 'auto-backup', every: 'daily' })).toEqual({ every: 'daily', lastAt: null, failedAt: null });
    const first = (await a.cmd({ type: 'auto-backup-claim' })).token;
    expect(first).not.toBeNull();
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });
    const failed = a.time.now();
    expect(await a.cmd({ type: 'auto-backup-done', token: first ?? '', saved: false })).toEqual({ every: 'daily', lastAt: null, failedAt: failed });

    await a.time.advance(1000);
    const second = (await a.cmd({ type: 'auto-backup-claim' })).token ?? '';
    expect(second).not.toBe('');
    const savedAt = a.time.now();
    expect(await a.cmd({ type: 'auto-backup-done', token: second, saved: true })).toEqual({ every: 'daily', lastAt: savedAt, failedAt: null });
    expect((await a.cmd({ type: 'snapshot' })).autoBackup).toEqual({ every: 'daily', lastAt: savedAt, failedAt: null });

    await a.time.advance(DAY + 1);
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });
    await a.cmd({ type: 'annotate', placeKeys: [need(k, 'uno.test')], edit: { status: 'customer' } });
    expect((await a.cmd({ type: 'auto-backup-claim' })).token).not.toBeNull();
  });

  it('a claim that is never reported expires, and a weekly backup waits a week', async () => {
    const { a } = await archiveWith(['uno.test']);
    await a.cmd({ type: 'auto-backup', every: 'weekly' });
    const lost = (await a.cmd({ type: 'auto-backup-claim' })).token;
    expect(lost).not.toBeNull();
    await a.time.advance(10 * 60_000);
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });
    await a.time.advance(6 * 60_000);
    const token = (await a.cmd({ type: 'auto-backup-claim' })).token ?? '';
    await a.cmd({ type: 'auto-backup-done', token, saved: true });
    expect(await a.core.commands.handle({ type: 'auto-backup-done', token: lost ?? '', saved: true })).toMatchObject({ ok: false, error: { code: 'conflict' } });

    await a.import(['due.test']);
    await a.time.advance(6 * DAY);
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });
    await a.time.advance(DAY);
    expect((await a.cmd({ type: 'auto-backup-claim' })).token).not.toBeNull();
    await a.cmd({ type: 'auto-backup', every: 'off' });
    await a.time.advance(20 * 60_000);
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });
  });

  it('deleting the data keeps the choice, going back to the default settings turns it off', async () => {
    const { a } = await archiveWith(['uno.test']);
    await a.cmd({ type: 'auto-backup', every: 'daily' });
    await a.cmd({ type: 'delete-all' });
    expect((await a.cmd({ type: 'snapshot' })).autoBackup?.every).toBe('daily');
    await a.cmd({ type: 'factory-reset' });
    expect((await a.cmd({ type: 'snapshot' })).autoBackup).toEqual({ every: 'off', lastAt: null, failedAt: null });
  });

  it('an empty archive is never backed up automatically', async () => {
    const a = await new Archive().open();
    await a.cmd({ type: 'auto-backup', every: 'daily' });
    expect(await a.cmd({ type: 'auto-backup-claim' })).toEqual({ token: null });
  });
});

// ---- version 3 to 4 --------------------------------------------------------------

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** A database exactly as version 3 created it, with one row in every store. */
async function version3(factory: IDBFactory, name: string): Promise<void> {
  const open = factory.open(name, 3);
  open.onupgradeneeded = () => {
    const db = open.result;
    db.createObjectStore('meta', { keyPath: 'k' });
    db.createObjectStore('runs', { keyPath: 'id' }).createIndex('status', 'status');
    const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
    jobs.createIndex('byRun', 'runId');
    jobs.createIndex('byTag', 'state.tag');
    jobs.createIndex('byRunTag', ['runId', 'state.tag']);
    db.createObjectStore('places', { keyPath: 'key' });
    db.createObjectStore('reviews', { keyPath: ['placeKey', 'reviewId'] }).createIndex('byPlace', 'placeKey');
    db.createObjectStore('activity', { autoIncrement: true });
    db.createObjectStore('settings', { keyPath: 'k' });
    const obs = db.createObjectStore('observations', { keyPath: ['runId', 'placeKey'] });
    obs.createIndex('byRun', 'runId');
    obs.createIndex('byPlace', 'placeKey');
    const tx = open.transaction;
    if (tx === null) throw new Error('no upgrade transaction');
    tx.objectStore('meta').put({ k: 'meta', epoch: 2, life: 7, seq: 99 });
    tx.objectStore('runs').put({ id: 'r1', epoch: 2, config: { kind: 'reviews', perPlace: 5, scope: 'all' }, status: 'done', createdAt: 1, endedAt: 2 });
    tx.objectStore('jobs').put({ id: 'r1.0', runId: 'r1', epoch: 2, input: { kind: 'reviews', placeKey: 'cid:7', limit: 5 }, cursor: null, attempt: 0, yielded: 1, state: { tag: 'done', outcome: 'ok' }, updatedAt: 2, lease: null, lastOutcome: 'ok', carried: 1 });
    tx.objectStore('places').put({ key: 'cid:7', epoch: 2, source: 'maps', title: 'Bar', firstSeenAt: 1, updatedAt: 2, stamp: null, emailStatus: 'none', emailCheckedAt: null, reviewsFetched: 1, newestReviewId: 'rv1', reviewsGap: true });
    tx.objectStore('reviews').put({ placeKey: 'cid:7', reviewId: 'rv1', epoch: 2, rating: 4, text: 'ok', language: 'it', publishedAt: 1, editedAt: null, ownerReply: null, author: null, fetchedAt: 2 });
    tx.objectStore('activity').put({ type: 'run-ended', runKind: 'reviews', status: 'done', seq: 99, epoch: 2, at: 2 });
    tx.objectStore('settings').put({ k: 'settings', value: { email: { requestsPerMinute: 9, concurrency: 1, timeoutMs: 5000 }, maps: { minGapMs: 1, concurrency: 1 }, reviews: { perPlace: 5, collectAuthorName: false } } });
    tx.objectStore('observations').put({ runId: 'r0', placeKey: 'cid:7', observedAt: 1 });
  };
  (await request(open)).close();
}

const STORES_V3 = ['meta', 'runs', 'jobs', 'places', 'reviews', 'activity', 'settings', 'observations'] as const;

async function dump(factory: IDBFactory, name: string): Promise<{ version: number; stores: string[]; rows: Record<string, unknown[]>; keyPaths: Record<string, unknown> }> {
  const db = await request(factory.open(name));
  const stores = [...db.objectStoreNames].sort();
  const tx = db.transaction(stores, 'readonly');
  const rows: Record<string, unknown[]> = {};
  const keyPaths: Record<string, unknown> = {};
  for (const s of stores) {
    rows[s] = await request(tx.objectStore(s).getAll());
    keyPaths[s] = tx.objectStore(s).keyPath;
  }
  db.close();
  return { version: db.version, stores, rows, keyPaths };
}

describe('database version 4', () => {
  it('an upgrade from version 3 keeps every row and adds the two new stores, empty', async () => {
    const factory = new IDBFactory();
    await version3(factory, 'v3');
    const before = await dump(factory, 'v3');
    expect(before.version).toBe(3);

    const ledger = await Ledger.open('v3', factory, IDBKeyRange);
    ledger.close();
    const after = await dump(factory, 'v3');

    expect(after.version).toBe(4);
    expect(after.stores).toEqual([...STORES_V3, 'annotations', 'changes'].sort());
    for (const s of STORES_V3) expect(after.rows[s], s).toEqual(before.rows[s]);
    expect(after.rows['annotations']).toEqual([]);
    expect(after.rows['changes']).toEqual([]);
    expect(after.keyPaths['annotations']).toBe('placeKey');
    expect(after.keyPaths['changes']).toEqual(['placeKey', 'at', 'field']);
  });
});
