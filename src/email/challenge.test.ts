// Ported from Ghost Map Pro tests/email-scraper.test.js ("should detect Cloudflare challenge").
import { describe, expect, it } from 'vitest';
import { classifyPage, isChallengePage } from './challenge';

const CHALLENGE = `
  <html>
    <head><title>Just a moment...</title></head>
    <body>
      <div id="cf-wrapper">
        <div id="cf-browser-verification" class="cf-im-under-attack">
          <div class="cf-spinner-please-wait">Checking your browser before accessing the site.</div>
          <noscript>This process is automatic.</noscript>
        </div>
      </div>
    </body>
  </html>`;

describe('isChallengePage', () => {
  it('recognises a challenge page', () => {
    expect(isChallengePage(CHALLENGE)).toBe(true);
  });
  it('ignores a normal page and a single incidental mention', () => {
    expect(isChallengePage('<html><body>Normal website content</body></html>')).toBe(false);
    const footer = `<html><body>${'Lorem ipsum dolore sit amet. '.repeat(10)}<footer>Performance by Cloudflare: Ray ID: abc123</footer></body></html>`;
    expect(isChallengePage(footer)).toBe(false);
  });
  it('ignores a large page with real content that embeds a captcha widget', () => {
    const page = `<html><body><main>${'Prodotti e servizi. '.repeat(800)}</main><div class="cf-turnstile"></div><script src="hcaptcha.js"></script></body></html>`;
    expect(isChallengePage(page)).toBe(false);
  });
});

describe('classifyPage', () => {
  it.each([
    [200, '<p>ok</p>', 'page'],
    [301, '', 'page'],
    [403, CHALLENGE, 'challenge'],
    [503, CHALLENGE, 'challenge'],
    [404, 'Not found', 'not_found'],
    [410, 'Gone', 'not_found'],
    [429, 'Slow down', 'rate_limited'],
    [500, 'Error', 'server_error'],
    [403, 'Forbidden', 'refused'],
  ])('%i is %s', (status, body, expected) => {
    expect(classifyPage({ status, body })).toBe(expected);
  });
});
