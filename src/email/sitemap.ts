// Sitemap XML without a parser. Ported from Ghost Map Pro lib/SitemapDiscovery.js.

export type Sitemap =
  | { readonly kind: 'index'; readonly sitemaps: readonly string[] }
  | { readonly kind: 'urlset'; readonly pages: readonly string[] };

const LOC = /<loc>([\s\S]{0,2048}?)<\/loc>/gi;

export function parseSitemap(xml: string): Sitemap {
  const locs = [...xml.matchAll(LOC)]
    .map((m) => (m[1] ?? '').trim().replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').trim().replace(/&amp;/g, '&'))
    .filter((u) => /^https?:\/\//i.test(u));
  return /<sitemapindex[\s>]/i.test(xml) ? { kind: 'index', sitemaps: locs } : { kind: 'urlset', pages: locs };
}

/** Children of an index worth opening: page sitemaps before post, product and category ones. */
export function pickChildSitemaps(index: readonly string[], max: number): string[] {
  const score = (u: string): number => (/page/i.test(u) ? 0 : /main|sitemap\d*\.xml/i.test(u) ? 1 : 2);
  return index
    .filter((u) => !/(post|product|category|tag|author|image|video|news)[-_]?sitemap/i.test(u))
    .map((u, i) => ({ u, i, s: score(u) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.u);
}
