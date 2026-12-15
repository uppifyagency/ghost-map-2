import { hostWithoutWww } from '../email/url';

export function siteDomain(website: string | null | undefined): string | null {
  if (!website?.trim()) return null;
  try {
    const url = new URL(website.includes('://') ? website : 'https://' + website);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return hostWithoutWww(url.hostname.replace(/\.$/, ''));
  } catch {
    return null;
  }
}

export function sameSite(a: string | null, b: string): boolean {
  const domain = siteDomain(a);
  return a === b || (domain !== null && domain === siteDomain(b));
}
