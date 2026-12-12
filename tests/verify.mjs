import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  haversineM,
  offsetLatLng,
  bearingDeg,
  compassDirection,
  circleGeoJSON,
  isSpeedTamper,
  assignMatchRoles
} from '../game-utils.js';
import { I18N } from '../i18n.js';
import { playerMarkerHtml, coinMarkerHtml, vaultMarkerHtml, gateMarkerHtml } from '../sprites.js';
import configHandler from '../api/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. GPS, Navigation & Anti-Cheat Unit Tests
const origin = [23.0225, 72.5714];
assert.equal(haversineM(origin, origin), 0);
const east100 = offsetLatLng(origin, 100, 0);
const dist = haversineM(origin, east100);
assert.ok(Math.abs(dist - 100) < 0.5, `Expected ~100m offset, got ${dist}`);

const degEast = bearingDeg(origin, east100);
assert.ok(Math.abs(degEast - 90) < 1, `Expected East bearing ~90, got ${degEast}`);
assert.equal(compassDirection(degEast), '→ E');
assert.equal(compassDirection(0), '↑ N');

const circle = circleGeoJSON(origin, 220);
assert.equal(circle.features[0].geometry.coordinates.length, 49);

const now = 1_700_000_000_000;
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 3, 0), now + 1000, 14), false, 'Walking 3m/s passes');
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 50, 0), now + 1000, 14), true, '50m/s spoof flags tamper');

// 2. Strict Role Assignment Tests (Never 2 Shades in 2-player match!)
assert.throws(() => assignMatchRoles([{ id: '1', name: 'Solo' }]), /At least 2/);

for (let seed = 0; seed < 20; seed++) {
  const twoPlayers = assignMatchRoles([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const shades = twoPlayers.filter((p) => p.role === 'shade').length;
  const runners = twoPlayers.filter((p) => p.role === 'runner').length;
  assert.equal(shades, 1, '2-player match must always have exactly 1 Shade');
  assert.equal(runners, 1, '2-player match must always have exactly 1 Runner');
}

const tenPlayers = assignMatchRoles(Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, name: `P${i}` })));
assert.equal(tenPlayers.filter((p) => p.role === 'shade').length, 2, '10-player match has 2 Shades');

// 3. Multi-Language Parity & Production HTML Checks
const enKeys = Object.keys(I18N.en).sort();
assert.deepEqual(Object.keys(I18N.hi).sort(), enKeys, 'Hindi keys match English');
assert.deepEqual(Object.keys(I18N.gu).sort(), enKeys, 'Gujarati keys match English');

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.equal(html.includes('practiceDrawer'), false, 'Production HTML must not contain test drawer');
assert.equal(html.includes('goCreateBtn') && html.includes('goJoinBtn'), true, 'Create & Join Lobby options must exist');
assert.equal(html.includes('countdownModal') && html.includes('leaveGameBtn'), true, '30s countdown & Leave Game must exist');

// 4. Sprite & SQL Security Checks
assert.ok(playerMarkerHtml('runner', true, 2, 'You').includes('2🪙'));
assert.ok(coinMarkerHtml().includes('COIN'));
assert.ok(vaultMarkerHtml('A').includes('VAULT A'));
assert.ok(gateMarkerHtml(true, 30).includes('ANYONE EXIT'));

const sql = fs.readFileSync(path.join(root, 'supabase_setup.sql'), 'utf8');
assert.ok(sql.includes('login_player') && sql.includes('pgcrypto'), 'SQL must define rate-limit-free login_player RPC');

// 5. PWA Manifest & PNG Icon Checks
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
assert.equal(manifest.display, 'standalone');
for (const iconFile of ['icons/icon-192.png', 'icons/icon-512.png']) {
  const buf = fs.readFileSync(path.join(root, iconFile));
  assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47', `${iconFile} must be valid PNG`);
}

// 6. Gitignore & Vercel Serverless Handler Check
const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
assert.ok(gitignore.includes('.env'), '.gitignore must exclude .env');
assert.equal(fs.existsSync(path.join(root, 'server.js')), false, 'Root server.js must not exist');

let mockStatus = 0;
let mockBody = '';
configHandler({}, { writeHead(s) { mockStatus = s; }, end(b) { mockBody = b; } });
assert.equal(mockStatus, 200);
assert.ok(JSON.parse(mockBody).supabaseUrl !== undefined);

// 7. Live Server HTTP Integration Check
const testPort = 3456;
const srv = spawn('node', ['scripts/local-server.mjs'], {
  cwd: root,
  env: { ...process.env, PORT: String(testPort) },
  stdio: ['ignore', 'pipe', 'pipe']
});

await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Server startup timeout')), 5000);
  srv.stdout.on('data', (d) => {
    if (d.toString().includes(String(testPort))) { clearTimeout(timer); resolve(); }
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
    assert.ok((res.headers.get('content-type') || '').includes(expectedMime));
  }
  console.log('ALL STRICT PRODUCTION CHECKS PASSED.');
} finally {
  srv.kill();
}
