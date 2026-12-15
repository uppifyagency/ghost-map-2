// What a site answer means before anyone trusts its body.
// The challenge test is ported from Ghost Map Pro isCloudflareChallenge.

const CHALLENGE_MARKERS: readonly string[] = [
  'checking your browser', 'cf-browser-verification', '__cf_chl_jschl_tk__', 'challenge-running',
  'cf-challenge-running', 'ray id:', 'jschl-answer', 'cf_chl_opt', 'turnstile', 'cf-wrapper',
  'cf-im-under-attack', 'cf-captcha-container', 'hcaptcha', 'cf-error-details', 'managed_checking',
  'cf_chl_managed_tk', 'cf-mitigated', 'verifying you are human', 'please wait while we verify',
  'this process is automatic', 'security check', 'ddos-guard', 'cf-spinner-please-wait', '__cf_bm',
  'challenge-form', 'cf-turnstile',
];

/**
 * A bot challenge (Cloudflare, Turnstile, DDoS-Guard) instead of the site. Two
 * markers are required, so a "Ray ID" in a footer is not enough, and a large page
 * with real content is the site even when it embeds a widget.
 */
export function isChallengePage(html: string): boolean {
  if (html.length < 100 || html.length >= 50_000) return false;
  const lower = html.toLowerCase();
  let hits = 0;
  for (const marker of CHALLENGE_MARKERS) if (lower.includes(marker) && ++hits >= 2) break;
  if (hits < 2) return false;
  const hasContent =
    html.length > 10_000 && ['<article', '<main', 'class="content"', 'class="page"'].some((m) => lower.includes(m));
  return !hasContent;
}

export type PageVerdict =
  /** A page we can read. */
  | 'page'
  /** The site is challenging us. */
  | 'challenge'
  | 'not_found'
  | 'rate_limited'
  /** 5xx: the site is broken or overloaded right now. */
  | 'server_error'
  /** Any other 4xx. */
  | 'refused';

export function classifyPage(page: { readonly status: number; readonly body: string }): PageVerdict {
  if (isChallengePage(page.body)) return 'challenge';
  const { status } = page;
  if (status >= 200 && status < 400) return 'page';
  if (status === 404 || status === 410) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  return 'refused';
}
