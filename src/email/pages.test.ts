// Ported from Ghost Map Pro tests/run-email-homepage-contact-links-node.mjs (ordering) and SitemapDiscovery behaviour.
import { describe, expect, it } from 'vitest';
import { readHtml } from './html';
import { GUESSED_PATHS, pageType, selectPages, siteLanguage, type PagePlan, type SiteLanguage } from './pages';
import { parseSitemap, pickChildSitemaps } from './sitemap';

const plan = (over: Partial<PagePlan>): PagePlan => ({
  domain: 'x.it',
  base: 'https://x.it/',
  visited: ['https://x.it/'],
  links: [],
  sitemapPages: [],
  lang: null,
  max: 4,
  ...over,
});

describe('pageType', () => {
  it.each([
    ['/contatti', 'contact'],
    ['/contact-us', 'contact'],
    ['/dove-siamo', 'contact'],
    ['/chi-siamo', 'about'],
    ['/about', 'about'],
    ['/privacy-policy', 'legal'],
    ['/note-legali', 'legal'],
    ['/impressum', 'legal'],
    ['/prodotti', 'other'],
  ])('%s is %s', (path, type) => {
    expect(pageType(path)).toBe(type);
  });
});

describe('selectPages', () => {
  it('orders links by type and drops other domains, assets, duplicates and the home', () => {
    const pages = selectPages(
      plan({
        links: [
          { href: '/privacy', text: 'Privacy' },
          { href: 'chi-siamo', text: 'Chi siamo' },
          { href: 'https://www.x.it/contatti#form', text: 'Contatti' },
          { href: '/contatti/', text: 'Scrivici' },
          { href: 'https://agenzia.it/contatti', text: 'Contatti agenzia' },
          { href: 'https://shop.x.it/contatti', text: 'Contatti shop' },
          { href: '/brochure-contatti.pdf', text: 'Brochure' },
          { href: '/', text: 'Home contatti' },
          { href: 'mailto:info@x.it', text: 'Contatti' },
          { href: '/prodotti', text: 'Prodotti' },
        ],
      }),
    );
    // The fourth slot goes to the first guessed path not already linked.
    expect(pages).toEqual(['https://www.x.it/contatti', 'https://x.it/chi-siamo', 'https://x.it/privacy', 'https://x.it/contact']);
  });

  it('upgrades http links to https', () => {
    expect(selectPages(plan({ links: [{ href: 'http://x.it/contatti-sede', text: 'Contatti' }] }))[0]).toBe('https://x.it/contatti-sede');
  });

  it('puts links found on the home before the sitemap, and the sitemap turns guessing off', () => {
    const pages = selectPages(
      plan({
        links: [{ href: '/lavora-con-noi-team', text: 'Team' }],
        sitemapPages: ['https://x.it/contatti-sede', 'https://x.it/servizi', 'https://altro.it/contatti'],
      }),
    );
    expect(pages).toEqual(['https://x.it/lavora-con-noi-team', 'https://x.it/contatti-sede']);
  });

  it('guesses Italian and English paths when the sitemap gave nothing', () => {
    expect(selectPages(plan({}))).toEqual(['https://x.it/contatti', 'https://x.it/contact', 'https://x.it/chi-siamo', 'https://x.it/about']);
  });

  it('returns at most max pages', () => {
    const links = Array.from({ length: 20 }, (_, i) => ({ href: `/contatti-${i}`, text: 'Contatti' }));
    expect(selectPages(plan({ links, max: 4 }))).toHaveLength(4);
  });
});

