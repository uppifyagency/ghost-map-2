// A restore never loses or rolls back data silently: entry 3 of the 0.3 roadmap.
// The real core, email handler, exporter and backup reader; only the network and the clock are fake.
import { expect, it } from 'vitest';
import { Archive, page, refused } from './archive-kit';

it('an older backup restored over newer email results leaves them as they are', async () => {
  const a = await new Archive().open();
  await a.import(['bakery.test']);
  const older = await a.backup();
  await a.findEmails(60_000);
  const before = await a.emailColumns();
  expect(before['bakery.test']).toMatchObject({ emails: ['info@bakery.test'], status: 'found' });

  await a.time.advance(3_600_000);
  await a.restore(older);

  expect(await a.emailColumns()).toEqual(before);
  expect(await a.totals()).toMatchObject({ emailPending: 0, withEmail: 1 });
});

it('a restore keeps the newer of two email results, and an equal time keeps what is there', async () => {
  const a = await new Archive((u) => page(u, '<p>nothing here</p>')).open();
  await a.import(['quiet.test']);
  await a.findEmails(60_000);
  const checked = await a.backup();
  const time = (await a.emailColumns())['quiet.test']?.checkedAt ?? 0;
  const found = checked.replace('"emails":null', '"emails":["info@quiet.test"]').replace('"emailStatus":"no_email"', '"emailStatus":"found"');
  const later = found.replace(`"emailCheckedAt":${time}`, `"emailCheckedAt":${time + 1000}`);

  const b = await new Archive().open();
  await b.restore(later);
  expect((await b.emailColumns())['quiet.test']).toMatchObject({ status: 'found', checkedAt: time + 1000 });
  await b.restore(checked);
  expect((await b.emailColumns())['quiet.test']).toMatchObject({ status: 'found', checkedAt: time + 1000 });

  const c = await new Archive().open();
  await c.restore(found);
  await c.restore(checked);
  expect((await c.emailColumns())['quiet.test']).toMatchObject({ status: 'found', checkedAt: time });
});

it('a round trip into an empty archive invents no check date for sites never checked', async () => {
  const a = await new Archive().open();
  await a.import(['checked.test']);
  await a.findEmails(60_000);
  await a.import(['never.test']);
  const before = await a.emailColumns();
  expect(before['never.test']).toMatchObject({ status: 'none', checkedAt: null });
  const file = await a.backup();

  const b = await new Archive().open();
  await b.time.advance(86_400_000);
  await b.restore(file);

  expect(await b.emailColumns()).toEqual(before);
  expect(await b.totals()).toMatchObject({ emailPending: 1, withEmail: 1 });
});

it('sites that failed stay retryable after a restore on another computer', async () => {
  const a = await new Archive((u) => (u.hostname === 'empty.test' ? page(u, '<p>no address</p>') : u.pathname === '/robots.txt' ? refused('not_found') : page(u, 'unavailable', 503))).open();
  await a.import(['down.test', 'empty.test']);
  await a.findEmails();
  const original = await a.totals();
  expect(original).toMatchObject({ emailFailed: 1, emailRetryable: 1 });

  const b = await new Archive().open();
  await b.restore(await a.backup());
  expect(await b.totals()).toMatchObject({ places: 2, emailFailed: 1, emailRetryable: 1, emailPending: 0 });

  await b.cmd({ type: 'start-run', config: { kind: 'email', scope: 'retry-failed' } });
  await b.go(60_000);
  expect((await b.emailColumns())['down.test']).toMatchObject({ emails: ['info@down.test'], status: 'found' });
});

const HEADER = (places: number) => `{"format":"ghost-map-2-backup","formatVersion":1,"createdAt":"2026-01-01T00:00:00.000Z","places":${places},"reviews":0}`;
const placeLine = (i: number) => JSON.stringify({ type: 'place', place: { key: `cid:${i + 1}`, source: 'maps', title: `Shop ${i}` } });

it('a truncated backup says how many rows are missing against its header', async () => {
  const a = await new Archive().open();
  const text = [HEADER(10), ...Array.from({ length: 4 }, (_, i) => placeLine(i)), '{"type":"place","place":{"key":"cid:99","sour'].join('\n');
  const reply = await a.restore(text, 'cut.jsonl');
  expect(reply).toMatchObject({ declaredRows: 10, missingRows: 6 });
  const run = (await a.cmd({ type: 'snapshot' })).runs.find((r) => r.run.id === reply.runId);
  expect(run?.run.status).toBe('done');
  expect(run?.run.config).toMatchObject({ kind: 'restore', declaredRows: 10, missingRows: 6 });
  expect((await a.totals()).places).toBe(4);
});

it('a whole backup reports no missing rows', async () => {
  const a = await new Archive().open();
  const reply = await a.restore([HEADER(3), ...Array.from({ length: 3 }, (_, i) => placeLine(i))].join('\n'));
  expect(reply).toMatchObject({ declaredRows: 3, missingRows: 0 });
});

it('Clean up also removes the rows kept inside finished restore jobs', async () => {
  const a = await new Archive().open();
  const lines = Array.from({ length: 3 }, (_, i) =>
    JSON.stringify({ type: 'place', place: { key: `cid:${i + 1}`, source: 'maps', title: `Studio ${i}`, emails: [`owner${i}@studio.test`], emailStatus: 'found', firstSeenAt: 1 } }));
  await a.restore([HEADER(3), ...lines].join('\n'));
  await a.time.advance(1000);

  expect(await a.cmd({ type: 'cleanup', olderThanDays: 0, onlyWithEmail: false })).toEqual({ removed: 3 });

  const rows = await a.core.ledger.snapshotRows(5);
  expect(rows.places).toHaveLength(0);
  expect(JSON.stringify(rows.jobs)).not.toContain('studio.test');
  const run = (await a.cmd({ type: 'snapshot' })).runs.find((r) => r.run.config.kind === 'restore');
  expect(run?.jobs['restore-batch']).toMatchObject({ done: 1 });
});
