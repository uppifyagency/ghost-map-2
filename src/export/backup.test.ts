import { describe, expect, it } from 'vitest';
import type { Place, PlacePatch, Review, ReviewDraft } from '../contract/model';
import { BackupError, backupReader } from './backup';
import { exporter } from './exporter';
import { SAMPLES, SAMPLE_REVIEWS } from './samples';
import { sourceOf } from './test-support';

const PLACES = SAMPLES.map((s) => s.place);

/** What a restore can hand back: no epoch, update time or review tallies, but the original first-seen, email-check and fetch times. */
const asPatch = ({ epoch: _e, updatedAt: _u, reviewsFetched: _r, newestReviewId: _n, stamp, emailCheckedAt, ...rest }: Place): PlacePatch => ({
  ...rest,
  ...(stamp === null ? {} : { stamp }),
  ...(emailCheckedAt === null ? {} : { emailCheckedAt }),
});
const asDraft = ({ epoch: _e, ...rest }: Review): ReviewDraft => rest;

const backup = async (): Promise<string> =>
  (await exporter.run({ format: 'backup-jsonl', source: sourceOf(PLACES, SAMPLE_REVIEWS), now: Date.UTC(2026, 11, 14) })).text;

const expectInvalid = (text: string, message: RegExp): void => {
  let caught: unknown = null;
  try {
    backupReader.read(text);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(BackupError);
  expect(caught).toMatchObject({ code: 'invalid', message: expect.stringMatching(message) });
};

describe('backup', () => {
  it('round trip loses no field the restore can carry, and keeps out-of-radius places', async () => {
    const file = await exporter.run({ format: 'backup-jsonl', source: sourceOf(PLACES, SAMPLE_REVIEWS), now: Date.UTC(2026, 11, 14) });
    expect(file).toMatchObject({ fileName: 'ghost_map_2_backup_2026-12-14.jsonl', rows: PLACES.length + SAMPLE_REVIEWS.length, outOfRadius: 0 });
    const content = backupReader.read(file.text);
    expect(content.rejected).toBe(0);
    expect(content.declaredRows).toBe(PLACES.length + SAMPLE_REVIEWS.length);
    expect(content.places).toEqual(PLACES.map(asPatch));
    expect(content.reviews).toEqual(SAMPLE_REVIEWS.map(asDraft));
  });

  it('a truncated file restores every whole line and shows fewer rows than declared', async () => {
    const text = await backup();
    const cut = text.slice(0, text.lastIndexOf('{"type":"review"') + 40);
    const content = backupReader.read(cut);
    expect(content.rejected).toBe(1);
    expect(content.places.length).toBe(PLACES.length);
    expect(content.reviews.length).toBe(SAMPLE_REVIEWS.length - 1);
    expect(content.places.length + content.reviews.length).toBeLessThan(content.declaredRows);
  });

  it('counts garbage lines as rejected, a row of an unknown kind as skipped, and restores the rest', async () => {
    const [header = '', ...rest] = (await backup()).split('\n');
    const garbage = [
      'not json',
      '[]',
      '{"type":"alien","x":1}',
      '{"type":"place","place":{"key":"bad key","source":"maps"}}',
      '{"type":"place","place":{"key":"cid:1","source":"maps","rating":"4,5"}}',
      '{"type":"review","review":{"placeKey":"cid:1","reviewId":"r","rating":7,"text":"","language":null,"publishedAt":null,"editedAt":null,"ownerReply":null,"author":null}}',
      '{"type":"place","place":{"key":"cid:2","source":"maps","featureId":"not-a-feature-id"}}',
    ];
    const content = backupReader.read([header, ...garbage, ...rest].join('\r\n'));
    expect(content.rejected).toBe(garbage.length - 1);
    expect(content.skipped).toEqual({ rows: 1, kinds: ['alien'], fields: [] });
    expect(content.places).toEqual(PLACES.map(asPatch));
    expect(content.reviews.length).toBe(SAMPLE_REVIEWS.length);
  });

  it('reads a stamp written before shapes as a circle', () => {
    const text = [
      '﻿{"format":"ghost-map-2-backup","formatVersion":1,"createdAt":"x","places":2,"reviews":0}',
      '{"type":"place","place":{"key":"cid:1","source":"maps","stamp":{"runId":"r1","center":{"lat":44.6,"lon":10.9},"radiusKm":3}}}',
      '{"type":"place","place":{"key":"cid:2","source":"maps","stamp":{"runId":"r2","shape":{"kind":"circle","center":{"lat":45,"lon":11},"radiusKm":5}}}}',
    ].join('\n');
    const content = backupReader.read(text);
    expect(content.rejected).toBe(0);
    expect(content.places.map((p) => p.stamp)).toEqual([
      { runId: 'r1', shape: { kind: 'circle', center: { lat: 44.6, lon: 10.9 }, radiusKm: 3 } },
      { runId: 'r2', shape: { kind: 'circle', center: { lat: 45, lon: 11 }, radiusKm: 5 } },
    ]);
  });

  it('leaves absent fields absent and never copies unknown keys', () => {
    const text = [
      '﻿{"format":"ghost-map-2-backup","formatVersion":1,"createdAt":"x","places":1,"reviews":0}',
      '{"type":"place","place":{"key":"cid:42","source":"import","title":null,"__proto__":{"polluted":true},"extra":1}}',
    ].join('\n');
    const content = backupReader.read(text);
    expect(content.places).toEqual([{ key: 'cid:42', source: 'import', title: null }]);
    expect(Object.keys(content.places[0] ?? {})).toEqual(['title', 'key', 'source']);
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it('refuses a file from another version, another product, or no backup at all', () => {
    expectInvalid('{"format":"ghost-map-2-backup","formatVersion":2,"createdAt":"x","places":0,"reviews":0}\n', /newer Ghost Map 2/);
    expectInvalid('{"format":"ghost-map-2-backup","createdAt":"x","places":0,"reviews":0}\n', /missing format version/);
    expectInvalid('{"format":"ghost-map-2-backup","formatVersion":1,"places":-1,"reviews":0}\n', /missing row counts/);
    expectInvalid('{"format":"ghost-map-pro-archive","formatVersion":1,"rowCount":3}\n{"googleMapsUrl":"x"}\n', /Ghost Map Pro backup/);
    expectInvalid('Title,Category\nBar,Pub\n', /first line is not JSON/);
    expectInvalid('{"hello":"world"}', /unknown file format/);
    expectInvalid('\n \n', /empty/);
  });
});
