// SiteTransport over fetch, for business websites. One request, one classified
// answer: no pacing and no retries (the gate does those), no cookies.
import type { GateResult, Refusal, SitePage, SiteTransport } from '../contract';
import { isChallengePage } from '../email/challenge';

/** Bodies past this size are cut here. Contact data sits in the first part of a page. */
export const MAX_BODY_BYTES = 2_000_000;

const TEXT_TYPES = [/^text\//, /^application\/(xhtml\+)?xml\b/, /^application\/[\w.+-]+\+xml\b/];

/**
 * The headers of Ghost Map Pro that reach a site and change what it sees
 * (measured 15/12/2026, docs/DESIGN.md). User-Agent, Accept-Language and the
 * Sec-* headers keep the browser's own values.
 */
export const SITE_HEADERS: Readonly<Record<string, string>> = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'Upgrade-Insecure-Requests': '1',
  'Cache-Control': 'max-age=0',
};

class Timeout extends Error {}

export function createSiteTransport(fetchImpl: typeof fetch = fetch): SiteTransport {
  return {
    async fetch({ url, signal, timeoutMs }): Promise<GateResult<SitePage>> {
      // The core's own abort passes through untouched; the timeout is ours and answers `deadline`.
      if (signal.aborted) throw signal.reason;
      const timer = new AbortController();
      const handle = setTimeout(() => timer.abort(new Timeout('site timeout')), timeoutMs);
      const both = AbortSignal.any([signal, timer.signal]);
      try {
        const res = await fetchImpl(url, { credentials: 'omit', redirect: 'follow', signal: both, cache: 'no-store', headers: SITE_HEADERS });
        if (res.status === 403) {
          // A challenge page usually comes as a 403: that is a captcha, not a plain refusal.
          const body = await readCapped(res, MAX_BODY_BYTES);
          return isChallengePage(body) ? refuse('captcha', null, '403 challenge') : refuse('forbidden', null, '403');
        }
        const refusal = refusalOf(res);
        if (refusal !== null) {
          void res.body?.cancel().catch(() => undefined);
          return { ok: false, ...refusal };
        }
        const type = (res.headers.get('content-type') ?? 'text/html').toLowerCase();
        if (!TEXT_TYPES.some((t) => t.test(type))) {
          void res.body?.cancel().catch(() => undefined);
          return refuse('html', null, `not a text page: ${type}`);
        }
        const body = await readCapped(res, MAX_BODY_BYTES);
        return { ok: true, value: { url, finalUrl: res.url || url, status: res.status, body } };
      } catch (e) {
        if (signal.aborted) throw signal.reason;
        if (timer.signal.aborted) return refuse('deadline', null, `no answer in ${timeoutMs} ms`);
        return refuse('network', null, e instanceof Error ? e.message : 'fetch failed');
      } finally {
        clearTimeout(handle);
      }
    },
  };
}

/**
 * Status codes that are a verdict on their own. Other statuses go back as pages,
 * so the handler's own reading (challenge pages, 5xx) still applies.
 */
function refusalOf(res: Response): Refusal | null {
  switch (res.status) {
    case 429:
      return { outcome: 'rate_limited', retryAfterMs: retryAfterMs(res.headers.get('retry-after')), detail: '429' };
    case 404:
    case 410:
      return { outcome: 'not_found', retryAfterMs: null, detail: String(res.status) };
    default:
      return null;
  }
}

/** Retry-After as seconds or as an HTTP date. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (header === null) return null;
  const text = header.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

async function readCapped(res: Response, cap: number): Promise<string> {
  if (res.body === null) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = cap - bytes;
    const chunk = value.byteLength > room ? value.subarray(0, room) : value;
    bytes += chunk.byteLength;
    text += decoder.decode(chunk, { stream: true });
    if (bytes >= cap) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return text + decoder.decode();
}

function refuse(outcome: Refusal['outcome'], retryAfterMs: number | null, detail: string): GateResult<never> {
  return { ok: false, outcome, retryAfterMs, detail };
}
