// Bundles the extension into dist/. A missing entry fails the build.
import { build } from 'esbuild';
import { cp, mkdir, rm, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const ENTRIES = [
  { in: 'src/sw.ts', out: 'sw', format: 'esm' },
  { in: 'src/ui/panel.tsx', out: 'panel', format: 'esm' },
  { in: 'src/maps/content.ts', out: 'content', format: 'iife' },
  { in: 'src/maps/main-world.ts', out: 'main-world', format: 'iife' },
];

const exists = (p) => access(p).then(() => true, () => false);

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(path.join(root, 'static'), dist, { recursive: true });
const built = [];
const failed = [];
for (const entry of ENTRIES) {
  const source = path.join(root, entry.in);
  if (!(await exists(source))) {
    console.log(`missing entry: ${entry.in}`);
    failed.push(entry.in);
    continue;
  }
  try {
    await build({
      entryPoints: [source],
      outfile: path.join(dist, `${entry.out}.js`),
      bundle: true,
      format: entry.format,
      target: 'chrome120',
      jsx: 'automatic',
      jsxImportSource: 'preact',
      sourcemap: 'linked',
      logLevel: 'warning',
      loader: { '.css': 'css', '.svg': 'text' },
    });
    built.push(entry.out);
  } catch {
    // esbuild already printed the errors. The other entries still build, and the exit code says it failed.
    failed.push(entry.in);
  }
}
console.log(`built: ${built.join(', ') || 'nothing'}`);
if (failed.length) {
  console.log(`FAILED: ${failed.join(', ')}`);
  process.exitCode = 1;
}
