import { expect, it } from 'vitest';
import { epoch, placeKeyFromCid, type PlacePatch } from '../contract';
import { backupReader, exporter } from '../export';
import { placeHandler } from '../maps/handlers';
import { mergePlace } from './ledger';
import { Harness, boot, start, testHandlers } from './test-kit';

const key = placeKeyFromCid('42')!;
const base: PlacePatch = { key, source: 'maps' };
const old: PlacePatch = {
  ...base, website: 'https://old.example', websiteDomain: 'old.example',
  emails: ['info@old.example'], pec: ['pec@old.example'], partitaIva: '123', codiceFiscale: '456',
  social: { facebook: 'old', instagram: null, twitter: null, linkedin: null },
  emailContacts: [{ address: 'info@old.example', kind: 'generic', sourceUrl: 'https://old.example/info' }],
  emailStatus: 'found', emailCheckedAt: 12,
};

it('restores a pre-refresh backup without repopulating the new site or cancelling pending email work', async () => {
  const h = new Harness(testHandlers({ place: placeHandler }));
  await boot(h);
  const { ledger, commands } = h.live();
  await ledger.importPlaces([old], 20);
  const file = await exporter.run({ format: 'backup-jsonl', source: ledger, now: 30 });
  const backup = backupReader.read(file.text);
  expect(backup.places[0]).toMatchObject(old);
  h.wire.maps.place = async () => ({ ok: true, value: { ...base, website: 'https://new.example' } });
  await start(h, { kind: 'enrich', scope: 'refresh' });
  const before = await ledger.place(key);
  expect(before).toMatchObject({ websiteDomain: 'new.example', emails: null, emailStatus: 'none' });
  const result = await commands.handle({ type: 'restore-backup', fileName: file.fileName, text: JSON.stringify(backup) });
  if (!result.ok) throw new Error(result.error.message);
  await h.settle();
  const rows = await ledger.snapshotRows(0);
  expect(rows.runs.find(r => r.id === result.value.runId)?.status).toBe('done');
  expect(await ledger.place(key)).toEqual(before);
  expect(await commands.handle({ type: 'snapshot' })).toMatchObject({
    ok: true, value: { totals: { emailPending: 1, withEmail: 0 } },
  });
});

it('fills independent fields on a conflicting sighting while retaining current contacts and check time', async () => {
  const h = new Harness();
  await boot(h);
  const { ledger } = h.live();
  const current: PlacePatch = {
    ...base, website: 'https://new.example', emails: ['team@new.example'], pec: ['office@new.example'],
    emailContacts: [{ address: 'team@new.example', kind: 'generic', sourceUrl: null }],
    emailStatus: 'error', emailCheckedAt: 50,
  };
  await ledger.importPlaces([current], 60);
  const run = await start(h, { kind: 'manual' });
  const row = await ledger.place(key);
  if (!row) throw new Error('missing place');
  await ledger.sightings(row.epoch, run, [{ ...old, phone: '123' }], 70);
  expect(await ledger.place(key)).toEqual({ ...row, phone: '123', updatedAt: 70 });
});

it('uses a domain alone on either side and keeps equivalent hosts and unscoped legacy patches compatible', () => {
  const e = epoch(0);
  const current = mergePlace(null, { ...base, websiteDomain: 'new.example' }, e, 1).place;
  expect(mergePlace(current, old, e, 2)).toMatchObject({ changed: false, newEmails: 0, place: current });
  const saved = mergePlace(null, old, e, 1).place;
  const incoming = { ...base, websiteDomain: 'new.example', emailStatus: 'blocked' } satisfies PlacePatch;
  expect(mergePlace(saved, incoming, e, 2).place).toEqual(saved);
  expect(mergePlace(saved, incoming, e, 2, true).place).toEqual(saved);
  expect(mergePlace(saved, { ...base, website: 'http://www.OLD.example/team', emails: ['b@old.example'] }, e, 2).newEmails).toBe(1);
  expect(mergePlace(saved, { ...base, emails: ['c@old.example'] }, e, 2).newEmails).toBe(1);
  expect(mergePlace({ ...saved, website: null }, { ...base, website: 'https://new.example' }, e, 2, true).place)
    .toMatchObject({ websiteDomain: 'new.example', emails: null, emailStatus: 'none' });
});

it('keeps current contact provenance when a non-refresh detail supplies the same address for another host', async () => {
  const h = new Harness(testHandlers({ place: placeHandler }));
  await boot(h);
  const { ledger } = h.live();
  const current: PlacePatch = {
    ...base, website: 'https://new.example', emails: old.emails ?? [],
    emailContacts: [{ address: 'info@old.example', kind: 'uncertain', sourceUrl: null }],
  };
  await ledger.importPlaces([current], 10);
  h.wire.maps.place = async () => ({ ok: true, value: { ...old, phone: '456' } });
  await start(h, { kind: 'enrich', scope: 'missing-phone-or-website' });
  expect(await ledger.place(key)).toMatchObject({ ...current, websiteDomain: null, phone: '456', emailStatus: 'none' });
});
