// Everything one page tells us about the business, and how pages add up.
import type { Social } from '../contract';
import { sourceUrl } from './contacts';
import { extractEmails } from './emailRules';
import { readHtml, type Link } from './html';
import { extractCodiceFiscale, extractPartitaIva } from './taxCodes';
import { hostWithoutWww } from './url';

export type PageFacts = {
  readonly sources: ReadonlyMap<string, string | null>;
  readonly emails: readonly string[];
  readonly social: Social;
  readonly partitaIva: string | null;
  readonly codiceFiscale: string | null;
  readonly links: readonly Link[];
  /** The language the page declares, for the paths worth guessing. */
  readonly lang: string | null;
};

export const NO_SOCIAL: Social = { facebook: null, instagram: null, twitter: null, linkedin: null };

const PLATFORMS: readonly (readonly [keyof Social, readonly string[]])[] = [
  ['facebook', ['facebook.com', 'fb.com', 'fb.me']],
  ['instagram', ['instagram.com', 'instagr.am']],
  ['twitter', ['twitter.com', 'x.com']],
  ['linkedin', ['linkedin.com']],
];
// Share buttons point at the network, not at the business's profile.
const SHARE = /^\/(sharer|share|intent|sharearticle|dialog|plugins|tr)\b/i;

export function socialFromLinks(links: readonly Link[], base: string): Social {
  const found: Record<keyof Social, string | null> = { ...NO_SOCIAL };
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link.href, base);
    } catch {
      continue;
    }
    if (url.pathname === '/' || SHARE.test(url.pathname)) continue;
    const host = hostWithoutWww(url.hostname);
    for (const [platform, domains] of PLATFORMS) {
      if (found[platform] === null && domains.some((d) => host === d || host.endsWith('.' + d))) {
        url.protocol = 'https:';
        found[platform] = url.toString();
      }
    }
  }
  return found;
}

export function readPage(html: string, url: string): PageFacts {
  const facts = readHtml(html);
  const taxText = `${facts.text} ${facts.meta.join(' ')}`;
  const emails = extractEmails(facts);
  const source = sourceUrl(url);
  return {
    emails,
    sources: new Map(emails.map((address) => [address, source])),
    social: socialFromLinks(facts.links, url),
    partitaIva: extractPartitaIva(taxText),
    codiceFiscale: extractCodiceFiscale(taxText),
    links: facts.links,
    lang: facts.lang,
  };
}

export type SiteFacts = Omit<PageFacts, 'links' | 'lang'>;

export const NO_FACTS: SiteFacts = { emails: [], sources: new Map(), social: NO_SOCIAL, partitaIva: null, codiceFiscale: null };

/** Pages add up: new addresses join in page order, the first value found for a field stays. */
export function addPage(site: SiteFacts, page: SiteFacts): SiteFacts {
  const sources = new Map(site.sources);
  for (const [address, url] of page.sources) {
    if (!sources.get(address)) sources.set(address, url);
  }
  return {
    sources,
    emails: [...sources.keys()],
    social: {
      facebook: site.social.facebook ?? page.social.facebook,
      instagram: site.social.instagram ?? page.social.instagram,
      twitter: site.social.twitter ?? page.social.twitter,
      linkedin: site.social.linkedin ?? page.social.linkedin,
    },
    partitaIva: site.partitaIva ?? page.partitaIva,
    codiceFiscale: site.codiceFiscale ?? page.codiceFiscale,
  };
}
