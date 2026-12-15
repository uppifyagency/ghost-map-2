// Export-time email rules, ported from Ghost Map Pro (lib/exportSanitize.js,
// lib/emailRules.js, CONFIG.extraction.email in lib/config.js).
import { startsLikeFormula } from './cells';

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
  'sentry-next.wixpress.com', 'sentry-next.wixpress.co',
  'sentry.wixpress.com', 'sentry.wixpress.co',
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

const FREE_PROVIDERS: ReadonlySet<string> = new Set([
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com',
  'aol.com', 'icloud.com', 'mail.com', 'protonmail.com',
  'live.com', 'msn.com', 'yandex.com', 'gmx.com',
  'zoho.com', 'tutanota.com',
  'libero.it', 'virgilio.it', 'alice.it', 'tiscali.it', 'tin.it',
  'hotmail.it', 'yahoo.it', 'live.it', 'outlook.it', 'fastwebnet.it',
  'inwind.it', 'iol.it',
]);

const ROLE_LOCAL = /^(info|commerciale|amministrazione|ufficio|contatti|sales)(?:$|[._+-])/;
const DROPPED_LOCAL = /^(noreply|no-reply|privacy|dpo|postmaster)(?:$|[._+-])/;
const PEC_LABELS: ReadonlySet<string> = new Set(['pec', 'arubapec', 'registerpec', 'gigapec', 'legalmail', 'postacert', 'postecert']);

/** Suffix match: `mail.wix.com` is blocked, `negoziowix.com` is not. */
export const isBlacklistedDomain = (domain: string): boolean =>
  BLACKLIST.some((d) => domain === d || domain.endsWith(`.${d}`));

const isPec = (domain: string): boolean => domain.split('.').some((label) => PEC_LABELS.has(label));

/** Stored addresses, one per entry, also split on `,` and `;` as the old string field was. */
export const splitRaw = (list: readonly string[] | null): string[] =>
  (list ?? []).flatMap((e) => e.split(/[,;]/)).map((e) => e.trim()).filter((e) => e.includes('@'));

/** Site domain first, then role addresses, free providers, the rest. No-reply addresses dropped, PEC apart. */
export function rankEmails(list: readonly string[], websiteDomain: string): { emails: string[]; pec: string[] } {
  const site = websiteDomain.toLowerCase().replace(/^www\./, '');
  const pec: string[] = [];
  const ranked: { email: string; rank: number }[] = [];
  for (const email of list) {
    const [local = '', domain = ''] = email.toLowerCase().split('@');
    if (DROPPED_LOCAL.test(local)) continue;
    if (isPec(domain)) {
      pec.push(email);
      continue;
    }
    const onSite = site !== '' && (domain === site || domain.endsWith(`.${site}`));
    const role = ROLE_LOCAL.test(local);
    const rank = onSite ? (role ? 0 : 1) : role ? 2 : FREE_PROVIDERS.has(domain) ? 3 : 4;
    ranked.push({ email, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return { emails: ranked.map((r) => r.email), pec };
}

/** The old cleanEmailsForCsv test for one ordinary address. */
export function isUsableAddress(email: string): boolean {
  const clean = email.toLowerCase().trim();
  if (!clean.includes('@')) return false;
  const [local, domain] = clean.split('@');
  if (!local || !domain) return false;
  if (isBlacklistedDomain(domain)) return false;
  if (local.length >= 20 && /^[a-f0-9]+$/.test(local)) return false;
  if (local.length < 2) return false;
  return clean !== 'user@domain.com' && clean !== 'abc@xxx.com';
}

/** Lowercase, first occurrence kept, and no address a spreadsheet would run as a formula. */
export function finalize(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const e of list) {
    const lower = e.trim().toLowerCase();
    if (lower && !startsLikeFormula(lower)) out.add(lower);
  }
  return [...out];
}
