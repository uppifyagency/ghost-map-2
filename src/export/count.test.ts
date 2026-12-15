import { describe, expect, it } from 'vitest';
import { epoch, reviewId, type PlaceKey } from '../contract/ids';
import type { Place, Review } from '../contract/model';
import type { ExportFormat } from '../contract/protocol';
import { exporter } from './exporter';
import { keyOf, makePlace, sourceOf, stamp } from './test-support';

const FORMATS = ['places-csv', 'emails-md', 'places-json', 'reviews-csv', 'reviews-jsonl', 'failed-csv', 'backup-jsonl'] as const satisfies readonly ExportFormat[];

const review = (key: PlaceKey, id: string): Review => ({
  placeKey: key, reviewId: reviewId(id), epoch: epoch(1), rating: 5, text: id, language: 'it',
  publishedAt: 0, editedAt: null, ownerReply: null, author: null, fetchedAt: 0,
});

// Inside and outside the circle, shared addresses across places, failures of every kind, orphan reviews.
const center = stamp(44.645, 10.925, 2);
const places: Place[] = [
  makePlace(1, { latitude: 44.646, longitude: 10.926, stamp: center, website: 'https://a.example', emails: ['info@a.example', 'sales@a.example'], emailStatus: 'found' }),
  makePlace(2, { latitude: 44.647, longitude: 10.927, stamp: center, website: 'https://b.example', emails: ['info@a.example', 'b@b.example'], emailStatus: 'found' }),
  makePlace(3, { latitude: 44.9, longitude: 10.9, stamp: center, website: 'https://far.example', emails: ['far@far.example'], emailStatus: 'found' }),
  makePlace(4, { website: 'https://n.example', emailStatus: 'no_email' }),
  makePlace(5, { website: 'https://blk.example', emailStatus: 'blocked' }),
  makePlace(6, { latitude: 44.95, longitude: 10.95, stamp: center, website: 'https://farerr.example', emailStatus: 'error' }),
  makePlace(7, { website: 'https://x.example', emails: ['noreply@x.example'], emailStatus: 'found' }),
  makePlace(8, {}),
];
const reviews: Review[] = [
  review(keyOf(1), 'a1'), review(keyOf(1), 'a2'), review(keyOf(2), 'b1'),
  review(keyOf(3), 'far1'), review(keyOf(3), 'far2'), review(keyOf(99), 'orphan'),
];
const reviewsByPlace = new Map<PlaceKey, number>();
for (const r of reviews) reviewsByPlace.set(r.placeKey, (reviewsByPlace.get(r.placeKey) ?? 0) + 1);

describe('exporter.count', () => {
  it.each(FORMATS)('%s: the count equals the rows of the file', async (format) => {
    const file = await exporter.run({ format, source: sourceOf(places, reviews), now: 0 });
    expect(exporter.count({ places, reviewsByPlace })[format]).toBe(file.rows);
  });

  it('counts addresses for emails-md, not places', async () => {
    const counts = exporter.count({ places, reviewsByPlace });
    const file = await exporter.run({ format: 'emails-md', source: sourceOf(places, reviews), now: 0 });
    expect(file.text.split('\n').filter((l) => l !== '')).toHaveLength(counts['emails-md']);
    const one = [makePlace(1, { website: 'https://a.example', emails: ['info@a.example', 'sales@a.example'], emailStatus: 'found' })];
    expect(exporter.count({ places: one, reviewsByPlace: new Map() })['emails-md']).toBe(2);
  });

  it('every file row count is what the file really holds', async () => {
    for (const format of FORMATS) {
      const file = await exporter.run({ format, source: sourceOf(places, reviews), now: 0 });
      const lines = file.text.split('\n').filter((l) => l.trim() !== '').length;
      const parsed: unknown = format === 'places-json' ? JSON.parse(file.text) : null;
      const json = typeof parsed === 'object' && parsed !== null && 'places' in parsed && Array.isArray(parsed.places) ? parsed.places.length : null;
      const real = format.endsWith('-csv') ? lines - 1 : format === 'places-json' ? json : format === 'backup-jsonl' ? lines - 1 : lines;
      expect(real, format).toBe(file.rows);
    }
  });
});
