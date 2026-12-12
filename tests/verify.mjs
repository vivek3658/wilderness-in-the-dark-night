import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { haversineM, offsetLatLng, circleGeoJSON, isSpeedTamper } from '../game-utils.js';
import { I18N } from '../i18n.js';
import { playerMarkerHtml, coinMarkerHtml, vaultMarkerHtml, gateMarkerHtml } from '../sprites.js';
import configHandler from '../api/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. GPS & Anti-Cheat Unit Tests
const origin = [23.0225, 72.5714];
assert.equal(haversineM(origin, origin), 0);
const shifted = offsetLatLng(origin, 100, 0);
const dist = haversineM(origin, shifted);
assert.ok(Math.abs(dist - 100) < 0.5, `Expected ~100m offset, got ${dist}`);

const circle = circleGeoJSON(origin, 220);
assert.equal(circle.features[0].geometry.coordinates.length, 49);

const now = 1_700_000_000_000;
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 3, 0), now + 1000, 14), false, 'Walking 3m/s should pass');
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 50, 0), now + 1000, 14), true, '50m/s jump should flag tamper');

// 2. Multi-Language Parity Check
const enKeys = Object.keys(I18N.en).sort();
assert.deepEqual(Object.keys(I18N.hi).sort(), enKeys, 'Hindi keys match English');
assert.deepEqual(Object.keys(I18N.gu).sort(), enKeys, 'Gujarati keys match English');

// 3. Sprite Marker Checks
assert.ok(playerMarkerHtml('runner', true, 2, 'You').includes('2🪙'));
assert.ok(coinMarkerHtml().includes('COIN'));
assert.ok(vaultMarkerHtml('A').includes('VAULT A'));
assert.ok(gateMarkerHtml(true, 30).includes('ANYONE EXIT'));

// 4. PWA Manifest & PNG Icon Checks
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.icons.length, 2);
for (const iconFile of ['icons/icon-192.png', 'icons/icon-512.png']) {
  const buf = fs.readFileSync(path.join(root, iconFile));
  assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47', `${iconFile} must be valid PNG`);
}

// 5. Gitignore Security Check & Vercel Serverless Handler Check
const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
assert.ok(gitignore.includes('.env'), '.gitignore must exclude .env');
assert.equal(fs.existsSync(path.join(root, 'server.js')), false, 'Root server.js must not exist for Vercel static routing');

let mockStatus = 0;
let mockBody = '';
configHandler({}, {
  writeHead(s) { mockStatus = s; },
  end(b) { mockBody = b; }
});
assert.equal(mockStatus, 200);
assert.ok(JSON.parse(mockBody).supabaseUrl !== undefined);

// 6. Live Server HTTP Integration Check
const testPort = 3456;
const srv = spawn('node', ['scripts/local-server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(testPort) },
  stdio: ['ignore', 'pipe', 'pipe']
});

await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Server startup timeout')), 5000);
  srv.stdout.on('data', (d) => {
    if (d.toString().includes(String(testPort))) {
      clearTimeout(timer);
      resolve();
    }
  });
});

try {
  const routes = [
    ['/', 'text/html'],
    ['/index.html', 'text/html'],
    ['/styles.css', 'text/css'],
    ['/app.js', 'application/javascript'],
    ['/game-utils.js', 'application/javascript'],
    ['/i18n.js', 'application/javascript'],
    ['/sprites.js', 'application/javascript'],
    ['/certificate.js', 'application/javascript'],
    ['/config.js', 'application/javascript'],
    ['/manifest.webmanifest', 'application/manifest+json'],
    ['/sw.js', 'application/javascript'],
    ['/icons/icon-192.png', 'image/png'],
    ['/icons/icon-512.png', 'image/png'],
    ['/api/config', 'application/json']
  ];

  for (const [route, expectedMime] of routes) {
    const res = await fetch(`http://localhost:${testPort}${route}`);
    assert.equal(res.status, 200, `GET ${route} failed with ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    assert.ok(ct.includes(expectedMime), `GET ${route} expected ${expectedMime}, got ${ct}`);
  }
  console.log('ALL PRODUCTION CHECKS PASSED (GPS math, anti-cheat, 3-lang, PWA icons, live HTTP endpoints).');
} finally {
  srv.kill();
}
