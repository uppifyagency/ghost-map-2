import type { EmailContact } from '../contract/model';
import { isPecDomain } from './emailRules';

const ROLE = /^(info|contact|contacts|contatti|contatto|commerciale|amministrazione|ufficio|vendite|sales|segreteria|support|assistenza|ordini|booking|prenotazioni|reception|office|hello|marketing|admin|staff|team|customer|servizio|service|clienti|hr|fatture|fatturazione|acquisti|posta|mail)(?:$|[._+-])/;

export function classifyEmail(address: string): EmailContact['kind'] {
  const [local = '', domain = ''] = address.toLowerCase().split('@');
  if (isPecDomain(domain)) return 'pec';
  if (ROLE.test(local)) return 'generic';
  return /^[a-z]{1,30}[._-][a-z]{2,30}$/.test(local) ? 'likely_personal' : 'uncertain';
}

/** Keep only the page location. Redirects can add credentials, tokens or fragments. */
export function sourceUrl(raw: string): string | null {
  if (raw.length > 4096) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const clean = url.origin + url.pathname;
    return clean.length <= 4096 ? clean : null;
  } catch {
    return null;
  }
}

/** Project metadata onto exactly the addresses retained by the caller, including legacy rows. */
export function contactsFor(
  emails: readonly string[], pec: readonly string[], sources: ReadonlyMap<string, string | null>,
): EmailContact[] {
  const certified = new Set(pec);
  return [...new Set([...emails, ...pec])].map((address) => ({
    address,
    kind: certified.has(address) ? 'pec' : classifyEmail(address),
    sourceUrl: sources.get(address) ?? null,
  }));
}
