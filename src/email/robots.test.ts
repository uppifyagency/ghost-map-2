import { describe, expect, it } from 'vitest';
import { robotsSitemaps } from './robots';

describe('robotsSitemaps', () => {
  it('reads Sitemap lines anywhere in the file, in file order', () => {
    expect(robotsSitemaps('Sitemap: https://x.it/a.xml\nUser-agent: *\nDisallow: /\nsitemap: https://x.it/b.xml # main\n')).toEqual([
      'https://x.it/a.xml',
      'https://x.it/b.xml',
    ]);
  });

  it('ignores comments, empty values and a file that is not robots.txt', () => {
    expect(robotsSitemaps('# Sitemap: https://x.it/old.xml\nSitemap:\n')).toEqual([]);
    expect(robotsSitemaps('<html><body>Not a robots file</body></html>')).toEqual([]);
  });
});
