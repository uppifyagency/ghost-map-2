import { expect, it } from 'vitest';
import { runId } from '../contract';
import { exportAreaRun } from './area-run';
import { makePlace, stamp } from './test-support';

const request = { requestId: 'batch-1', runId: runId('run-1') };

it('exports only public contact fields and keeps the observation date distinct from first sighting', async () => {
  const place = makePlace(3, {
    title: 'Hotel', website: 'https://hotel.test', city: 'Roma', countryCode: 'IT',
    emails: ['Info@hotel.test,info@hotel.test', 'cert@pec.it', 'office@hotel.test', 'privacy@hotel.test'],
    pec: ['OFFICE@hotel.test'], emailStatus: 'found', reviewSnippet: 'private', ownerName: 'private',
  });
  const result = await exportAreaRun({
    areaResults: async () => ({ status: 'done', places: [{ place, observedAt: 123 }] }),
  }, request);
  expect(result).toStrictEqual({
    version: 1, ...request, status: 'done', count: 1,
    places: [{
      key: 'cid:3', name: 'Hotel', website: 'https://hotel.test', emails: ['info@hotel.test'],
      source: 'maps', observedAt: 123, emailStatus: 'found', city: 'Roma', countryCode: 'IT',
    }],
  });
});

it.each(['done', 'incomplete', 'stopped'] as const)('reports %s even when all observations are outside the radius', async (status) => {
  const place = makePlace(1, { stamp: stamp(45, 10, 1), latitude: 46, longitude: 10 });
  const result = await exportAreaRun({ areaResults: async () => ({ status, places: [{ place, observedAt: 1 }] }) }, request);
  expect(result).toEqual({ version: 1, ...request, status, count: 0, places: [] });
});
