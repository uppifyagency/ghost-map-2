import { describe, expect, it } from 'vitest';
import { readPage } from './extract';
import { readHtml } from './html';

describe('readHtml', () => {
  it('reads text like textContent, without tags and comments, entities decoded', () => {
    const { text } = readHtml('<p>Bar&nbsp;Centrale &amp; Caff&egrave;</p><!-- info@hidden.it --><p>Tel&#58; 06 123</p>');
    expect(text.replace(/\s+/g, ' ').trim()).toBe('Bar Centrale & Caff&egrave; Tel: 06 123');
  });

  it('keeps an address split by inline elements whole, and separates block elements', () => {
    expect(readHtml('<p><span>info</span>@<b>negozio.it</b></p>').text).toContain('info@negozio.it');
    expect(readHtml('<div>Mario</div><div>info@x.it</div>').text.replace(/\s+/g, ' ')).toContain('Mario info@x.it');
  });

  it('pads links so a label does not fuse with the text around it', () => {
    expect(readHtml('Scrivi<a href="mailto:a@b.it">a@b.it</a>oggi').text).toContain(' a@b.it ');
  });

  it('collects mailto hrefs with entities decoded', () => {
    expect(readHtml('<a href="mailto:info&#64;bar.it?subject=Ciao">Scrivici</a><A HREF=\'MAILTO:x@y.it\'>x</A>').mailto).toEqual([
      'mailto:info@bar.it?subject=Ciao',
      'MAILTO:x@y.it',
    ]);
  });

  it('collects Cloudflare payloads from data-cfemail and protection links', () => {
    expect(
      readHtml('<a href="/cdn-cgi/l/email-protection#aabb"><span class="__cf_email__" data-cfemail="ccdd">[email&#160;protected]</span></a>').cfemail,
    ).toEqual(['aabb', 'ccdd']);
  });

  it('collects links with their text, and meta content', () => {
    const facts = readHtml('<meta name="description" content="P.IVA 00000010009"><a href="/contatti/"><span>Contatti</span> &amp; orari</a><a>no href</a>');
    expect(facts.links).toEqual([{ href: '/contatti/', text: 'Contatti & orari' }]);
    expect(facts.meta).toEqual(['P.IVA 00000010009']);
  });

  it('collects attribute values that hold an address, entities decoded, but no example from a form field', () => {
    const facts = readHtml(
      '<div data-contact="{&quot;email&quot;:&quot;mario.rossi@libero.it&quot;}" title="Scrivi a info@bar.it" class="a@b"></div>' +
        '<input type="email" placeholder="nome@email.it" value="tuo@indirizzo.it"><span data-cfemail="aabb"></span>' +
        '<meta name="author" content="studio@agenzia.it"><data value="ordini@bar.it"></data>',
    );
    expect(facts.attrs).toEqual(['{"email":"mario.rossi@libero.it"}', 'Scrivi a info@bar.it', 'studio@agenzia.it', 'ordini@bar.it']);
  });

  it('keeps script text, as textContent does, so JSON-LD addresses are read', () => {
    expect(readHtml('<script type="application/ld+json">{"email":"info@hotel.it"}</script>').text).toContain('info@hotel.it');
  });

  it('does not treat markup inside a script as tags', () => {
    const facts = readHtml('<script>var s = "<a href=\'mailto:fake@x.it\'>";</script><p>ok</p>');
    expect(facts.mailto).toEqual([]);
    expect(facts.text).toContain('ok');
  });

  it('survives unclosed tags, comments and stray brackets', () => {
    expect(readHtml('a < b <!-- never closed').text).toContain('a < b');
    expect(readHtml('<p>text <a href="/x"').text).toContain('text');
    expect(readHtml('<a href="/x">open').links).toEqual([{ href: '/x', text: 'open' }]);
  });

  it('stays linear on hostile input', () => {
    const hostile = '<a href="x">'.repeat(50_000) + '<!--'.repeat(50_000) + '<'.repeat(100_000);
    const t0 = performance.now();
    readHtml(hostile);
    expect(performance.now() - t0).toBeLessThan(1_000);
  });
});

describe('readPage', () => {
  it('finds an address a site keeps only in a data attribute, as JSON with entities', () => {
    const html = '<div data-widget="{&quot;tel&quot;:&quot;+39333&quot;,&quot;email&quot;:&quot;mario.rossi@libero.it&quot;}"></div><p>Idraulico a Modena</p>';
    expect(readPage(html, 'https://idraulico.it/').emails).toEqual(['mario.rossi@libero.it']);
  });

  it('does not take the example address of a form field for the business address', () => {
    const html = '<form><input type="email" placeholder="mario@azienda.it" value="nome@azienda.it"></form>';
    expect(readPage(html, 'https://idraulico.it/').emails).toEqual([]);
  });

  it('keeps an address the page shows in front of one found in an attribute', () => {
    const html = '<div title="Web agency: studio@agenzia.it"></div><p>Scrivi a info@idraulico.it</p>';
    expect(readPage(html, 'https://idraulico.it/').emails).toEqual(['info@idraulico.it', 'studio@agenzia.it']);
  });

  it('finds an address a script writes with unicode escapes', () => {
    const html = '<script>var m = "info\\u0040idraulico.it"; document.write(m);</script><p>Contatti</p>';
    expect(readPage(html, 'https://idraulico.it/').emails).toEqual(['info@idraulico.it']);
  });

  it('finds an address a script builds by joining strings', () => {
    const html = `<script>var a = 'info' + '@' + 'idraulico' + '.it'; el.href = 'mailto:' + a;</script>`;
    expect(readPage(html, 'https://idraulico.it/').emails).toEqual(['info@idraulico.it']);
  });

  it('finds an address escaped in an inline JSON block', () => {
    const html = '<script id="__NEXT_DATA__" type="application/json">{"email":"info\\u0040idraulico.it","web":"https:\\/\\/idraulico.it"}</script>';
    expect(readPage(html, 'https://idraulico.it/').emails).toEqual(['info@idraulico.it']);
  });
});

describe('contact attributes', () => {
  it('reads encoded settings and quoted > without interpreting markup', () => {
    const data = encodeURIComponent(JSON.stringify({ mail: 'info@unit.test' }));
    const html = '<div title="x > y" data-widget="' + data + '" data-other="team\\u0040unit\\u002etest"></div>';
    expect(readPage(html, 'https://unit.test/').emails).toEqual(['info@unit.test', 'team@unit.test']);
  });

  it('ignores examples, malformed encoding, oversized values and markup in other attributes', () => {
    const html = '<input data-mail="field@unit.test" title="title@unit.test">' +
      '<div data-placeholder="sample@unit.test" data-bad="%ZZbad%40unit.test" onclick="x > hidden@unit.test">' +
      '<span data-state="' + 'x'.repeat(70_000) + ' over@unit.test"></span><!-- hidden@unit.test -->' +
      '<div data-mail="unterminated@unit.test>';
    expect(readPage(html, 'https://unit.test/').emails).toEqual([]);
  });
});
