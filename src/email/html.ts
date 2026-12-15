// Read what the email rules need from an HTML string, without a DOM: a service
// worker has no DOMParser. One linear pass with indexOf, no backtracking regex
// over the whole page, so a hostile page cannot stall the worker.

export type Link = { readonly href: string; readonly text: string };

export type HtmlFacts = {
  /** Text content, like `body.textContent`, with a space at every block and link boundary. */
  readonly text: string;
  /** Raw href values of mailto: links, entities decoded. */
  readonly mailto: readonly string[];
  /** Cloudflare email-protection payloads, from `data-cfemail` and `/cdn-cgi/l/email-protection#` links. */
  readonly cfemail: readonly string[];
  /** Every `<a href>` with its text, href as written (relative or absolute). */
  readonly links: readonly Link[];
  /** `content` of every `<meta>`. */
  readonly meta: readonly string[];
  /**
   * Attribute values that hold an `@`, entities decoded: `data-*`, `content`, `title`, and
   * `value` outside form fields. Some sites keep the address only there, for a script to show.
   * `placeholder` and the value of a form field show an example, not the business's address.
   */
  readonly attrs: readonly string[];
  /** Inline script bodies that hold an address once escapes and string joins are undone. */
  readonly scripts: readonly string[];
  /** `lang` of the first `<html>` tag, lower case, as written (`de`, `pt-br`). */
  readonly lang: string | null;
};

/** Pages larger than this are read up to the limit. */
export const MAX_HTML_CHARS = 3 * 1024 * 1024;

// Elements that do not break a word: "<span>info</span>@<b>x.it</b>" stays one address.
const INLINE = new Set(['span', 'b', 'strong', 'em', 'i', 'u', 'small', 'font', 'sup', 'sub', 'wbr', 'abbr', 'mark']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const FORM_FIELD = new Set(['input', 'textarea', 'select', 'option', 'button']);

function addressAttribute(tag: string, attr: string, value: string): string | null {
  if (FORM_FIELD.has(tag) || value.length > 65_536) return null;
  if (attr.startsWith('data-')) {
    if (attr === 'data-cfemail' || attr.includes('placeholder')) return null;
    // Encoded widget settings are text. Never evaluate them or walk a JSON tree.
    if (/%40|^%(?:7b|5b)/i.test(value)) {
      try {
        value = decodeURIComponent(value);
      } catch {
        return null;
      }
    }
    value = value.replace(/\\u0040/gi, '@').replace(/\\u002e/gi, '.');
  } else if (attr !== 'content' && attr !== 'title' && attr !== 'value') {
    return null;
  }
  // An opaque blob before an address must not trigger unbounded local-part scans.
  return value.includes('@') ? value.replace(/[a-z0-9._%+-]{255,}/gi, ' ') : null;
}

function tagEnd(html: string, start: number): number {
  let quote = '';
  for (let i = start; i < html.length; i++) {
    const ch = html.charAt(i);
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

/**
 * A script body as a reader would see its strings: `\u0040` and `\x40` escapes, `\/`, entities
 * and joins like `"info" + "@" + "x.it"` undone. Null when nothing changes or no `@` comes out.
 */
export function decodeScript(source: string): string | null {
  if (!/\\|&|["'`]\s*\+/.test(source)) return null;
  const decoded = decodeEntities(
    source
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\\//g, '/')
      .replace(/(["'`])\s*\+\s*(["'`])/g, ''),
  );
  return decoded !== source && decoded.includes('@') ? decoded : null;
}

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.' };

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function readAttrs(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of source.matchAll(ATTR)) {
    const name = (m[1] ?? '').toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return attrs;
}

export function readHtml(input: string): HtmlFacts {
  const html = input.length > MAX_HTML_CHARS ? input.slice(0, MAX_HTML_CHARS) : input;
  const lower = html.toLowerCase();
  const text: string[] = [];
  const mailto: string[] = [];
  const cfemail: string[] = [];
  const links: Link[] = [];
  const meta: string[] = [];
  const attrValues: string[] = [];
  const scripts: string[] = [];
  let lang: string | null = null;
  let openLink: { href: string; start: number } | null = null;

  const closeLink = (): void => {
    if (openLink === null) return;
    const label = text.slice(openLink.start).join('').replace(/\s+/g, ' ').trim();
    links.push({ href: openLink.href, text: label });
    openLink = null;
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      text.push(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) text.push(decodeEntities(html.slice(i, lt)));

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(lt, lt + 64));
    if (tag === null) {
      // `<` that opens no tag (`a < b`, `<!doctype>`, `<?xml`): keep text, skip declarations.
      if (html[lt + 1] === '!' || html[lt + 1] === '?') {
        const end = html.indexOf('>', lt + 1);
        i = end === -1 ? html.length : end + 1;
      } else {
        text.push('<');
        i = lt + 1;
      }
      continue;
    }
    const gt = tagEnd(html, lt + tag[0].length);
    if (gt === -1) break;
    const closing = tag[1] === '/';
    const name = (tag[2] ?? '').toLowerCase();
    i = gt + 1;

    if (!INLINE.has(name)) text.push(' ');
    if (closing) {
      if (name === 'a') closeLink();
      continue;
    }

    const attrs = readAttrs(html.slice(lt + tag[0].length, gt));
    const cf = attrs.get('data-cfemail');
    if (cf) cfemail.push(cf);
    for (const [attr, value] of attrs) {
      const address = addressAttribute(name, attr, value);
      if (address !== null) attrValues.push(address);
    }

    if (name === 'html') {
      lang ??= attrs.get('lang')?.trim().toLowerCase() || null;
    } else if (name === 'a') {
      closeLink();
      const href = (attrs.get('href') ?? '').trim();
      if (href !== '') {
        if (/^mailto:/i.test(href)) mailto.push(href);
        const protectedAt = href.indexOf('/cdn-cgi/l/email-protection#');
        if (protectedAt !== -1) cfemail.push(href.slice(href.indexOf('#') + 1));
        openLink = { href, start: text.length };
      }
    } else if (name === 'meta') {
      const content = attrs.get('content');
      if (content) meta.push(content);
    } else if (RAW_TEXT.has(name)) {
      const end = lower.indexOf(`</${name}`, i);
      const stop = end === -1 ? html.length : end;
      const body = html.slice(i, stop);
      text.push(name === 'script' || name === 'style' ? body : decodeEntities(body), ' ');
      if (name === 'script') {
        const decoded = decodeScript(body);
        if (decoded !== null) scripts.push(decoded);
      }
      const close = end === -1 ? -1 : html.indexOf('>', end);
      i = close === -1 ? html.length : close + 1;
    }
  }
  closeLink();
  return { text: text.join(''), mailto, cfemail, links, meta, attrs: attrValues, scripts, lang };
}
