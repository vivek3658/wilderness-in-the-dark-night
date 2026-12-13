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
  circlePolygonGeoJSON,
  visionConeGeoJSON,
  lerpLatLng,
  isSpeedTamper
} from '../src/utils/geo.js';
import {
  DEFAULT_SETTINGS,
  normalizeRoomCode,
  generateRoomCode,
  sanitizeSettings,
  assignMatchRoles,
  getEffectiveRadius,
  findNearestCaptureTarget,
  findNearestStealTarget,
  applyCaptureEvent,
  applyStealEvent,
  applyDepositEvent
} from '../src/utils/game-rules.js';
import { generateQrMatrix, generateQrSvg } from '../src/utils/qr.js';
import { GpsPrecisionFilter, formatAccuracyBadge } from '../src/services/gps.js';
import { appendChatMessage } from '../src/components/chatWidget.js';
import { I18N } from '../src/i18n/translations.js';
import { playerMarkerHtml, coinMarkerHtml, vaultMarkerHtml, gateMarkerHtml } from '../src/components/sprites.js';
import configHandler from '../api/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// 1. Geo, Bearing, Vision Cone & Anti-Cheat Edge Cases
// ---------------------------------------------------------------------------
const origin = [23.0225, 72.5714];
assert.equal(haversineM(origin, origin), 0);
assert.equal(haversineM(null, origin), Infinity);

const east100 = offsetLatLng(origin, 100, 0);
const dist100 = haversineM(origin, east100);
assert.ok(Math.abs(dist100 - 100) < 0.5, `Expected ~100m offset, got ${dist100}`);

const degEast = bearingDeg(origin, east100);
assert.ok(Math.abs(degEast - 90) < 1);
assert.equal(compassDirection(degEast), '→ E');
assert.equal(compassDirection(0), '↑ N');
assert.equal(compassDirection(359), '↑ N');

const circle = circleGeoJSON(origin, 220);
assert.equal(circle.features[0].geometry.coordinates.length, 65);
const poly = circlePolygonGeoJSON(origin, 220, 32);
assert.equal(poly.features[0].geometry.coordinates[0].length, 33);
const cone = visionConeGeoJSON(origin, 90, 35, 60);
const coneRing = cone.features[0].geometry.coordinates[0];
assert.deepEqual(coneRing[0], coneRing[coneRing.length - 1], 'Vision cone polygon must close');

const mid = lerpLatLng(origin, east100, 0.5);
assert.ok(Math.abs(haversineM(origin, mid) - 50) < 0.5);

const now = 1_700_000_000_000;
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 3, 0), now + 1000, 14), false, 'Walking 3m/s passes');
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 50, 0), now + 1000, 14), true, '50m/s spoof flags tamper');
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 20, 0), now + 1000, 14, 25), false, 'Jump within GPS accuracy envelope allowed');
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 50, 0), now + 200, 14), false, 'Sub-400ms dt ignored');

// ---------------------------------------------------------------------------
// 2. GPS Precision Filter & Laptop Calibration Edge Cases
// ---------------------------------------------------------------------------
const gps = new GpsPrecisionFilter();
const coarseFirst = gps.ingest({ lat: 23.025, lng: 72.575, accuracy: 400, ts: now });
assert.equal(coarseFirst.accepted, true);
assert.equal(coarseFirst.isCoarse, true);

const fineLock = gps.ingest({ lat: origin[0], lng: origin[1], accuracy: 6, ts: now + 2000 });
assert.equal(fineLock.accepted, true);
assert.equal(fineLock.isCoarse, false);

// Coarse Wi-Fi spike right after fine GPS lock must be rejected
const spike = gps.ingest({ lat: 23.05, lng: 72.60, accuracy: 160, ts: now + 4000 });
assert.equal(spike.accepted, false);
assert.equal(spike.reason, 'coarse_spike_rejected');

// Calibration snaps coarse laptop coordinates to nearby host location
const laptopRaw = [23.0400, 72.5900];
const hostTarget = offsetLatLng(origin, 3, 2);
gps.clearCalibration();
assert.equal(gps.setCalibrationOffset(hostTarget, laptopRaw), true);
const calibratedFix = gps.ingest({ lat: laptopRaw[0], lng: laptopRaw[1], accuracy: 500, ts: now + 6000 });
assert.equal(calibratedFix.accepted, true);
assert.equal(calibratedFix.calibrated, true);
assert.equal(calibratedFix.isCoarse, false);
assert.ok(haversineM(calibratedFix.pos, hostTarget) < 0.1, 'Calibrated position must align to host arena');

