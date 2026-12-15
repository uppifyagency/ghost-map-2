// Which pages after the home are worth a request. Ported from Ghost Map Pro
// prioritizePages, extractContactLinks and SitemapDiscovery keywords.
import type { Link } from './html';
import { hostWithoutWww, pageKey } from './url';

export type PageType = 'contact' | 'about' | 'legal' | 'other';
export type PageSource = 'link' | 'sitemap' | 'guessed';

// Italian, English, German, French, Spanish, Portuguese, Dutch, Polish. Checked in order: contact first.
const TYPE_PATTERNS: readonly (readonly [Exclude<PageType, 'other'>, RegExp])[] = [
  [
    'contact',
    /contatt|contact|contato|kontakt|scrivici|dove-siamo|dove siamo|get-in-touch|informazioni|\/info\b|anfahrt|nous-joindre|ubicaci|localiza|fale-conosco|bereikbaarheid|napisz/,
  ],
  [
    'about',
    /about|chi-siamo|chi siamo|chisiamo|chi-sono|azienda|company|team|staff|storia|uber-uns|ueber-uns|über-uns|über uns|unternehmen|a-propos|à-propos|à propos|qui-sommes|entreprise|\bequipe\b|équipe|nosotros|quienes|quiénes|empresa|equipo|sobre|quem-somos|over-ons|over ons|wie-zijn|\bo-nas\b|\bo nas\b|o-firmie|zespol|zespół/,
  ],
  [
    'legal',
    /privacy|note-legali|note legali|legal|impressum|imprint|informativa|cookie|termini|condizioni|terms|datenschutz|\bagb\b|mentions|confidentialit|aviso|privacidad|privacidade|politica|política|colofon|voorwaarden|polityka|regulamin|\brodo\b/,
  ],
];
const TYPE_RANK: Readonly<Record<PageType, number>> = { contact: 0, about: 1, legal: 2, other: 3 };
const SOURCE_RANK: Readonly<Record<PageSource, number>> = { link: 0, sitemap: 1, guessed: 2 };

// A page is a candidate when its URL or link text says it might carry an address.
const KEYWORDS =
  /contact|contatt|contato|kontakt|about|chi-siamo|chi siamo|chisiamo|chi-sono|touch|support|team|inquiry|azienda|storia|scrivici|dove-siamo|nosotros|quienes|quiénes|propos|equipe|équipe|equipo|uber|ueber|über|impressum|imprint|privacy|note-legali|note legali|legal|informativa|anfahrt|unternehmen|datenschutz|qui-sommes|nous-joindre|mentions|entreprise|aviso|empresa|ubicaci|privacidad|sobre|quem-somos|fale-conosco|privacidade|over-ons|over ons|wie-zijn|bereikbaarheid|colofon|\bo-nas\b|\bo nas\b|o-firmie|polityka|napisz|zespol|zespół|localiza|confidentialit/;

const NOT_A_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|rar|docx?|xlsx?|pptx?|mp[34]|mov|avi|css|js|xml|txt|ico)$/;

/**
 * Paths tried blind when the sitemap gave nothing, best first: the contact page, the page the
 * law of that country asks for (Impressum, mentions légales, aviso legal), then about. Each list
 * ends in English, the second language of most small business sites.
 */
export const GUESSED_PATHS = {
  it: ['/contatti', '/contact', '/chi-siamo', '/about', '/privacy-policy'],
  en: ['/contact', '/contact-us', '/about', '/about-us', '/privacy-policy'],
  de: ['/kontakt', '/impressum', '/ueber-uns', '/contact', '/about'],
  fr: ['/contact', '/mentions-legales', '/nous-contacter', '/a-propos', '/about'],
  es: ['/contacto', '/aviso-legal', '/quienes-somos', '/contact', '/about'],
  pt: ['/contacto', '/contato', '/sobre-nos', '/quem-somos', '/contact'],
  nl: ['/contact', '/over-ons', '/colofon', '/about', '/privacy'],
  pl: ['/kontakt', '/o-nas', '/o-firmie', '/contact', '/about'],
} as const satisfies Readonly<Record<string, readonly string[]>>;
export type SiteLanguage = keyof typeof GUESSED_PATHS;

const isSiteLanguage = (s: string): s is SiteLanguage => Object.hasOwn(GUESSED_PATHS, s);

