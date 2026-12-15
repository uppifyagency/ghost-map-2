import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { expect, it } from 'vitest';
import type { EmailContact, PlacePatch } from '../contract/model';
import { Ledger, mergePlace } from '../core/ledger';
import { backupReader, backupText } from './backup';
import { exporter } from './exporter';
import { keyOf, makePlace, sourceOf, stamp } from './test-support';

const contact: EmailContact = { address: 'info@unit.test', sourceUrl: 'https://unit.test/contact', kind: 'generic' };
const patch: PlacePatch = {
  source: 'maps', key: keyOf(1), emails: [contact.address], emailContacts: [contact], emailStatus: 'found',
};

it('persists contacts through reopening, backup and repeated restore without replacing known sources', async () => {
  const factory = new IDBFactory();
  const ledger = await Ledger.open('contacts', factory, IDBKeyRange);
  await ledger.importPlaces([patch], 10);
  ledger.close();
  const reopened = await Ledger.open('contacts', factory, IDBKeyRange);
  const file = await exporter.run({ format: 'backup-jsonl', source: reopened, now: 20 });
  reopened.close();
  const restored = backupReader.read(file.text).places[0];
  expect(restored?.emailContacts).toEqual([contact]);
  if (!restored) throw new Error('missing place');
  const old = makePlace(1, { emails: [contact.address] });
  const first = mergePlace(old, restored, old.epoch, 30);
  expect(first.newEmails).toBe(0);
  expect(first.place.emailContacts).toEqual([contact]);
  const second = mergePlace(first.place, { ...restored, emailContacts: [{ ...contact, sourceUrl: 'https://unit.test/' }] }, old.epoch, 40);
  expect(second.place.emailContacts).toEqual([contact]);
});

it('limits JSON metadata to selected addresses, gives old rows a null URL and leaves CSV alone', async () => {
  const dropped = { ...contact, address: 'privacy@unit.test', sourceUrl: 'https://unit.test/hidden' };
  const old = makePlace(1, { emails: [contact.address, dropped.address, 'alpha.beta@unit.test'] });
  const current = { ...old, emailContacts: [contact, dropped] };
  const outside = makePlace(2, { stamp: stamp(0, 0, 1), latitude: 10, longitude: 10, emailContacts: [dropped] });
  const file = await exporter.run({ format: 'places-json', source: sourceOf([current, outside]), now: 0 });
  expect(file.text).not.toContain('hidden');
  expect(file.text).not.toContain('privacy@');
  expect(JSON.parse(file.text)).toMatchObject({ count: 1, outOfRadius: 1, places: [{ emailContacts: [
    contact, { address: 'alpha.beta@unit.test', kind: 'likely_personal', sourceUrl: null },
  ] }] });
  const csv = (place: typeof old) => exporter.run({ format: 'places-csv', source: sourceOf([place]), now: 0 });
  expect(await csv(current)).toEqual(await csv(old));
});

it('rejects unsafe URLs and unknown kinds locally, keeping the legacy line', () => {
  const file = backupText([
    makePlace(1, { emailContacts: [{ ...contact, kind: 'uncertain', sourceUrl: 'javascript:alert(1)' }] }),
    makePlace(2, { emailContacts: [contact] }),
    makePlace(3),
    makePlace(4, { emailContacts: [{ ...contact, address: 'invalid' }] }),
  ], [], 0).replace('"kind":"generic"', '"kind":"invalid"');
  expect(backupReader.read(file)).toMatchObject({ rejected: 3, places: [{ key: keyOf(3) }] });
});

it.each<'rate_limited' | 'deadline'>(['rate_limited', 'deadline'])('records terminal %s without a handler patch', async (outcome) => {
  const ledger = await Ledger.open('terminal', new IDBFactory(), IDBKeyRange);
  const { life, epoch } = await ledger.startLife(0);
  const key = keyOf(1);
  await ledger.importPlaces([{ key, source: 'maps', website: 'https://unit.test' }], 1);
  await ledger.createRun({ kind: 'email', scope: 'pending' }, 2, () => [
    { kind: 'site-email', placeKey: key, website: 'https://unit.test' },
  ]);
  const { jobs } = await ledger.lease({ life, now: 3, slots: () => () => true, token: () => 'lease', until: () => 10 });
  const job = jobs[0];
  if (!job) throw new Error('missing job');
  await ledger.commit({
    life, epoch, lease: 'lease', jobId: job.id, now: 4, host: 'unit.test',
    policy: { decide: () => ({ tag: 'fail', attempt: 6, retryable: true }), stalled: () => false },
    step: { places: [], reviews: [], events: [], spawn: [], outcome, next: { tag: 'retry', afterMs: 100 } },
  });
  expect(await ledger.place(key)).toMatchObject({ emailStatus: outcome === 'rate_limited' ? 'blocked' : 'error', emailCheckedAt: 4 });
  ledger.close();
});