assert.equal(formatAccuracyBadge(500, true).text, 'CALIBRATED');
assert.equal(formatAccuracyBadge(8, false).level, 'volt');
assert.equal(formatAccuracyBadge(35, false).level, 'warn');
assert.equal(formatAccuracyBadge(220, false).level, 'danger');
assert.equal(formatAccuracyBadge(999, false).text, 'GPS WAIT');

// ---------------------------------------------------------------------------
// 3. Pre-Lobby Settings, Invite Code Parsing & Role Assignment
// ---------------------------------------------------------------------------
assert.equal(normalizeRoomCode('  night-404  '), 'NIGHT-404');
assert.equal(normalizeRoomCode('https://wilderness.vercel.app/?room=night-901a'), 'NIGHT-901A');
assert.equal(normalizeRoomCode('/?room=night_77b'), 'NIGHT77B');
assert.equal(normalizeRoomCode(''), '');

assert.match(generateRoomCode(), /^NIGHT-\d{3}[A-Z]$/);

const clean = sanitizeSettings({
  matchName: '   Squad Alpha   ',
  terrain: 'chali',
  durationMins: 40,
  maxCap: 50,
  arenaRadiusM: 350,
  captureRule: 'convert',
  gpsMode: 'tolerant',
  allowSkipTimer: false
});
assert.deepEqual(clean, {
  matchName: 'Squad Alpha',
  terrain: 'chali',
  durationMins: 40,
  maxCap: 50,
  arenaRadiusM: 350,
  captureRule: 'convert',
  gpsMode: 'tolerant',
  allowSkipTimer: false
});

const clamped = sanitizeSettings({ terrain: 'lava', durationMins: 999, maxCap: 999, arenaRadiusM: 5, captureRule: 'xyz' });
assert.equal(clamped.terrain, 'ground');
assert.equal(clamped.durationMins, DEFAULT_SETTINGS.durationMins);
assert.equal(clamped.maxCap, DEFAULT_SETTINGS.maxCap);
assert.equal(clamped.arenaRadiusM, 220);
assert.equal(clamped.captureRule, 'eliminate');

assert.throws(() => assignMatchRoles([{ id: '1', name: 'Solo' }]), /At least 2/);
assert.throws(() => assignMatchRoles([{ id: '1', name: 'A' }, { id: '1', name: 'A-dup' }]), /At least 2 distinct/);

for (let i = 0; i < 20; i++) {
  const two = assignMatchRoles([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  assert.equal(two.filter((p) => p.role === 'shade').length, 1);
  assert.equal(two.filter((p) => p.role === 'runner').length, 1);
}
assert.equal(assignMatchRoles(Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }))).filter((p) => p.role === 'shade').length, 2);
assert.equal(assignMatchRoles(Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }))).filter((p) => p.role === 'shade').length, 3);

// ---------------------------------------------------------------------------
// 4. Kill/Capture, Steal, Deposit & State Consistency Edge Cases
// ---------------------------------------------------------------------------
assert.equal(getEffectiveRadius(15, 4, 4, 'precise'), 16);
assert.equal(getEffectiveRadius(15, 50, 10, 'tolerant'), 35);

const simPlayers = [
  { id: 's1', name: 'Shade', role: 'shade', pos: origin, accuracy: 8, pocket: 0, vaulted: 0, stateSeq: 0 },
  { id: 'r1', name: 'Runner1', role: 'runner', pos: offsetLatLng(origin, 12, 0), accuracy: 8, pocket: 2, vaulted: 0, stateSeq: 0 },
  { id: 'r2', name: 'Runner2', role: 'runner', pos: offsetLatLng(origin, 40, 0), accuracy: 8, pocket: 1, vaulted: 0, stateSeq: 0 },
  { id: 'c1', name: 'Dead', role: 'captured', pos: offsetLatLng(origin, 2, 0), accuracy: 5, pocket: 0, vaulted: 0, stateSeq: 1 }
];
const simCoins = [];

const capTarget = findNearestCaptureTarget(simPlayers[0], simPlayers, 15, 'precise');
assert.ok(capTarget && capTarget.player.id === 'r1', 'Must target nearest active runner and ignore captured player');
assert.equal(findNearestCaptureTarget(simPlayers[1], simPlayers, 15, 'precise'), null, 'Non-shade cannot capture');