/** A home page of each language: a nav with a service page, then legal, about and contact pages in a shuffled order. */
const HOMES: readonly (readonly [SiteLanguage, string, string, readonly [string, string, string]])[] = [
  ['de', 'beispiel.de', '<a href="/leistungen">Leistungen</a><a href="/impressum">Impressum</a><a href="/ueber-uns">Über uns</a><a href="/kontakt">Kontakt</a>', ['/kontakt', '/ueber-uns', '/impressum']],
  ['fr', 'exemple.fr', '<a href="/services">Nos services</a><a href="/mentions-legales">Mentions légales</a><a href="/qui-sommes-nous">Qui sommes-nous</a><a href="/nous-joindre">Nous joindre</a>', ['/nous-joindre', '/qui-sommes-nous', '/mentions-legales']],
  ['es', 'ejemplo.es', '<a href="/servicios">Servicios</a><a href="/aviso-legal">Aviso legal</a><a href="/quienes-somos">Quiénes somos</a><a href="/contacto">Contacto</a>', ['/contacto', '/quienes-somos', '/aviso-legal']],
  ['pt', 'exemplo.pt', '<a href="/servicos">Serviços</a><a href="/politica-de-privacidade">Política de privacidade</a><a href="/quem-somos">Quem somos</a><a href="/fale-conosco">Fale conosco</a>', ['/fale-conosco', '/quem-somos', '/politica-de-privacidade']],
  ['nl', 'voorbeeld.nl', '<a href="/diensten">Diensten</a><a href="/colofon">Colofon</a><a href="/over-ons">Over ons</a><a href="/bereikbaarheid">Bereikbaarheid</a>', ['/bereikbaarheid', '/over-ons', '/colofon']],
  ['pl', 'przyklad.pl', '<a href="/uslugi">Usługi</a><a href="/polityka-prywatnosci">Polityka prywatności</a><a href="/o-firmie">O firmie</a><a href="/napisz-do-nas">Napisz do nas</a>', ['/napisz-do-nas', '/o-firmie', '/polityka-prywatnosci']],
  ['en', 'example.com', '<a href="/services">Services</a><a href="/privacy">Privacy</a><a href="/our-team">Our team</a><a href="/get-in-touch">Get in touch</a>', ['/get-in-touch', '/our-team', '/privacy']],
];

describe.each(HOMES)('a %s site', (language, domain, nav, [contact, about, legal]) => {
  const home = readHtml(`<!doctype html><html lang="${language}"><head><title>Home</title></head><body><nav>${nav}</nav><p>Willkommen, bienvenue, welcome.</p></body></html>`);
  const base = `https://${domain}/`;
  const site = (over: Partial<PagePlan>): PagePlan => plan({ domain, base, visited: [base], lang: home.lang, ...over });

  it('declares its language on the home page', () => {
    expect(home.lang).toBe(language);
    expect(siteLanguage(home.lang, domain)).toBe(language);
  });

  it('visits its contact, about and legal pages in that order, and not the service page', () => {
    const linked = [contact, about, legal];
    const firstGuess = GUESSED_PATHS[language].find((p) => !linked.includes(p)) ?? '';
    expect(selectPages(site({ links: home.links }))).toEqual([...linked, firstGuess].map((p) => `${base}${p.slice(1)}`));
  });

  it('guesses the paths of its language when the home links nothing and the sitemap gave nothing', () => {
    expect(selectPages(site({}))).toEqual(GUESSED_PATHS[language].slice(0, 4).map((p) => `${base}${p.slice(1)}`));
  });
});

describe('siteLanguage', () => {
  it.each([
    ['de-AT', 'firma.at', 'de'],
    ['pt-BR', 'empresa.com.br', 'pt'],
    [null, 'firma.de', 'de'],
    [null, 'empresa.mx', 'es'],
    [null, 'shop.co.uk', 'en'],
    ['', 'boulangerie.fr', 'fr'],
    ['ja', 'example.com', 'it'],
    [null, 'example.com', 'it'],
    [null, 'bakkerij.be', 'it'],
    [null, 'idraulico.it', 'it'],
  ])('lang %s on %s is %s', (lang, domain, expected) => {
    expect(siteLanguage(lang, domain)).toBe(expected);
  });

  it('a declared language wins over the domain ending', () => {
    expect(siteLanguage('en', 'idraulico.it')).toBe('en');
    expect(siteLanguage('it-IT', 'ristorante.de')).toBe('it');
  });
});

describe('parseSitemap', () => {
  it('reads a urlset, CDATA and entities included', () => {
    expect(
      parseSitemap('<urlset><url><loc> https://x.it/a </loc></url><url><loc><![CDATA[https://x.it/b?c=1&amp;d=2]]></loc></url><url><loc>/rel</loc></url></urlset>'),
    ).toEqual({ kind: 'urlset', pages: ['https://x.it/a', 'https://x.it/b?c=1&d=2'] });
  });
  it('reads an index', () => {
    expect(parseSitemap('<?xml version="1.0"?><sitemapindex xmlns="x"><sitemap><loc>https://x.it/page-sitemap.xml</loc></sitemap></sitemapindex>')).toEqual({
      kind: 'index',
      sitemaps: ['https://x.it/page-sitemap.xml'],
    });
  });
  it('opens page sitemaps first and skips posts, products and taxonomies', () => {
    expect(
      pickChildSitemaps(
        ['https://x.it/post-sitemap.xml', 'https://x.it/product-sitemap.xml', 'https://x.it/category-sitemap.xml', 'https://x.it/sitemap-misc.xml', 'https://x.it/page-sitemap.xml'],
        2,
      ),
    ).toEqual(['https://x.it/page-sitemap.xml', 'https://x.it/sitemap-misc.xml']);
  });
});
