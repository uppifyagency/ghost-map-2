// A business website as the job hands it in, turned into the URL we visit.
// Ported from Ghost Map Pro lib/urlNormalizer.js (normalizeWebsiteUrl) and
// background/email-scraper-v2.js (toHttpsUrl, isValidScrapableUrl).

const TRACKING = new Set(['fbclid', 'gclid', 'ref', 'source', 'mc_cid', 'mc_eid', '_ga', '_gl', 'hsctatracking']);

// Social networks, marketplaces, link shorteners: a "website" there is no business site.
const NOT_A_SITE: readonly string[] = [
  'instagram.com', 'facebook.com', 'twitter.com', 'x.com', 'fb.com', 'fb.me',
  'linkedin.com', 'youtube.com', 'tiktok.com', 'pinterest.com',
  'snapchat.com', 'whatsapp.com', 'telegram.org', 'google.com',
  'goo.gl', 'youtu.be', 'wa.me', 't.me',
  'amazon.com', 'ebay.com', 'yelp.com', 'tripadvisor.com', 'tripadvisor.it',
  'booking.com', 'calendly.com', 'linktr.ee', 'linkin.bio', 'bit.ly', 'tinyurl.com',
];

export type SiteUrl = {
  /** https, lower-case host, no tracking parameters, no fragment. */
  readonly home: string;
  /** Host without `www.`: the site's own mail domain. */
  readonly domain: string;
  readonly origin: string;
};

export type SiteUrlError = 'invalid' | 'not-a-site';

export const hostWithoutWww = (host: string): string => host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');

export function parseSiteUrl(raw: string): SiteUrl | SiteUrlError {
  const trimmed = raw.trim();
  if (trimmed === '') return 'invalid';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return 'invalid';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'invalid';
  url.protocol = 'https:';
  url.hash = '';
  url.username = '';
  url.password = '';
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!url.hostname.includes('.')) return 'invalid';
  const domain = hostWithoutWww(url.hostname);
  if (NOT_A_SITE.some((d) => domain === d || domain.endsWith('.' + d))) return 'not-a-site';

  for (const key of [...url.searchParams.keys()]) {
    const k = key.toLowerCase();
    if (TRACKING.has(k) || k.startsWith('utm_') || k.startsWith('hsa_')) url.searchParams.delete(key);
  }
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
  return { home: url.toString(), domain, origin: url.origin };
}

/** The same page for deduplication: scheme, `www.`, case, fragment and trailing slash ignored. */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    return `${hostWithoutWww(u.hostname)}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}
