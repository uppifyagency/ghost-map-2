// Ported from Ghost Map Pro tests/run-email-rules-node.mjs and tests/run-email-rank-node.mjs.
import { describe, expect, it } from 'vitest';
import { cleanTLD, decodeCloudflareHex, extractEmails, isBlacklistedDomain, isOwnDomainAddress, rankEmails, stripIdentifierPrefix } from './emailRules';

const from = (s: { text?: string; mailto?: string[]; cfemail?: string[] }): string[] =>
  extractEmails({ text: s.text ?? '', mailto: s.mailto ?? [], cfemail: s.cfemail ?? [] });

describe('extractEmails: sources', () => {
  it.each([
    ['text, lower-cased', { text: 'Scrivi a INFO@Studio.IT oggi' }, ['info@studio.it']],
    ['mailto with query', { mailto: ['mailto:prenota@hotel.it?subject=x'] }, ['prenota@hotel.it']],
    ['mailto scheme in any case', { mailto: ['MAILTO:Sales@Firm.com'] }, ['sales@firm.com']],
    ['mailto with two recipients', { mailto: ['mailto:a.rossi@firm.it,b.verdi@firm.it'] }, ['a.rossi@firm.it', 'b.verdi@firm.it']],
    ['a mailto recipient skips TLD trimming', { text: ' contatti@box.com.example ', mailto: ['mailto:contatti@box.com.example'] }, ['contatti@box.com.example']],
    ['the same text without mailto is trimmed', { text: ' contatti@box.com.example ' }, ['contatti@box.com']],
    ['url-encoded mailto is not decoded', { mailto: ['mailto:info%40caffe.it'] }, []],
    ['cfemail decoded', { cfemail: ['422b2c242d02212324276f2023306c2b36'] }, ['info@cafe-bar.it']],
    ['malformed cfemail ignored', { cfemail: ['zz12', 'abc', ''] }, []],
    ['[at] [dot] deobfuscated', { text: 'mario [at] negozio [dot] it, luca (at) bar (dot) com' }, ['mario@negozio.it', 'luca@bar.com']],
    ['duplicates across sources collapse', { text: 'Info@Dup.it', mailto: ['mailto:info@dup.it'] }, ['info@dup.it']],
    [
      'text order kept, recipients deduplicated',
      { text: ' Contact  Also reach us at info@company.com Personal: test.user@gmail.com', mailto: ['mailto:info@company.com'] },
      ['info@company.com', 'test.user@gmail.com'],
    ],
    ['no TLD, no email', { text: 'not.an.email@com' }, []],
    ['no sources', {}, []],
  ])('%s', (_label, sources, expected) => {
    expect(from(sources)).toEqual(expected);
  });
});

describe('extractEmails: what is discarded', () => {
  it.each([
    ['image names', 'logo@2x.png icon@3x.jpg banner@2x.gif hero@2x.webp', []],
    ['placeholder domains', 'you@example.com user@domain.com test@test.com', []],
    ['blacklist matches subdomains by suffix only', 'a1@sub.example.com ok@negoziowix.com', ['ok@negoziowix.com']],
    ['single-char and numeric local parts', 'a@b.it 12345@num.it', []],
    ['www. domain', 'info@www.sito.it', []],
    ['PEC is kept', 'studiolegale@pec.it', ['studiolegale@pec.it']],
  ])('%s', (_label, text, expected) => {
    expect(from({ text })).toEqual(expected);
  });
});