const capRes = applyCaptureEvent({
  players: simPlayers,
  coins: simCoins,
  killerId: 's1',
  victimId: 'r1',
  captureRule: 'eliminate',
  now: 1000
});
assert.equal(capRes.ok, true);
assert.equal(simPlayers[1].role, 'captured');
assert.equal(simPlayers[1].pocket, 0);
assert.equal(simCoins.length, 2, 'Captured runner must drop both pocket coins');

// Double capture on already-captured victim must fail cleanly
assert.equal(applyCaptureEvent({ players: simPlayers, coins: simCoins, killerId: 's1', victimId: 'r1' }).ok, false);

// Convert mode edge case
const convRes = applyCaptureEvent({
  players: simPlayers,
  coins: simCoins,
  killerId: 's1',
  victimId: 'r2',
  captureRule: 'convert',
  now: 2000
});
assert.equal(convRes.ok, true);
assert.equal(simPlayers[2].role, 'shade');

// Steal & Deposit edge cases
const thief = { id: 't1', name: 'Thief', role: 'runner', pos: origin, accuracy: 5, pocket: 1, vaulted: 1, stateSeq: 0 };
const rich = { id: 'v1', name: 'Rich', role: 'runner', pos: offsetLatLng(origin, 8, 0), accuracy: 5, pocket: 2, vaulted: 0, stateSeq: 0 };
const broke = { id: 'b1', name: 'Broke', role: 'runner', pos: offsetLatLng(origin, 3, 0), accuracy: 5, pocket: 0, vaulted: 0, stateSeq: 0 };

const stealTarget = findNearestStealTarget(thief, [thief, rich, broke], 12, 'precise');
assert.equal(stealTarget?.player.id, 'v1', 'Must skip 0-coin runner and select nearest runner with coins');
assert.equal(applyStealEvent({ players: [thief, rich], thiefId: 't1', victimId: 'v1' }).ok, true);
assert.equal(thief.pocket, 2);
assert.equal(rich.pocket, 1);
assert.equal(applyStealEvent({ players: [thief, broke], thiefId: 't1', victimId: 'b1' }).ok, false);

const depRes = applyDepositEvent({ player: thief, targetVaultCoins: 3 });
assert.equal(depRes.ok, true);
assert.equal(depRes.promoted, true);
assert.equal(thief.role, 'vanguard');
assert.equal(thief.vaulted, 3);
assert.equal(thief.pocket, 0);
assert.equal(applyDepositEvent({ player: thief, targetVaultCoins: 3 }).ok, false);

// ---------------------------------------------------------------------------
// 5. QR Code Matrix & SVG Verification
// ---------------------------------------------------------------------------
const inviteUrl = 'https://wilderness-in-the-dark-night.vercel.app/?room=NIGHT-404A';
const qr = generateQrMatrix(inviteUrl);
assert.equal(qr.size, 21 + 4 * (qr.version - 1));
assert.equal(qr.grid[4 * qr.version + 9][8], 1, 'QR dark module must be set');
// Verify top-left 7x7 finder corners
assert.equal(qr.grid[0][0], 1);
assert.equal(qr.grid[0][6], 1);
assert.equal(qr.grid[6][0], 1);
assert.equal(qr.grid[3][3], 1);
assert.equal(qr.grid[1][1], 0);

const qrSvg = generateQrSvg(inviteUrl);
assert.ok(qrSvg.startsWith('<svg') && qrSvg.includes('viewBox=') && qrSvg.includes('<path'));

// ---------------------------------------------------------------------------
// 6. Chat Deduplication, Capping & XSS Escaping
// ---------------------------------------------------------------------------
const chatFeed = [];
assert.equal(appendChatMessage(chatFeed, { id: 'm1', senderId: 'u1', senderName: 'A', text: 'Ready!' }), true);
assert.equal(appendChatMessage(chatFeed, { id: 'm1', senderId: 'u1', senderName: 'A', text: 'Ready!' }), false, 'Duplicate msg id rejected');
assert.equal(appendChatMessage(chatFeed, { id: 'm2', text: '' }), false, 'Empty msg rejected');
for (let i = 0; i < 70; i++) appendChatMessage(chatFeed, { id: `x${i}`, text: `Msg ${i}` });
assert.equal(chatFeed.length, 60, 'Chat history capped at 60 messages');

