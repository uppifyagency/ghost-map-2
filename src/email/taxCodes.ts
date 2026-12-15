// Italian partita IVA and codice fiscale in page text.
// Ported from Ghost Map Pro lib/partitaIva.js, lib/sanitize.js and offscreen/parser.js.

/** Checksum of an 11-digit partita IVA. Rejects all-same-digit sentinels. */
export function isValidPartitaIva(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const d = digits.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? d : d * 2 > 9 ? d * 2 - 9 : d * 2;
  }
  return (10 - (sum % 10)) % 10 === digits.charCodeAt(10) - 48;
}

// Label-anchored patterns first. Every gap is bounded: an unbounded pair of
// adjacent [:\s]* backtracked quadratically on "P.IVA" plus 100k spaces.
const STRICT: readonly RegExp[] = [
  /(?:P\.?\s*IVA|Partita\s*IVA|VAT(?:\s*(?:IT|Number))?)[:\s]{0,20}(?:IT)?[:\s]{0,20}(\d{11})\b/gi,
  /\bIT[:\s]{0,20}(\d{11})\b/g,
  /(?:Numero\s*IVA|N\.?\s*IVA)[:\s]{0,20}(\d{11})\b/gi,
  /\bPI[:\s]{1,20}(\d{11})\b/gi,
];
// Composite labels ("P.IVA/C.F. NNN", "Cod.Fisc./Part.IVA/R.I. di Modena NNN"): up to
// 30 non-digit characters on the same line, then the digits. Only trusted through the checksum.
const COMPOSITE = /(?:P\.?\s*IVA|Part(?:ita)?\.?\s*IVA|Cod(?:ice)?\.?\s*Fisc(?:ale)?|C\.?\s*F\.?)[^\d\r\n]{0,30}?(\d{11})\b/gi;

/** The first checksum-valid partita IVA, strict labels before composite ones. */
export function extractPartitaIva(text: string): string | null {
  const collapsed = text.replace(/[^\S\r\n]{2,}/g, ' ');
  for (const pattern of [...STRICT, COMPOSITE]) {
    for (const m of collapsed.matchAll(pattern)) {
      const candidate = m[1];
      if (candidate !== undefined && isValidPartitaIva(candidate)) return candidate;
    }
  }
  return null;
}

const CODICE_FISCALE = /(?:C\.?\s*F\.?|Codice\s*Fiscale|Fiscal\s*Code)[:\s]{0,20}([A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z])\b/i;

/** A personal codice fiscale (16 characters) after its label, upper-cased. */
export function extractCodiceFiscale(text: string): string | null {
  return CODICE_FISCALE.exec(text.toUpperCase())?.[1] ?? null;
}
