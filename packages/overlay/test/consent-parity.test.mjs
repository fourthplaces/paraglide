import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

import { canonicalConsentSha256, truncateCodePoints } from '../src/consent.js';
import { paraglideVite } from '../src/vite.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS_PATH = path.resolve(__dirname, '../../../contracts/consent-vectors.v1.json');

test('JS canonicalConsentSha256 matches shared Rust/JS golden vectors (P1-5)', async () => {
  const fixture = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'));
  assert.equal(fixture.schema, 'paraglide.consent.vectors.v1');
  assert.ok(fixture.vectors.length >= 3);

  for (const v of fixture.vectors) {
    const got = await canonicalConsentSha256(
      v.capture,
      v.target_repo,
      v.destination_visibility,
      v.privacy_mode,
    );
    assert.equal(got, v.expected_sha256, `digest mismatch for vector ${v.name}`);
  }
});

test('truncateCodePoints never splits surrogate-pair emoji', () => {
  const s = `${'a'.repeat(47)}🚧tail`;
  const truncated = truncateCodePoints(s, 48);
  assert.equal(Array.from(truncated).length, 48);
  assert.ok(truncated.endsWith('🚧'));
  // Valid UTF-16 -> JSON roundtrip has zero lone surrogates
  assert.equal(JSON.parse(JSON.stringify(truncated)), truncated);
});

test('paraglideVite handles missing binary ENOENT without crashing host Vite (P1-6)', async () => {
  const plugin = paraglideVite({
    binaryPath: '/nonexistent/paraglide-missing-binary-for-test',
  });
  const middlewares = [];
  const httpServer = new EventEmitter();
  await plugin.configureServer({
    config: { root: __dirname },
    httpServer,
    middlewares: { use: (prefix, fn) => middlewares.push({ prefix, fn }) },
  });
  // Wait a tick for async ENOENT event — process must NOT throw uncaught error!
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(middlewares.length, 1);
  assert.equal(middlewares[0].prefix, '/__paraglide');
  httpServer.emit('close');
});

test('paraglideVite uses exact regex aliases so host subpath imports like /react are never hijacked', () => {
  const plugin = paraglideVite();
  const cfg = plugin.config({ root: __dirname });
  const aliases = cfg?.resolve?.alias || [];
  for (const entry of aliases) {
    assert.ok(entry.find instanceof RegExp, `alias ${entry.find} must be exact RegExp`);
    assert.equal(entry.find.test('@fourthplaces/machine-runtime/react'), false);
    assert.equal(entry.find.test('@dotwork/pc-dom/subpath'), false);
  }
});
