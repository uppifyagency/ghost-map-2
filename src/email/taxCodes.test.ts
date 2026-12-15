// Ported from Ghost Map Pro tests/run-piva-composite-label-node.mjs, run-piva-redos-timing-node.mjs and r15-piva-validation.test.js.
import { describe, expect, it } from 'vitest';
import { extractCodiceFiscale, extractPartitaIva, isValidPartitaIva } from './taxCodes';

describe('extractPartitaIva', () => {
  it.each([
    ['"P.IVA/C.F. NNN"', 'Salerno | REA SA 000123 | P.IVA/C.F. 00000010009 Designed by', '00000010009'],
    ['"Cod.Fisc./Part.IVA/R.I. di Modena NNN"', 'Cod.Fisc./Part.IVA/R.I. di Modena 00000020008', '00000020008'],
    ['"P.IVA e C.F.: NNN"', 'Sede legale. P.IVA e C.F.: 00000030007. Tutti i diritti', '00000030007'],
    ['company "Codice Fiscale NNN"', 'Codice Fiscale 00000020008', '00000020008'],
    ['"P.IVA IT" prefix', 'Impresa Demo P.IVA IT00000040006 di Esempio', '00000040006'],
    ['"Partita IVA: NNN"', 'Partita IVA: 00000050005', '00000050005'],
    ['"PI NNN"', 'PI 00000060004', '00000060004'],
    ['"VAT IT" + 11 digits', 'VAT IT00000060004', '00000060004'],
    ['strict before composite', 'P.IVA 00000040006 - C.F. 00000020008', '00000040006'],
    ['label and digits in separate indented elements', `P.IVA${' '.repeat(80)}\n${' '.repeat(60)}00000010009`, '00000010009'],
  ])('%s', (_label, text, expected) => {
    expect(extractPartitaIva(text)).toBe(expected);
  });

  it.each([
    ['REA and share capital', 'REA SA 000123 - capitale sociale 10000 euro'],
    ['phone numbers without a label', 'Chiamaci al 02 1234567 oppure 333 1234567'],
    ['checksum-invalid after a composite label', 'P.IVA/C.F. 12345678901 Designed by'],
    ['all-same-digit sentinel', 'P.IVA: 11111111111'],
    ['a personal C.F. is not a partita IVA', 'C.F. TSTZZZ90A03Z000X'],
    ['prose', 'Azienda leader dal 1994 nel settore serramenti'],
    ['empty', ''],
  ])('finds nothing in %s', (_label, text) => {
    expect(extractPartitaIva(text)).toBeNull();
  });

  it('stays fast on a label followed by a long run of spaces', () => {
    const t0 = performance.now();
    extractPartitaIva('P.IVA' + ' '.repeat(100_000) + 'x');
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('isValidPartitaIva', () => {
  it.each(['00000010009', '00000030007', '00000020008', '12345678903'])('accepts %s', (p) => {
    expect(isValidPartitaIva(p)).toBe(true);
  });
  it.each(['12345678901', '00000000000', '11111111111', '1234567890', 'IT12345678903', '1234567890a'])('rejects %s', (p) => {
    expect(isValidPartitaIva(p)).toBe(false);
  });
});

describe('extractCodiceFiscale', () => {
  it('reads a personal codice fiscale after its label', () => {
    expect(extractCodiceFiscale('Avv. Mario Rossi – C.F. tstzzz90a04z000x – P.IVA 00000030007')).toBe('TSTZZZ90A04Z000X');
    expect(extractCodiceFiscale('Codice Fiscale: TSTZZZ90A03Z000X')).toBe('TSTZZZ90A03Z000X');
  });
  it('ignores an 11-digit company code and unlabelled codes', () => {
    expect(extractCodiceFiscale('C.F. 00000020008')).toBeNull();
    expect(extractCodiceFiscale('TSTZZZ90A03Z000X')).toBeNull();
  });
});
