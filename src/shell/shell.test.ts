import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Command } from '../contract';
import { parseEnvelope, senderRefusal } from './envelope';
import { MAX_BODY_BYTES, createSiteTransport, retryAfterMs } from './site';

type Seen = { url: string; init: RequestInit | undefined };

function transport(answer: (url: string, init: RequestInit | undefined) => Promise<Response>) {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seen.push({ url, init });
    return answer(url, init);
  };
  return { site: createSiteTransport(fetchImpl), seen };
}

const get = (site: ReturnType<typeof transport>['site'], signal = new AbortController().signal, timeoutMs = 1_000) =>
  site.fetch({ url: 'https://bar.it/', signal, timeoutMs });

const CHALLENGE = `<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing. cf-browser-verification. Ray ID: 1. ${'x'.repeat(200)}</body></html>`;

describe('site transport', () => {
  it('sends no cookies, follows redirects, and returns the page with its final url', async () => {
    const { site, seen } = transport(async () => {
      const r = new Response('<p>ciao</p>', { status: 200, headers: { 'content-type': 'text/html' } });
      Object.defineProperty(r, 'url', { value: 'https://www.bar.it/home' });
      return r;
    });
    expect(await get(site)).toEqual({ ok: true, value: { url: 'https://bar.it/', finalUrl: 'https://www.bar.it/home', status: 200, body: '<p>ciao</p>' } });
    expect(seen[0]?.init).toMatchObject({ credentials: 'omit', redirect: 'follow' });
    expect([...new Headers(seen[0]?.init?.headers).entries()]).toEqual([
      ['accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8'],
      ['cache-control', 'max-age=0'],
      ['upgrade-insecure-requests', '1'],
    ]);
  });

  it.each([
    [new Response('', { status: 429, headers: { 'retry-after': '120' } }), { outcome: 'rate_limited', retryAfterMs: 120_000 }],
    [new Response('no', { status: 403 }), { outcome: 'forbidden', retryAfterMs: null }],
    [new Response(CHALLENGE, { status: 403, headers: { 'content-type': 'text/html' } }), { outcome: 'captcha', retryAfterMs: null }],
    [new Response('gone', { status: 404 }), { outcome: 'not_found', retryAfterMs: null }],
    [new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } }), { outcome: 'html', retryAfterMs: null }],
  ])('classifies %#', async (response, refusal) => {
    const { site } = transport(async () => response);
    expect(await get(site)).toMatchObject({ ok: false, ...refusal });
  });

  it('passes a 5xx page through for the handler to read', async () => {
    const { site } = transport(async () => new Response('down', { status: 503, headers: { 'content-type': 'text/html' } }));
    expect(await get(site)).toMatchObject({ ok: true, value: { status: 503 } });
  });

  it('calls a failed connection `network` and its own timeout `deadline`', async () => {
    expect(await get(transport(() => Promise.reject(new TypeError('Failed to fetch'))).site)).toMatchObject({ ok: false, outcome: 'network' });
    const hang = transport((_, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    expect(await get(hang.site, new AbortController().signal, 20)).toMatchObject({ ok: false, outcome: 'deadline' });
  });

  it('passes the caller abort through as a throw, before and during the request', async () => {
    const before = new AbortController();
    before.abort(new Error('stop'));
    const { site, seen } = transport(async () => new Response('x'));
    await expect(get(site, before.signal)).rejects.toThrow('stop');
    expect(seen).toEqual([]);
    const during = new AbortController();
    const hang = transport((_, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    const pending = get(hang.site, during.signal, 10_000);
    during.abort(new Error('halted'));
    await expect(pending).rejects.toThrow('halted');
  });

  it('cuts a body at the cap', async () => {
    const { site } = transport(async () => new Response('a'.repeat(MAX_BODY_BYTES + 10), { headers: { 'content-type': 'text/html' } }));
    const r = await get(site);
    expect(r.ok && r.value.body.length).toBe(MAX_BODY_BYTES);
  });

  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterMs('5')).toBe(5_000);
    expect(retryAfterMs('Thu, 01 Jan 2026 00:01:00 GMT', Date.UTC(2026, 0, 1))).toBe(60_000);
    expect(retryAfterMs('soon')).toBeNull();
  });
});