describe('extractEmails: prefix and suffix cleanup', () => {
  it.each([
    ['phone prefix', '02-00000001info@ristorante.it', ['info@ristorante.it']],
    ['digits-only phone prefix', 'Call us: 3011683info@valid-business.com', ['info@valid-business.com']],
    ['P.IVA prefix', '12345678901info@ditta.it', ['info@ditta.it']],
    ['CF prefix', 'TSTZZZ90A02Z000Xinfo@studio.it', ['info@studio.it']],
    ['escaped > prefix', 'u003einfo@shop.it', ['info@shop.it']],
    ['%20 prefix', '%20hello@bar.it', ['hello@bar.it']],
    ['label prefix', 'informazioniinfo@ente.it', ['info@ente.it']],
    ['word glued after TLD', 'info@gmail.comContattaci', ['info@gmail.com']],
    ['URL glued after TLD', 'agenzia@hotmail.comwww.agenzia-esempio.com', ['agenzia@hotmail.com']],
    ['subdomain chain kept', 'info@app.dev.example.org', ['info@app.dev.example.org']],
  ])('%s', (_label, text, expected) => {
    expect(from({ text })).toEqual(expected);
  });

  it('stays linear on a long candidate', () => {
    const long = 'a1@' + 'b.c'.repeat(2000) + '.com.tatsu';
    const t0 = performance.now();
    from({ text: `${long} ${long}` });
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('stripIdentifierPrefix', () => {
  it.each([
    ['TSTXXX90A01Z000Xinfo@studio-esempio.it', 'info@studio-esempio.it'],
    ['tstxxx90a01z000xinfo@studio-esempio.it', 'info@studio-esempio.it'],
    ['TSTYYY91A02Z000X@x.it', 'TSTYYY91A02Z000X@x.it'],
    ['TSTYYY91A02Z000Xamministrazione@ufficio-esempio.it', 'amministrazione@ufficio-esempio.it'],
    ['01234567890info@example.it', 'info@example.it'],
    ['01234567890@example.it', '01234567890@example.it'],
    ['33912345678info@example.com', 'info@example.com'],
    ['12345678info@example.com', '12345678info@example.com'],
    ['abc123xyz789info@example.com', 'abc123xyz789info@example.com'],
    ['mario.rossi@studio.it', 'mario.rossi@studio.it'],
    ['TSTXXX90A01Z000X', 'TSTXXX90A01Z000X'],
    ['@example.com', '@example.com'],
  ])('%s', (input, expected) => {
    expect(stripIdentifierPrefix(input)).toBe(expected);
  });
});

describe('cleanTLD', () => {
  it.each([
    ['info@app.dev.example.com', 'info@app.dev.example.com'],
    ['foo@webmail.pro.brand.it', 'foo@webmail.pro.brand.it'],
    ['admin@info.shop.brand.com', 'admin@info.shop.brand.com'],
    ['hr@info.shop.example.unknown', 'hr@info.shop.example.unknown'],
    ['esempio@hotmail.comwww.agenziaesempio.com', 'esempio@hotmail.com'],
    ['marco@site.itwww.site.it', 'marco@site.it'],
    ['info@dove.itp.iva', 'info@dove.it'],
    ['info@domain.com.tatsu', 'info@domain.com.tatsu'],
    ['foo@bar.com', 'foo@bar.com'],
    ['foo@bar', 'foo@bar'],
  ])('%s', (input, expected) => {
    expect(cleanTLD(input)).toBe(expected);
  });
});

describe('decodeCloudflareHex', () => {
  it.each([
    ['422b2c242d02273a232f322e276c212d2f', 'info@example.com'],
    ['7f1c10110b1e1c0b3f1e1c121a511610', 'contact@acme.io'],
    ['0169646d6d6e2a7564727541656e6c2f6474', 'hello+test@dom.eu'],
    ['422B2C242D02273A232F322E276C212D2F', 'info@example.com'],
  ])('%s', (hex, expected) => {
    expect(decodeCloudflareHex(hex)).toBe(expected);
  });

  it.each([['', ''], ['aaa', ''], ['zzzz', ''], ['aa'.repeat(257), ''], ['414040404040', ''], ['aa', '']])('rejects %s', (hex) => {
    expect(decodeCloudflareHex(hex)).toBe('');
  });
});

describe('isBlacklistedDomain', () => {
  it('matches an entry and its subdomains, not a domain containing it', () => {
    expect(isBlacklistedDomain('example.com')).toBe(true);
    expect(isBlacklistedDomain('mail.example.com')).toBe(true);
    expect(isBlacklistedDomain('negoziowix.com')).toBe(false);
  });
});

describe('rankEmails', () => {
  it('orders site, role, free, rest', () => {
    expect(rankEmails(['zeta@altro.it', 'luca@libero.it', 'mario@gmail.com', 'commerciale@fornitore.it', 'anna@x.it'], 'x.it')).toEqual({
      emails: ['anna@x.it', 'commerciale@fornitore.it', 'luca@libero.it', 'mario@gmail.com', 'zeta@altro.it'],
      pec: [],
    });
  });
  it('puts a role address before a person inside the site domain', () => {
    expect(rankEmails(['mario@x.it', 'amministrazione@x.it'], 'x.it').emails).toEqual(['amministrazione@x.it', 'mario@x.it']);
  });
  it('counts a subdomain of the site as the site', () => {
    expect(rankEmails(['a@gmail.com', 'b@mail.x.it'], 'www.x.it').emails).toEqual(['b@mail.x.it', 'a@gmail.com']);
  });
  it('drops no-reply and privacy addresses', () => {
    expect(rankEmails(['no-reply@x.it', 'privacy@x.it', 'dpo@x.it', 'postmaster@x.it', 'NoReply@y.it', 'info@x.it'], 'x.it').emails).toEqual(['info@x.it']);
  });
  it('moves PEC providers apart', () => {
    expect(rankEmails(['a@pec.aruba.it', 'b@legalmail.it', 'c@postacert.it', 'd@arubapec.it', 'e@cert.legalmail.it', 'f@spec.it'], '').pec).toEqual([
      'a@pec.aruba.it',
      'b@legalmail.it',
      'c@postacert.it',
      'd@arubapec.it',
      'e@cert.legalmail.it',
    ]);
  });
  it('ranks role, free, rest without a site domain', () => {
    expect(rankEmails(['zeta@altro.it', 'mario@gmail.com', 'info@altro.it'], '').emails).toEqual(['info@altro.it', 'mario@gmail.com', 'zeta@altro.it']);
  });
  it('keeps the original spelling', () => {
    expect(rankEmails(['Bob@Hostile.example', 'a@x.com'], 'hostile.example').emails).toEqual(['Bob@Hostile.example', 'a@x.com']);
  });
});

describe('isOwnDomainAddress', () => {
  it.each([
    ['info@x.it', 'x.it', true],
    ['mario@shop.x.it', 'www.x.it', true],
    ['x@gmail.com', 'x.it', false],
    ['privacy@x.it', 'x.it', false],
    ['studio@pec.x.it', 'x.it', false],
    ['info@notx.it', 'x.it', false],
  ])('%s on %s is %s', (email, site, expected) => {
    expect(isOwnDomainAddress(email, site)).toBe(expected);
  });
});
