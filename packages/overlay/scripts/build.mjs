#!/usr/bin/env node
// Builds self-contained, zero-dependency ESM outputs in `dist/` so host apps (Docker, CI,
// Vite 7/8, Tauri, plain web) never need sibling `../../../dotwork` or `../../../tinkertank` paths.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(pkgRoot, '../..');
const distDir = path.join(pkgRoot, 'dist');

const PC_DOM_ENTRY = path.resolve(repoRoot, '../dotwork/libs/pc-dom/src/index.ts');
const MACHINE_RT_ENTRY = path.resolve(repoRoot, '../tinkertank/libs/runtime/index.ts');

// Locate esbuild from local demo-app or host workspace without requiring global installs.
const require = createRequire(import.meta.url);
const esbuildCandidates = [
  path.join(repoRoot, 'examples/demo-app/node_modules/esbuild'),
  path.join(repoRoot, 'node_modules/esbuild'),
  path.join(repoRoot, '../dotwork/node_modules/esbuild'),
  'esbuild',
];
let esbuild = null;
for (const candidate of esbuildCandidates) {
  try {
    esbuild = require(candidate);
    break;
  } catch {
    // try next
  }
}
if (!esbuild) {
  throw new Error('Could not locate esbuild to bundle @fourthplaces/paraglide.');
}

fs.mkdirSync(distDir, { recursive: true });

const rawCssAndSiblingPlugin = {
  name: 'paraglide-raw-css-and-siblings',
  setup(build) {
    // Inline `*.css?raw` as plain JS string exports (zero Vite `?raw` runtime coupling!)
    build.onResolve({ filter: /\.css\?raw$/ }, (args) => {
      const cleanPath = args.path.replace(/\?raw$/, '');
      return {
        path: path.resolve(args.resolveDir, cleanPath),
        namespace: 'raw-css',
      };
    });
    build.onLoad({ filter: /.*/, namespace: 'raw-css' }, (args) => ({
      contents: `export default ${JSON.stringify(fs.readFileSync(args.path, 'utf8'))};`,
      loader: 'js',
    }));

    build.onResolve({ filter: /^@dotwork\/pc-dom$/ }, () => ({ path: PC_DOM_ENTRY }));
    build.onResolve({ filter: /^@fourthplaces\/machine-runtime$/ }, () => ({ path: MACHINE_RT_ENTRY }));
  },
};

await esbuild.build({
  entryPoints: [path.join(pkgRoot, 'src/index.js')],
  outfile: path.join(distDir, 'index.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: false,
  plugins: [rawCssAndSiblingPlugin],
});

// Verify zero CSP-unsafe style patterns slipped into the self-contained bundle
const bundled = fs.readFileSync(path.join(distDir, 'index.js'), 'utf8');
for (const forbidden of [/createElement\s*\(\s*["'`]style["'`]\s*\)/, /\.style\.cssText\b/, /setAttribute\s*\(\s*["'`]style["'`]\s*,/]) {
  if (forbidden.test(bundled)) {
    throw new Error(`CSP violation detected in dist/index.js matching ${forbidden}`);
  }
}

fs.copyFileSync(path.join(pkgRoot, 'src/vite.js'), path.join(distDir, 'vite.js'));
fs.copyFileSync(path.join(pkgRoot, 'src/index.d.ts'), path.join(distDir, 'index.d.ts'));
fs.copyFileSync(path.join(pkgRoot, 'src/vite.d.ts'), path.join(distDir, 'vite.d.ts'));

const bytes = fs.statSync(path.join(distDir, 'index.js')).size;
console.log(`Built self-contained @fourthplaces/paraglide dist/index.js (${(bytes / 1024).toFixed(1)} KiB, 0 external deps, CSP clean)`);
