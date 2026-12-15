import { expect, it } from 'vitest';
import { normalizePhone } from './cells';
import { exporter } from './exporter';
import { makePlace, parseCsv, sourceOf } from './test-support';

it.each([
  ['IT', '06 1234 5678', '+390612345678'],
  ['it', '333.555.0123', '+393335550123'],
  ['DE', '030 1234 5678', '+493012345678'],
  ['de', '0151 12345678', '+4915112345678'],
  ['ES', '91 123 45 67', '+34911234567'],
  ['ES', '612 345 678', '+34612345678'],
  ['US', '(312) 555-0123', '+13125550123'],
  ['US', '1 212 555 0123', '+12125550123'],
  [null, '3125550123', '3125550123'],
  ['FR', '06 12 34 56 78', '06 12 34 56 78'],
  ['IT', '+49 30 123456', '+49 30 123456'],
  ['IT', '0049 30 123456', '0049 30 123456'],
  ['IT', '612345678', '612345678'],
  ['DE', '030 123456 ext 9', '030 123456 ext 9'],
  ['US', '911', '911'],
  ['US', '312 055 0123', '312 055 0123'],
])('normalizes %s %s conservatively', (country, raw, expected) => {
  expect(normalizePhone(raw, country)).toBe(expected);
});

it('uses the business country in both CSVs and preserves the original in JSON and backup', async () => {
  const phone = '(312) 555-0123';
  const p = makePlace(1, { phone, countryCode: 'US', emailStatus: 'error' });
  for (const format of ['places-csv', 'failed-csv', 'places-json', 'backup-jsonl'] as const) {
    const { text } = await exporter.run({ format, source: sourceOf([p]), now: 1 });
    if (format.endsWith('csv')) {
      const [header = [], row = []] = parseCsv(text);
      expect(row[header.indexOf('Phone')]).toBe('="+13125550123"');
    } else expect(text).toContain(phone);
  }
  expect(p.phone).toBe(phone);
});
