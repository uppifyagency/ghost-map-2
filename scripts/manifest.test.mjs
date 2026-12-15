// The manifest asks for what the code uses, and the Maps scripts load on Maps and nowhere else.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readManifest() {
  const raw = JSON.parse(readFileSync(path.join(ROOT, 'static', 'manifest.json'), 'utf8'));
  if (typeof raw !== 'object' || raw === null || !('permissions' in raw) || !('content_scripts' in raw)) throw new Error('manifest without permissions or content_scripts');
  const { permissions, content_scripts: scripts } = raw;
  if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === 'string')) throw new Error('permissions is not a list of strings');
  if (!Array.isArray(scripts)) throw new Error('content_scripts is not a list');
  const contentScripts = scripts.map((s) => {
    if (typeof s !== 'object' || s === null || !('matches' in s) || !('js' in s)) throw new Error('content script without matches or js');
    const { matches, js } = s;
    if (!Array.isArray(matches) || !Array.isArray(js)) throw new Error('matches and js must be lists');
    return { matches: matches.map(String), js: js.map(String) };
  });
  return { permissions, content_scripts: contentScripts };
}

/** Shipped source: every .ts and .tsx under src/, tests left out. */
function shippedSource() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'src'));
  return out.join('\n');
}

/**
 * What proves that the code uses a permission. A permission with no row here fails the test:
 * add the row together with the code that needs it.
 */
const EVIDENCE = {
  storage: /\bchrome\.storage\./,
  // IndexedDB holds the whole archive: tens of MB of reviews need more than the default quota.
  unlimitedStorage: /\bindexedDB\b/,
  sidePanel: /\bchrome\.sidePanel\./,
  // The work tab: create, read its URL (a consent redirect leaves google.com), message its content script.
  tabs: /\bchrome\.tabs\./,
  alarms: /\bchrome\.alarms\b/,
};

/**
 * Chrome's match pattern rule for https patterns (Chromium URLPattern::MatchesPath): exact host, `*` in the
 * path matches anything, the query is part of the path, and `/foo/*` also matches `/foo`.
 * Checked in real Chrome by e2e scenario h.
 */
function matches(pattern, url) {
  const m = /^https:\/\/([^/]+)(\/.*)$/.exec(pattern);
  if (m === null) throw new Error(`unsupported pattern ${pattern}`);
  const [, host = '', pathGlob = ''] = m;
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== host) return false;
  const glob = new RegExp(`^${pathGlob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  const tested = u.pathname + u.search;
  return glob.test(tested) || `${tested}/*` === pathGlob;
}

const ON_MAPS = [
  'https://www.google.com/maps',
  'https://www.google.com/maps?hl=it',
  'https://www.google.com/maps/',
  'https://www.google.com/maps/@44.645,10.925,14z?entry=ttu',
  'https://www.google.com/maps/search/idraulico/@44.6,10.9,14z',
  'https://www.google.com/maps/place/Bar/@44.6,10.9,17z/data=!3m1',
];
const ELSEWHERE = [
  'https://www.google.com/',
  'https://www.google.com/search?q=maps',
  'https://www.google.com/mapsfoo',
  'https://www.google.com/mapsearch',
  'https://maps.google.com/maps',
  'https://www.google.it/maps',
  'https://example.com/maps',
];

describe('manifest', () => {
  const manifest = readManifest();

  it('asks only for permissions the shipped code uses', () => {
    const source = shippedSource();
    const unused = manifest.permissions.filter((p) => {
      const evidence = EVIDENCE[p];
      return evidence === undefined || !evidence.test(source);
    });
    expect(unused, 'permissions with no use in src/ (or no evidence rule in scripts/manifest.test.ts)').toEqual([]);
  });

  it.each(manifest.content_scripts.map((s) => [s.js.join(', '), s]))('%s loads on every Maps URL and nowhere else', (_name, script) => {
    const hit = (url) => script.matches.some((p) => matches(p, url));
    expect(ON_MAPS.filter((u) => !hit(u))).toEqual([]);
    expect(ELSEWHERE.filter(hit)).toEqual([]);
  });
});