assert.equal(playerMarkerHtml('runner', false, 1, '<script>xss</script>').includes('<script>'), false, 'Sprite labels must be HTML escaped');
assert.ok(playerMarkerHtml('runner', true, 2, 'You').includes('2🪙'));
assert.ok(coinMarkerHtml().includes('COIN'));
assert.ok(vaultMarkerHtml('A').includes('VAULT A'));
assert.ok(gateMarkerHtml(true, 30).includes('ANYONE EXIT'));

// ---------------------------------------------------------------------------
// 7. Multi-Language Parity, Folder Architecture, PWA & HTML Flow Checks
// ---------------------------------------------------------------------------
const enKeys = Object.keys(I18N.en).sort();
assert.deepEqual(Object.keys(I18N.hi).sort(), enKeys, 'Hindi keys match English');
assert.deepEqual(Object.keys(I18N.gu).sort(), enKeys, 'Gujarati keys match English');

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.equal(html.includes('practiceDrawer'), false);
assert.ok(html.includes('setupLobbyScreen') && html.includes('confirmCreateLobbyBtn'), 'Pre-lobby settings screen must exist');
assert.ok(html.includes('shareInviteBtn') && html.includes('inviteModal'), 'Share / QR invite modal must exist');
assert.ok(html.includes('openQrScanBtn') && html.includes('qrScanModal'), 'QR scanner modal must exist');
assert.ok(html.includes('skipTimerBtn') && html.includes('countdownModal'), '30s countdown + Skip Timer must exist');
assert.ok(html.includes('lobbyChatFeed') && html.includes('gameChatDrawer'), 'Lobby & In-game chat must exist');
assert.ok(html.includes('popupStack'), 'Interactive popup stack must exist');

// Verify obsolete single-file root modules were cleaned up
for (const oldFile of ['app.js', 'styles.css', 'config.js', 'game-utils.js', 'i18n.js', 'sprites.js', 'certificate.js']) {
  assert.equal(fs.existsSync(path.join(root, oldFile)), false, `Obsolete root ${oldFile} should not exist`);
}

// Verify every file listed in sw.js APP_SHELL actually exists on disk
const swText = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const cachedPaths = Array.from(swText.matchAll(/'(\/[^']+)'/g)).map((m) => m[1]);
for (const p of cachedPaths) {
  if (p === '/') continue;
  assert.equal(fs.existsSync(path.join(root, p.replace(/^\//, ''))), true, `SW cached path missing: ${p}`);
}

const sql = fs.readFileSync(path.join(root, 'supabase_setup.sql'), 'utf8');
assert.ok(sql.includes('login_player') && sql.includes('pgcrypto'));

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
assert.equal(manifest.display, 'standalone');

let mockStatus = 0;
let mockBody = '';
configHandler({}, { writeHead(s) { mockStatus = s; }, end(b) { mockBody = b; } });
assert.equal(mockStatus, 200);
assert.ok(JSON.parse(mockBody).supabaseUrl !== undefined);

// ---------------------------------------------------------------------------
// 8. Live Server HTTP Integration Check
// ---------------------------------------------------------------------------
const testPort = 3457;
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
    ['/src/main.js', 'application/javascript'],
    ['/src/config.js', 'application/javascript'],
    ['/src/state/store.js', 'application/javascript'],
    ['/src/i18n/translations.js', 'application/javascript'],
    ['/src/services/supabase.js', 'application/javascript'],
    ['/src/services/gps.js', 'application/javascript'],
    ['/src/services/audio.js', 'application/javascript'],
    ['/src/utils/geo.js', 'application/javascript'],
    ['/src/utils/game-rules.js', 'application/javascript'],
    ['/src/utils/qr.js', 'application/javascript'],
    ['/src/components/map25d.js', 'application/javascript'],
    ['/src/components/sprites.js', 'application/javascript'],
    ['/src/components/notifications.js', 'application/javascript'],
    ['/src/components/chatWidget.js', 'application/javascript'],
    ['/src/components/qrModal.js', 'application/javascript'],
    ['/src/components/certificate.js', 'application/javascript'],
    ['/src/styles/tokens.css', 'text/css'],
    ['/src/styles/layout.css', 'text/css'],
    ['/src/styles/lobby.css', 'text/css'],
    ['/src/styles/game.css', 'text/css'],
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
  console.log('ALL STRICT MODULAR PRODUCTION & EDGE-CASE CHECKS PASSED.');
} finally {
  srv.kill();
}
