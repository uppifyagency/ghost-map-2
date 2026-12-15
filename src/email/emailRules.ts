// Which addresses a page yields, and in what order they are worth keeping.
// Ported from Ghost Map Pro lib/emailRules.js and the lists in lib/config.js.

const BLACKLIST: readonly string[] = [
  'example.com', 'example.co', 'test.com', 'test.co',
  'domain.com', 'domain.co', 'email.com', 'email.co',
  'mysite.com', 'mysite.co', 'placeholder.com', 'placeholder.co',
  'yoursite.com', 'yoursite.co', 'sample.com', 'sample.co',
  'yourdomain.com', 'yourdomain.co',
  'esempio.it', 'esempio.co', 'esempio.com',
  'ilmiosito.it', 'ilmiosito.com', 'ilmiosito.co',
  'tuosito.it', 'tuosito.com', 'tuosito.co',
  'tuodominio.it', 'tuodominio.com', 'tuodominio.co',
  'miosito.it', 'miosito.com', 'miosito.co',
  'wixpress.com', 'wixpress.co',
  'wix.com', 'wix.co', 'editorx.com',
  'sentry.io', 'google.com', 'cloudflare.com',
  'amazonaws.com', 'googleusercontent.com',
  'jotform.com', 'mailchimp.com', 'hubspot.com',
  'sendgrid.net', 'mailgun.org', 'sparkpostmail.com',
  'yourcompany.com', 'yourcompany.co', 'yourcompany.it',
  'inspiro.com',
  'leggimenu.it', 'leggimenu.com', 'leggimenu.co',
  'bookta.it', 'bookta.com', 'bookta.co',
  'superagenda.it', 'superagenda.com', 'superagenda.co',
];

const VALID_TLDS: readonly string[] = [
  'info', 'name', 'mobi', 'asia', 'jobs', 'tech', 'shop', 'site', 'online', 'store',
  'com', 'org', 'net', 'edu', 'gov', 'mil', 'biz', 'pro', 'app', 'dev',
  'it', 'uk', 'de', 'fr', 'es', 'nl', 'ch', 'at', 'be', 'eu', 'us', 'ca',
  'io', 'co', 'me', 'tv', 'tel',
];

const FREE_PROVIDERS: ReadonlySet<string> = new Set([
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com',
  'aol.com', 'icloud.com', 'mail.com', 'protonmail.com',
  'live.com', 'msn.com', 'yandex.com', 'gmx.com',
  'zoho.com', 'tutanota.com',
  'libero.it', 'virgilio.it', 'alice.it', 'tiscali.it', 'tin.it',
  'hotmail.it', 'yahoo.it', 'live.it', 'outlook.it', 'fastwebnet.it',
  'inwind.it', 'iol.it',
]);

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
// Text over-capture after the TLD ("gmail.comContattaci"). Longest TLDs first so .com is not cut to .co.
const OVER_CAPTURE =
  /^(.+@[a-zA-Z0-9.-]+\.(?:info|name|mobi|tech|shop|site|online|store|com|org|net|edu|gov|biz|pro|app|dev|it|de|fr|es|nl|ch|at|be|uk|eu|us|ca|io|co|me|tv))(?:[^a-zA-Z].*)?$/i;

/** Decode a Cloudflare email-protection payload: byte 0 is the XOR key. '' for malformed input. */
export function decodeCloudflareHex(hex: string): string {
  if (hex.length < 4 || hex.length % 2 !== 0 || hex.length > 512) return '';
  if (!/^[0-9a-fA-F]+$/.test(hex)) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out.includes('@') && out.length <= 254 ? out : '';
}

/** Strip a codice fiscale (16 chars) or partita IVA (11 digits) that text concatenation fused into the local part. */
export function stripIdentifierPrefix(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return email;
  const local = email.slice(0, at);
  const rest = email.slice(at);
  if (/^[A-Za-z]{6}\d{2}[A-Za-z]\d{2}[A-Za-z]\d{3}[A-Za-z]/.test(local) && local.length > 16) return local.slice(16) + rest;
  if (/^\d{11}/.test(local) && local.length > 11) return local.slice(11) + rest;
  return email;
}

/** Cut garbage glued to a TLD ("hotmail.comwww.x.com" becomes "hotmail.com"). An exact known TLD label keeps the domain whole. */
export function cleanTLD(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return email;
  const [local = '', domain = ''] = parts;
  const segments = domain.split('.');
  if (segments.length < 2) return email;
  for (let i = 1; i < segments.length; i++) {
    const segment = (segments[i] ?? '').toLowerCase();
    if (VALID_TLDS.includes(segment)) return email;
    for (const tld of VALID_TLDS) {
      if (segment.startsWith(tld) && segment.length > tld.length) {
        const kept = segments.slice(0, i + 1);
        kept[i] = tld;
        return `${local}@${kept.join('.')}`;
      }
    }
  }
  return email;
}

export const isBlacklistedDomain = (domain: string): boolean =>
  BLACKLIST.some((d) => domain === d || domain.endsWith('.' + d));

