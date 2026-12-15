// robots.txt is read only for its `Sitemap:` lines, as Ghost Map Pro does.
// Allow and Disallow rules do not decide which pages the handler asks for.

/** `Sitemap:` URLs, in file order. */
export function robotsSitemaps(text: string): string[] {
  const sitemaps: string[] = [];
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon === -1 || line.slice(0, colon).trim().toLowerCase() !== 'sitemap') continue;
    const value = line.slice(colon + 1).trim();
    if (value !== '') sitemaps.push(value);
  }
  return sitemaps;
}