/** The language a domain ending suggests. Endings shared by languages (`.be`, `.ch`, `.ca`) and generic ones suggest none. */
const TLD_LANGUAGE: Readonly<Record<string, SiteLanguage>> = {
  it: 'it', sm: 'it',
  uk: 'en', us: 'en', ie: 'en', au: 'en', nz: 'en',
  de: 'de', at: 'de', li: 'de',
  fr: 'fr', mc: 'fr',
  es: 'es', mx: 'es', ar: 'es', cl: 'es', co: 'es', pe: 'es', ve: 'es', ec: 'es', bo: 'es', py: 'es', uy: 'es', cr: 'es', pa: 'es', gt: 'es', hn: 'es', sv: 'es', ni: 'es', do: 'es',
  pt: 'pt', br: 'pt',
  nl: 'nl',
  pl: 'pl',
};

/** The home's `<html lang>` first, then the domain ending, then Italian. */
export function siteLanguage(lang: string | null, domain: string): SiteLanguage {
  const declared = lang?.split(/[-_]/)[0] ?? '';
  if (isSiteLanguage(declared)) return declared;
  const tld = domain.slice(domain.lastIndexOf('.') + 1).toLowerCase();
  return TLD_LANGUAGE[tld] ?? 'it';
}

export function pageType(pathAndLabel: string): PageType {
  const s = pathAndLabel.toLowerCase();
  for (const [type, re] of TYPE_PATTERNS) if (re.test(s)) return type;
  return 'other';
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** An absolute https URL on the site's own domain, or null. */
function onSite(href: string, base: string, domain: string): URL | null {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (hostWithoutWww(url.hostname) !== domain) return null;
  url.protocol = 'https:';
  url.hash = '';
  return NOT_A_PAGE.test(url.pathname.toLowerCase()) ? null : url;
}

type Candidate = { readonly url: string; readonly source: PageSource; readonly type: PageType };

export type PagePlan = {
  /** The site's mail domain: links and sitemap pages elsewhere are not followed. */
  readonly domain: string;
  /** URL the home answered from, to resolve relative links. */
  readonly base: string;
  /** Pages already visited (the home, its final URL). */
  readonly visited: readonly string[];
  readonly links: readonly Link[];
  readonly sitemapPages: readonly string[];
  /** `<html lang>` of the home, which picks the guessed paths. */
  readonly lang: string | null;
  readonly max: number;
};

/**
 * Up to `max` pages, by source (links on the home, then the sitemap, then guessed
 * paths), and within links and sitemap contact before about before legal pages.
 * Guessed paths are used only when the sitemap gave no candidate.
 */
export function selectPages(plan: PagePlan): string[] {
  const fromLinks: Candidate[] = [];
  for (const link of plan.links) {
    const url = onSite(link.href, plan.base, plan.domain);
    if (url === null) continue;
    const words = `${safeDecode(url.pathname).toLowerCase()} ${link.text.toLowerCase()}`;
    if (!KEYWORDS.test(words)) continue;
    fromLinks.push({ url: url.toString(), source: 'link', type: pageType(words) });
  }

  const fromSitemap: Candidate[] = [];
  for (const page of plan.sitemapPages) {
    const url = onSite(page, plan.base, plan.domain);
    if (url === null) continue;
    const path = url.pathname.toLowerCase();
    if (!KEYWORDS.test(path)) continue;
    fromSitemap.push({ url: url.toString(), source: 'sitemap', type: pageType(path) });
  }

  const guessed: Candidate[] = [];
  if (fromSitemap.length === 0) {
    for (const path of GUESSED_PATHS[siteLanguage(plan.lang, plan.domain)]) {
      const url = onSite(path, plan.base, plan.domain);
      if (url !== null) guessed.push({ url: url.toString(), source: 'guessed', type: pageType(path) });
    }
  }

  const seen = new Set(plan.visited.map(pageKey));
  const picked: Candidate[] = [];
  for (const c of [...fromLinks, ...fromSitemap, ...guessed]) {
    const key = pageKey(c.url);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(c);
  }
  // Guessed paths keep the order of their list, which already puts the likeliest page first.
  const typeRank = (c: Candidate): number => (c.source === 'guessed' ? 0 : TYPE_RANK[c.type]);
  picked.sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || typeRank(a) - typeRank(b));
  return picked.slice(0, plan.max).map((c) => c.url);
}
