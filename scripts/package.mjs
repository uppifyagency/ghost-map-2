// Makes extension/, the folder to load in chrome://extensions ("Load unpacked").
//
// dist/ is wiped and rebuilt by every build and test run, so loading dist/ by hand
// fails whenever a run is in progress. extension/ is written only by this script.
// It leaves out the test driver page, the demo page and the source maps.
//
//   node scripts/package.mjs              build, copy, then load it in Chrome for Testing and check it
//   node scripts/package.mjs --from-dist  copy the dist/ that is there, without rebuilding
//   node scripts/package.mjs --no-check   skip the browser check
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const out = path.join(root, 'extension');
const flags = new Set(process.argv.slice(2));
const exists = (p) => access(p).then(() => true, () => false);
const fail = (message) => {
  console.error(`FAIL ${message}`);
  process.exit(1);
};

if (!flags.has('--from-dist')) {
  const built = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], { stdio: 'inherit' });
  if (built.status !== 0) fail('build failed');
}

const LEFT_OUT = (name) => name === 'e2e' || name.startsWith('demo.') || name.endsWith('.map');

// Write next to the target and rename, so a half-written folder is never the one Chrome loads.
const staging = `${out}.tmp-${process.pid}`;
await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
for (const name of await readdir(dist)) {
  if (!LEFT_OUT(name)) await cp(path.join(dist, name), path.join(staging, name), { recursive: true });
}

const manifest = JSON.parse(await readFile(path.join(staging, 'manifest.json'), 'utf8'));
const referenced = [
  manifest.background?.service_worker,
  manifest.side_panel?.default_path,
  ...(manifest.content_scripts ?? []).flatMap((entry) => entry.js ?? []),
].filter(Boolean);
for (const file of referenced) {
  if (!(await exists(path.join(staging, file)))) fail(`manifest names ${file}, which is not in the folder`);
}
const panelHtml = await readFile(path.join(staging, manifest.side_panel.default_path), 'utf8');
for (const [, file] of panelHtml.matchAll(/(?:src|href)="([^"#?:]+\.(?:js|css))"/g)) {
  if (!(await exists(path.join(staging, file)))) fail(`panel.html loads ${file}, which is not in the folder`);
}

await rm(out, { recursive: true, force: true });
await rename(staging, out);
console.log(`extension/ written: ${(await readdir(out)).join(', ')}`);

if (flags.has('--no-check')) process.exit(0);

// Load the folder exactly as "Load unpacked" would, in a throwaway profile, and look at it.
const chrome =
  process.env.E2E_CHROME ??
  path.join(
    os.homedir(),
    '.cache/puppeteer/chrome/mac_arm-131.0.6778.264/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  );
if (!(await exists(chrome))) fail(`no Chrome for Testing at ${chrome}. Set E2E_CHROME, or pass --no-check.`);

const { default: puppeteer } = await import('puppeteer-core');
const profile = await mkdtemp(path.join(os.tmpdir(), 'gm2-package-'));
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  enableExtensions: true,
  userDataDir: profile,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', `--load-extension=${out}`, `--disable-extensions-except=${out}`, '--no-first-run'],
});
let verdict = 'PASS';
const notes = [];
try {
  const worker = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('/sw.js'), { timeout: 15_000 });
  const id = new URL(worker.url()).host;
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await page.setViewport({ width: 400, height: 900 });
  await page.goto(`chrome-extension://${id}/${manifest.side_panel.default_path}`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, { timeout: 10_000 });
  const reply = await page.evaluate(() => chrome.runtime.sendMessage({ gm2: 1, command: { type: 'snapshot' } }));
  const text = (await page.evaluate(() => document.body.innerText)).split('\n').filter(Boolean).slice(0, 3).join(' | ');
  notes.push(`worker started, extension id ${id}`);
  notes.push(`panel shows: ${text}`);
  notes.push(`snapshot reply ok: ${reply?.ok === true}, places: ${reply?.value?.totals?.places}`);
  if (reply?.ok !== true) verdict = 'FAIL';
  if (errors.length) {
    verdict = 'FAIL';
    notes.push(`errors: ${errors.join(' ; ')}`);
  }
  const result = await page.evaluate(async () => {
    const send = async (command) => {
      const response = await chrome.runtime.sendMessage({ gm2: 1, command });
      if (!response.ok) throw new Error(response.error.message);
      return response.value;
    };
    const imported = await send({
      type: 'import-websites', fileName: 'demo.csv',
      hosts: ['one.example', 'https://www.one.example/about', 'two.example'],
    });
    const csv = await send({ type: 'export', format: 'places-csv' });
    const snapshot = await send({ type: 'snapshot' });
    await send({ type: 'delete-all' });
    const empty = await send({ type: 'snapshot' });
    return { imported, csv, count: snapshot.totals.exportablePlaces, remaining: empty.totals.places };
  });
  if (result.imported.added !== 2 || result.imported.duplicates !== 1 ||
      result.count !== 2 || result.csv.rows !== 2 || result.remaining !== 0 ||
      !['one.example', 'two.example'].every(host => result.csv.text.includes(host))) {
    throw new Error('Unexpected import, export or reset result: ' + JSON.stringify(result));
  }
  notes.push('3 URLs, 2 distinct sites, 2 exported rows, 0 after reset');
} catch (error) {
  verdict = 'FAIL';
  notes.push(String(error));
} finally {
  await browser.close();
  await rm(profile, { recursive: true, force: true });
}
for (const note of notes) console.log(`  ${note}`);
console.log(`${verdict} extension/ loads as an unpacked extension`);
process.exit(verdict === 'PASS' ? 0 : 1);