describe('envelope', () => {
  const every: Command[] = [
    { type: 'snapshot' },
    { type: 'start-run', config: { kind: 'area', label: 'Modena', shape: { kind: 'circle', center: { lat: 44.6, lon: 10.9 }, radiusKm: 5 }, spacingKm: 6.9, keywords: ['bar'] } },
    { type: 'start-run', config: { kind: 'email', scope: 'pending' } },
    { type: 'start-run', config: { kind: 'reviews', perPlace: 20, scope: 'all' } },
    { type: 'pause-run', runId: 'r1' as never },
    { type: 'resume-run', runId: 'r1' as never },
    { type: 'stop-run', runId: 'r1' as never },
    { type: 'retry-missing-cells', runId: 'r1' as never },
    { type: 'open-maps-tab' },
    { type: 'read-map-view' },
    { type: 'watch-state' },
    { type: 'geocode', query: 'Modena' },
    { type: 'import-websites', fileName: 'a.txt', hosts: ['bar.it'] },
    { type: 'export', format: 'emails-md' },
    { type: 'restore-backup', fileName: 'b.jsonl', text: '{}' },
    { type: 'save-settings', settings: DEFAULT_SETTINGS },
    { type: 'cleanup', olderThanDays: 30, onlyWithEmail: false },
    { type: 'delete-all' },
    { type: 'factory-reset' },
    { type: 'sightings', epoch: 2 as never, runId: 'r1' as never, places: [{ key: 'cid:42' as never, source: 'maps', title: 'Bar' }] },
  ];

  it('accepts every command as sent', () => {
    for (const command of every) expect(parseEnvelope({ gm2: 1, command })).toEqual({ ok: true, envelope: { gm2: 1, command } });
  });

  it.each([
    ['not an envelope', { command: { type: 'snapshot' } }],
    ['unknown type', { gm2: 1, command: { type: 'drop-tables' } }],
    ['missing field', { gm2: 1, command: { type: 'stop-run' } }],
    ['bad area', { gm2: 1, command: { type: 'start-run', config: { kind: 'area', label: 'x', shape: { kind: 'circle', center: { lat: 1, lon: 1 }, radiusKm: 1 }, spacingKm: 7, keywords: [] } } }],
    ['an area config without a shape', { gm2: 1, command: { type: 'start-run', config: { kind: 'area', label: 'x', center: { lat: 1, lon: 1 }, radiusKm: 1, spacingKm: 7, keywords: ['bar'] } } }],
    ['negative epoch', { gm2: 1, command: { type: 'sightings', epoch: -1, runId: 'r1', places: [] } }],
    ['bad place key', { gm2: 1, command: { type: 'sightings', epoch: 0, runId: 'r1', places: [{ key: 'nope', source: 'maps' }] } }],
    ['unknown format', { gm2: 1, command: { type: 'export', format: 'xlsx' } }],
    ['a Maps language not on the list', { gm2: 1, command: { type: 'save-settings', settings: { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, language: 'xx' } } } }],
    ['a Maps country not on the list', { gm2: 1, command: { type: 'save-settings', settings: { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, country: 'jp' } } } }],
    ['an inherited key as country', { gm2: 1, command: { type: 'save-settings', settings: { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, country: 'toString' } } } }],
    ['settings without the Maps language', { gm2: 1, command: { type: 'save-settings', settings: { ...DEFAULT_SETTINGS, maps: { minGapMs: 1500, concurrency: 1, country: 'it' } } } }],
  ])('refuses %s', (_, raw) => {
    expect(parseEnvelope(raw).ok).toBe(false);
  });

  it('accepts a Maps language and country of Europe and America', () => {
    const settings = { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, language: 'pt-BR', country: 'br' } };
    expect(parseEnvelope({ gm2: 1, command: { type: 'save-settings', settings } })).toEqual({ ok: true, envelope: { gm2: 1, command: { type: 'save-settings', settings } } });
  });

  it('drops restore-only times from a sighting and keys the place as sent', () => {
    const r = parseEnvelope({ gm2: 1, command: { type: 'sightings', epoch: 0, runId: 'r1', places: [{ key: 'cid:1', source: 'maps', firstSeenAt: 5, emailCheckedAt: 6 }] } });
    expect(r).toEqual({ ok: true, envelope: { gm2: 1, command: { type: 'sightings', epoch: 0, runId: 'r1', places: [{ key: 'cid:1', source: 'maps' }] } } });
  });
});

describe('senders', () => {
  const own = 'abc';
  const panel = { id: 'abc', url: 'chrome-extension://abc/panel.html' };
  const maps = { id: 'abc', url: 'https://www.google.com/maps/@44,10,14z', tab: {} };

  it('lets the extension pages send anything', () => {
    expect(senderRefusal(panel, { type: 'delete-all' }, own)).toBeNull();
  });

  it('lets the Maps content script ask the watch state and send sightings, nothing else', () => {
    expect(senderRefusal(maps, { type: 'watch-state' }, own)).toBeNull();
    expect(senderRefusal(maps, { type: 'delete-all' }, own)).not.toBeNull();
  });

  it('the content script may not send read-map-view', () => {
    expect(senderRefusal(maps, { type: 'read-map-view' }, own)).toBe('the content script may not send read-map-view');
    expect(senderRefusal(panel, { type: 'read-map-view' }, own)).toBeNull();
  });

  it('refuses other extensions, other pages and frames without a tab', () => {
    expect(senderRefusal({ ...panel, id: 'other' }, { type: 'snapshot' }, own)).not.toBeNull();
    expect(senderRefusal({ id: 'abc', url: 'https://evil.example/maps/', tab: {} }, { type: 'watch-state' }, own)).not.toBeNull();
    expect(senderRefusal({ id: 'abc', url: 'https://www.google.com/search?q=x', tab: {} }, { type: 'watch-state' }, own)).not.toBeNull();
    expect(senderRefusal({ id: 'abc', url: maps.url }, { type: 'watch-state' }, own)).not.toBeNull();
  });
});
