// Every Maps answer is classified before anyone trusts it: a wall, a block or a
// page where JSON was expected is a refusal, never an empty result.
import type { GateResult, Refusal } from '../contract';

/** What the work tab hands back for one request. */
export type Fetched = { readonly status: number; readonly url: string; readonly text: string };

export const refuse = (outcome: Refusal['outcome'], detail: string, retryAfterMs: number | null = null): { readonly ok: false } & Refusal => ({
  ok: false,
  outcome,
  detail,
  retryAfterMs,
});

const CONSENT_HOST = /^https:\/\/consent\.google\.[a-z.]+\//i;
const SORRY_PATH = /^https?:\/\/[^/]+\/sorry\//i;
/** The /sorry/ page's reCAPTCHA form and script: the same markup in every language. */
export const BLOCK_MARKUP = /class=['"]g-recaptcha['"]|id=['"]captcha-form['"]|\/recaptcha\/api\.js|action="\/sorry\/index"/i;
/** The same page's words, for a copy that lost its markup. Italian, English, German, French, Spanish, Portuguese, Dutch, Polish. */
export const BLOCK_TEXT =
  /unusual traffic|not a robot|traffico insolito|sistemi hanno rilevato|non sono un robot|ungewöhnlichen Datenverkehr|kein Roboter|trafic exceptionnel|pas un robot|tráfico inusual|no soy un robot|tráfego (?:incomum|invulgar)|não sou um robô|ongebruikelijk verkeer|geen robot|nietypowy ruch|nie jestem robotem/i;
/** Every consent page links its own host, whatever the language: `consent.google.<tld>`. */
const CONSENT_TEXT = /consent\.google\.[a-z.]+|Before you continue to Google|Prima di continuare su Google/i;

/** Refusal read from the text alone, or null when the text may be data. */
export function screenText(text: string): Refusal | null {
  const head = text.slice(0, 200_000).trimStart();
  if (head.startsWith(")]}'") || head.startsWith('{"c":')) return null;
  if (BLOCK_MARKUP.test(head) || BLOCK_TEXT.test(head)) return refuse('captcha', 'unusual traffic page');
  if (/^</.test(head)) {
    if (CONSENT_TEXT.test(head)) return refuse('consent', 'consent page instead of data');
    return refuse('html', 'HTML where JSON was expected');
  }
  return null;
}

/** Refusal read from the status and the final URL, then from the text. */
export function screen(f: Fetched): Refusal | null {
  if (CONSENT_HOST.test(f.url)) return refuse('consent', `redirected to ${f.url.slice(0, 80)}`);
  if (SORRY_PATH.test(f.url)) return refuse('captcha', 'redirected to /sorry/');
  if (f.status === 429) return refuse('rate_limited', 'HTTP 429');
  const byText = screenText(f.text);
  if (byText !== null) return byText;
  if (f.status === 404) return refuse('not_found', 'HTTP 404');
  if (f.status === 403) return refuse('forbidden', 'HTTP 403');
  if (f.status >= 500) return refuse('network', `HTTP ${f.status}`);
  if (f.status !== 200) return refuse('html', `HTTP ${f.status}`);
  return null;
}

/**
 * Strips the XSSI guard. Accepts the plain `)]}'` body and the `tch=1` wrapper
 * `{"c":0,"d":")]}'..."}/*""*\/`. Anything else is a parse error.
 */
export function unwrapJson(text: string): GateResult<unknown> {
  const wall = screenText(text);
  if (wall !== null) return { ok: false, ...wall };
  const t = text.trim();
  try {
    if (t.startsWith('{"c":')) {
      const outer: unknown = JSON.parse(t.replace(/\/\*""\*\/\s*$/, ''));
      if (typeof outer !== 'object' || outer === null || !('d' in outer) || typeof outer.d !== 'string') {
        return refuse('parse_error', 'tch envelope without d');
      }
      return unwrapJson(outer.d);
    }
    if (!t.startsWith(")]}'")) return refuse('parse_error', 'no XSSI guard');
    return { ok: true, value: JSON.parse(t.slice(4)) };
  } catch (e) {
    return refuse('parse_error', e instanceof Error ? e.message.slice(0, 120) : 'bad JSON');
  }
}

/** Nested read through arrays. Returns undefined at the first missing link. */
export function at(root: unknown, ...path: number[]): unknown {
  let v: unknown = root;
  for (const i of path) {
    if (!Array.isArray(v)) return undefined;
    v = v[i];
  }
  return v;
}

export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const arr = (v: unknown): readonly unknown[] | null => (Array.isArray(v) ? v : null);