export type EmailSources = {
  /** Visible text, with links padded so their label does not fuse with neighbouring text. */
  readonly text: string;
  /** Raw href values of mailto: links. */
  readonly mailto: readonly string[];
  /** Cloudflare email-protection hex payloads. */
  readonly cfemail: readonly string[];
  /** Attribute values that hold an `@` (see HtmlFacts.attrs). */
  readonly attrs?: readonly string[];
  /** Inline scripts with escapes and string joins undone (see HtmlFacts.scripts). */
  readonly scripts?: readonly string[];
};

/** Cleaned, deduplicated, lower-case addresses found in a page's sources, in page order. */
export function extractEmails({ text, mailto, cfemail, attrs = [], scripts = [] }: EmailSources): string[] {
  // A mailto recipient is exact: it skips the TLD trimming that undoes text over-capture.
  const recipients = new Set<string>();
  for (const href of mailto) {
    const to = href.replace(/^mailto:/i, '').split('?')[0] ?? '';
    for (const email of to.match(EMAIL_RE) ?? []) recipients.add(email.toLowerCase());
  }

  let haystack = text
    .replace(/\s*\[at\]\s*/gi, '@')
    .replace(/\s*\(at\)\s*/gi, '@')
    .replace(/\s*\[dot\]\s*/gi, '.')
    .replace(/\s*\(dot\)\s*/gi, '.');
  for (const hex of cfemail) {
    const decoded = decodeCloudflareHex(hex);
    if (decoded) haystack += ' ' + decoded;
  }
  // After the text, so an address the page shows keeps its place in front.
  for (const value of attrs) haystack += ' ' + value;
  for (const value of scripts) haystack += ' ' + value;

  const emails = new Set<string>();
  for (const raw of [...(haystack.match(EMAIL_RE) ?? []), ...recipients]) {
    let clean = raw.toLowerCase().trim();
    const isRecipient = recipients.has(clean);
    // The identifier strip runs before the phone cleanup, which only removes leading digits.
    clean = stripIdentifierPrefix(clean)
      .replace(/^u003[ce]/i, '')
      .replace(/^%20/, '')
      .replace(/^[\d.-]{1,15}(?=[a-zA-Z])/, '')
      .replace(/^(information|informazioni|italia|italy)(?=[a-z])/i, '')
      .replace(/^\.+/, '');
    if (!isRecipient) {
      const trimmed = OVER_CAPTURE.exec(clean)?.[1];
      if (trimmed !== undefined) clean = trimmed;
      clean = cleanTLD(clean);
    }
    if (/\.(png|jpe?g|gif|webp|svg)$/.test(clean)) continue;
    const [local = '', domain = ''] = clean.split('@');
    if (local.length <= 1 || /^\d+$/.test(local)) continue;
    if (domain.startsWith('www.')) continue;
    if (clean.includes('@') && !isBlacklistedDomain(domain)) emails.add(clean);
  }
  return [...emails];
}

const ROLE_LOCAL = /^(info|commerciale|amministrazione|ufficio|contatti|sales)(?:$|[._+-])/;
const DROPPED_LOCAL = /^(noreply|no-reply|privacy|dpo|postmaster)(?:$|[._+-])/;
const PEC_LABELS: ReadonlySet<string> = new Set(['pec', 'arubapec', 'registerpec', 'gigapec', 'legalmail', 'postacert', 'postecert']);

export const isPecDomain = (domain: string): boolean => domain.split('.').some((label) => PEC_LABELS.has(label));

const onSite = (domain: string, site: string): boolean => site !== '' && (domain === site || domain.endsWith('.' + site));

/**
 * Order addresses for export: the site's domain first, then role addresses, then
 * free providers, then the rest; original order breaks ties. No-reply and privacy
 * addresses are dropped. PEC addresses come back apart: they take no ordinary mail.
 */
export function rankEmails(list: readonly string[], siteDomain: string): { emails: string[]; pec: string[] } {
  const site = siteDomain.toLowerCase().replace(/^www\./, '');
  const pec: string[] = [];
  const ranked: { email: string; rank: number }[] = [];
  for (const email of list) {
    const [local = '', domain = ''] = email.toLowerCase().split('@');
    if (DROPPED_LOCAL.test(local)) continue;
    if (isPecDomain(domain)) {
      pec.push(email);
      continue;
    }
    const role = ROLE_LOCAL.test(local);
    const rank = onSite(domain, site) ? (role ? 0 : 1) : role ? 2 : FREE_PROVIDERS.has(domain) ? 3 : 4;
    ranked.push({ email, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return { emails: ranked.map((r) => r.email), pec };
}

/** An address worth stopping the visit for: an ordinary mailbox on the site's own domain. */
export function isOwnDomainAddress(email: string, siteDomain: string): boolean {
  const { emails } = rankEmails([email], siteDomain);
  const domain = email.toLowerCase().split('@')[1] ?? '';
  return emails.length === 1 && onSite(domain, siteDomain.toLowerCase().replace(/^www\./, ''));
}
