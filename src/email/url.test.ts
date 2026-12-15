// Cases ported from Ghost Map Pro tests/email-scraper.test.js (isValidScrapableUrl) and normalizeWebsiteUrl.
import { describe, expect, it } from 'vitest';
import { parseSiteUrl } from './url';

describe('parseSiteUrl', () => {
  it.each([
    ['example.com', 'https://example.com/', 'example.com'],
    ['http://business-site.com', 'https://business-site.com/', 'business-site.com'],
    ['  HTTPS://WWW.Bar-Centrale.IT/  ', 'https://www.bar-centrale.it/', 'bar-centrale.it'],
    ['https://x.it/negozio/?utm_source=gmb&utm_medium=x&fbclid=1&id=7#top', 'https://x.it/negozio?id=7', 'x.it'],
    ['https://user:pw@x.it.', 'https://x.it/', 'x.it'],
  ])('%s', (raw, home, domain) => {
    expect(parseSiteUrl(raw)).toMatchObject({ home, domain });
  });

  it.each(['', 'not a url', 'not-a-url', 'https://', 'ftp://x.it', 'javascript:alert(1)', 'https://localhost'])('rejects %s', (raw) => {
    expect(parseSiteUrl(raw)).toBe('invalid');
  });

  it.each([
    'https://facebook.com/page',
    'https://www.instagram.com/user',
    'https://twitter.com/handle',
    'https://amazon.com/product',
    'https://ebay.com/item',
    'https://yelp.com/biz/business',
    'https://www.tripadvisor.it/Restaurant_Review',
    'https://linktr.ee/negozio',
  ])('%s is not a business site', (raw) => {
    expect(parseSiteUrl(raw)).toBe('not-a-site');
  });
});
