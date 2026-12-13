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
  angularDiffDeg,
  spawnInsideCircle,
  clampPosToRadius,
  circleGeoJSON,
  circlePolygonGeoJSON,
  visionConeGeoJSON,
  lerpLatLng,
  isSpeedTamper
} from '../src/utils/geo.js';
import {
  GAME_MODES,
  isValidRoomCode,
  normalizeRoomCode,
  generateRoomCode,
  sanitizeSettings,
  validateLobbyStart,
  assignMatchRoles,
  getEffectiveRadius,
  findNearestCaptureTarget,
  findNearestStealTarget,
  applyCaptureEvent,
  applyStealEvent,
  applyDepositEvent
} from '../src/utils/game-rules.js';
import {
  assignExamTeams,
  isVipProtectedByGuard,
  applyExamElimination,
  awardSpotCapture,
  evaluateExamOutcome
} from '../src/utils/team-exam.js';
import {
  WEAPONS,
  tracerLineGeoJSON,
  resolveBallisticShot,
  computeNextSafeZone
} from '../src/utils/ballistics.js';
import { electNextHostId, applyPlayerDisconnect } from '../src/utils/disconnect-handler.js';
import { generateQrMatrix, generateQrSvg } from '../src/utils/qr.js';
import { getCookie } from '../src/utils/session-cookie.js';
import { NIGHT_THEMES } from '../src/utils/themes.js';
import { ZONE_TYPES, buildArenaZones, getPlayerZone, zonesToGeoJSON, pickSurgeSpawnPoint } from '../src/utils/zones.js';
import { buildTacticalGrid, getGridCellForPos, pickDesignatedGridCell, gridToGeoJSON } from '../src/utils/grid.js';
import {
  computeRecommendedCoinCount,
  assignInitialCoinHolders,
  applyCoinKeepSteal,
  findNearestCoinHolder,
  activateSelfGpsHide,
  activateGlobalGpsShutdown,
  rollRandomLootAbility,
  evaluateCoinKeepOutcome
} from '../src/utils/coin-keep.js';
import { GpsPrecisionFilter, GpsOffWatchdog, formatAccuracyBadge } from '../src/services/gps.js';
import { appendChatMessage } from '../src/components/chatWidget.js';
import { ICONS } from '../src/components/icons.js';
import { I18N } from '../src/i18n/translations.js';
import { playerMarkerHtml, coinMarkerHtml, lootCrateHtml, vaultMarkerHtml, gateMarkerHtml, designatedSpotHtml } from '../src/components/sprites.js';
import configHandler from '../api/config.js';
import adminHandler from '../api/admin.js';
import roomHandler from '../api/room.js';
import { RoomStore } from '../src/server/roomStore.js';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// 1. Geo, Bearing, Vision Cone & Anti-Cheat
// ---------------------------------------------------------------------------
const origin = [23.0225, 72.5714];
assert.equal(haversineM(origin, origin), 0);
assert.equal(haversineM(null, origin), Infinity);
const east100 = offsetLatLng(origin, 100, 0);
assert.ok(Math.abs(haversineM(origin, east100) - 100) < 0.5);
assert.equal(compassDirection(bearingDeg(origin, east100)), 'E');
assert.equal(compassDirection(0), 'N');
assert.equal(angularDiffDeg(350, 10), 20);

// Fixed-Zone Spawning & Boundary Clamping Tests (200 trials)
for (const r of [150, 220, 350]) {
  for (let i = 0; i < 60; i++) {
    const p = spawnInsideCircle(origin, r, 12);
    assert.ok(haversineM(origin, p) <= r - 11.5, `Spawned outside fixed zone ${r}m`);
  }
}
const farOut = offsetLatLng(origin, 500, 0);
assert.ok(haversineM(origin, clampPosToRadius(origin, farOut, 200)) <= 200.5);

// Strict Min Players Validation Tests
assert.equal(sanitizeSettings({ gameMode: 'classic', minPlayers: 1 }).minPlayers, 2, 'Multiplayer minPlayers cannot be < 2');
assert.equal(sanitizeSettings({ gameMode: 'classic', minPlayers: 4 }).minPlayers, 4);
assert.equal(validateLobbyStart([{ id: '1', name: 'A' }], sanitizeSettings({ minPlayers: 2 })).ok, false);
assert.equal(validateLobbyStart([{ id: '1', name: 'A' }, { id: '2', name: 'B' }], sanitizeSettings({ minPlayers: 4 })).ok, false);
assert.equal(validateLobbyStart([{ id: '1', name: 'A' }, { id: '2', name: 'B' }], sanitizeSettings({ minPlayers: 2 })).ok, true);
assert.equal(circleGeoJSON(origin, 220).features[0].geometry.coordinates.length, 65);
assert.equal(circlePolygonGeoJSON(origin, 220, 32).features[0].geometry.coordinates[0].length, 33);
const coneRing = visionConeGeoJSON(origin, 90, 35, 60).features[0].geometry.coordinates[0];
assert.deepEqual(coneRing[0], coneRing[coneRing.length - 1]);
assert.ok(Math.abs(haversineM(origin, lerpLatLng(origin, east100, 0.5)) - 50) < 0.5);

const now = 1_700_000_000_000;
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 3, 0), now + 1000, 14), false);
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 50, 0), now + 1000, 14), true);
assert.equal(isSpeedTamper(origin, now, offsetLatLng(origin, 20, 0), now + 1000, 14, 25), false);

// ---------------------------------------------------------------------------
// 2. COTE Tactical Grid (A1..F6) & Designated Area Tests
// ---------------------------------------------------------------------------
const grid = buildTacticalGrid(origin, 220, 6);
assert.equal(grid.cells.length, 36);
assert.equal(grid.cells[0].id, 'A1');
assert.equal(grid.cells[35].id, 'F6');

const centerCell = getGridCellForPos(origin, grid);
assert.ok(centerCell && ['C3', 'C4', 'D3', 'D4'].includes(centerCell.id), `Origin should map to center cell, got ${centerCell?.id}`);
assert.equal(getGridCellForPos(offsetLatLng(origin, 800, 800), grid), null, 'Out-of-grid coordinate returns null');

const spot0 = pickDesignatedGridCell(grid, 0);
const spot1 = pickDesignatedGridCell(grid, 1);
assert.ok(spot0 && spot1 && spot0.id !== spot1.id, 'Designated Spot shifts across phases');

const gGeo = gridToGeoJSON(grid, { activeCellId: centerCell.id, designatedCellId: spot0.id, decoyCellIds: ['B2'] });
assert.equal(gGeo.lines.features.length, 14);
assert.equal(gGeo.cells.features.length, 36);
assert.equal(gGeo.cells.features.find((f) => f.properties.id === spot0.id).properties.kind, 'designated');
assert.equal(gGeo.cells.features.find((f) => f.properties.id === 'B2').properties.kind, 'decoy');

// ---------------------------------------------------------------------------
// 3. Mastermind Role (>= 4 Players) & Role Distribution Tests
// ---------------------------------------------------------------------------
assert.throws(() => assignMatchRoles([{ id: '1', name: 'Solo' }]), /At least 2/);
assert.equal(assignMatchRoles([{ id: '1', name: 'Solo' }], Math.random, { allowSolo: true }).length, 1);

const twoP = assignMatchRoles([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
assert.equal(twoP.filter((p) => p.role === 'shade').length, 1);
assert.equal(twoP.filter((p) => p.role === 'mastermind').length, 0, '2 players must not spawn Mastermind');

const threeP = assignMatchRoles([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
assert.equal(threeP.filter((p) => p.role === 'mastermind').length, 0, '3 players must not spawn Mastermind');

for (let i = 0; i < 15; i++) {
  const fourP = assignMatchRoles(Array.from({ length: 4 }, (_, k) => ({ id: `p${k}`, name: `P${k}` })));
  assert.equal(fourP.filter((p) => p.role === 'shade').length, 1, '4 players has 1 Shade');
  assert.equal(fourP.filter((p) => p.role === 'mastermind').length, 1, '4+ players unlocks 1 Mastermind');
  assert.equal(fourP.filter((p) => p.role === 'runner').length, 2, '4 players has 2 Runners');
}

const twentyP = assignMatchRoles(Array.from({ length: 20 }, (_, k) => ({ id: `p${k}`, name: `P${k}` })));
assert.equal(twentyP.filter((p) => p.role === 'shade').length, 3);
assert.equal(twentyP.filter((p) => p.role === 'mastermind').length, 1);

// ---------------------------------------------------------------------------
// 4. GPS Precision, Calibration & 10s/15s Watchdog
// ---------------------------------------------------------------------------
const gps = new GpsPrecisionFilter();
assert.equal(gps.ingest({ lat: 23.025, lng: 72.575, accuracy: 400, ts: now }).isCoarse, true);
assert.equal(gps.ingest({ lat: origin[0], lng: origin[1], accuracy: 6, ts: now + 2000 }).isCoarse, false);
assert.equal(gps.ingest({ lat: 23.05, lng: 72.60, accuracy: 160, ts: now + 4000 }).reason, 'coarse_spike_rejected');

const laptopRaw = [23.0400, 72.5900];
const hostTarget = offsetLatLng(origin, 3, 2);
gps.clearCalibration();
assert.equal(gps.setCalibrationOffset(hostTarget, laptopRaw), true);
const calFix = gps.ingest({ lat: laptopRaw[0], lng: laptopRaw[1], accuracy: 500, ts: now + 6000 });
assert.equal(calFix.calibrated, true);
assert.equal(formatAccuracyBadge(500, true).text, 'CALIBRATED');

const wd = new GpsOffWatchdog({ alertAtSec: 10, kickAtSec: 15 });
wd.reportLost(now, 'Location is OFF');
assert.equal(wd.evaluate(now + 10000).status, 'urgent');
assert.equal(wd.evaluate(now + 15000).shouldKick, true);
assert.equal(wd.reportAlive(), true);
assert.equal(wd.evaluate(now + 16000).status, 'ok');

// ---------------------------------------------------------------------------
// 5. Cookies, Strict CAPS Room Codes, Zones, Kill/Steal/Deposit, QR & Chat
// ---------------------------------------------------------------------------
assert.deepEqual(getCookie('wdn_auth_v2', 'wdn_auth_v2=%7B%22id%22%3A%22u1%22%7D'), { id: 'u1' });
assert.equal(isValidRoomCode('NIGHT-404A'), true);
assert.equal(isValidRoomCode('bad'), false);
assert.equal(normalizeRoomCode('  night404a  '), 'NIGHT-404A');
for (const mode of Object.keys(GAME_MODES)) {
  assert.equal(isValidRoomCode(generateRoomCode(mode)), true);
}
assert.equal(sanitizeSettings({ gameMode: 'zone_war', maxCap: 50, arenaRadiusM: 350 }).zoneComplexity, true);

const zonesP0 = buildArenaZones(origin, 400, 0);
assert.equal(zonesP0.length, 4);
assert.equal(getPlayerZone(zonesP0[0].center, zonesP0)?.id, 'ALPHA');
assert.equal(zonesToGeoJSON(zonesP0).features.length, 4);
const surgeZone = zonesP0.find((z) => z.state === ZONE_TYPES.SURGE);
assert.ok(haversineM(pickSurgeSpawnPoint(origin, 400, zonesP0), surgeZone.center) <= surgeZone.radiusM + 1);

assert.equal(getEffectiveRadius(15, 50, 10, 'tolerant'), 35);
const simPlayers = [
  { id: 's1', name: 'Shade', role: 'shade', pos: origin, accuracy: 8, pocket: 0, vaulted: 0, stateSeq: 0 },
  { id: 'r1', name: 'Runner1', role: 'runner', pos: offsetLatLng(origin, 12, 0), accuracy: 8, pocket: 2, vaulted: 0, stateSeq: 0 }
];
const simCoins = [];
assert.equal(findNearestCaptureTarget(simPlayers[0], simPlayers, 15, 'precise')?.player.id, 'r1');
assert.equal(applyCaptureEvent({ players: simPlayers, coins: simCoins, killerId: 's1', victimId: 'r1', captureRule: 'eliminate' }).ok, true);
assert.equal(simCoins.length, 2);

const thief = { id: 't1', name: 'Thief', role: 'runner', pos: origin, accuracy: 5, pocket: 1, vaulted: 2, stateSeq: 0 };
const rich = { id: 'v1', name: 'Rich', role: 'runner', pos: offsetLatLng(origin, 8, 0), accuracy: 5, pocket: 2, vaulted: 0, stateSeq: 0 };
assert.equal(findNearestStealTarget(thief, [thief, rich], 12, 'precise')?.player.id, 'v1');
assert.equal(applyStealEvent({ players: [thief, rich], thiefId: 't1', victimId: 'v1' }).ok, true);
assert.equal(applyDepositEvent({ player: thief, targetVaultCoins: 3 }).promoted, true);

assert.equal(generateQrMatrix('https://wilderness-in-the-dark-night.vercel.app/?room=NIGHT-404A').grid[4 * 4 + 9][8], 1);
assert.ok(generateQrSvg('NIGHT-404A').includes('<svg'));
assert.equal(Object.keys(NIGHT_THEMES).length, 4);
assert.ok(ICONS.crown.includes('<svg') && ICONS.zone.includes('<svg'));

const chatFeed = [];
assert.equal(appendChatMessage(chatFeed, { id: 'm1', senderId: 'u1', senderName: 'A', text: 'Ready!' }), true);
assert.equal(appendChatMessage(chatFeed, { id: 'm1', senderId: 'u1', senderName: 'A', text: 'Ready!' }), false);
assert.equal(playerMarkerHtml('mastermind', true, 0, 'Me').includes('YOU (MIND)'), true);
assert.equal(playerMarkerHtml('vip', false, 0, 'Kiyo', 0, false, 'A').includes('Kiyo · A VIP'), true);
assert.equal(playerMarkerHtml('runner', false, 1, 'Alex', 0, true).includes('COIN · Alex'), true);
assert.equal(playerMarkerHtml('runner', false, 1, '<script>xss</script>').includes('<script>'), false);
assert.ok(coinMarkerHtml(true).includes('SIGNAL?') && coinMarkerHtml(false, 42).includes('COIN · 42m') && coinMarkerHtml(false, 42).includes('clickable') && lootCrateHtml('LOOT').includes('LOOT') && vaultMarkerHtml('A', 60).includes('VAULT A · 60m') && gateMarkerHtml(true, 30).includes('ANYONE EXIT') && designatedSpotHtml('C4').includes('SPOT C4'));

// ---------------------------------------------------------------------------
// 5C. Game 3 (COTE Y3V3 Squad Exam) & Game 4 (PUBG Long-Range Ballistics)
// ---------------------------------------------------------------------------
const y3Roster = [
  { id: 'u1', clientId: 'c1', name: 'Kiyo', preferredTeam: 'A', preferredExamRole: 'vip' },
  { id: 'u1', clientId: 'c2', name: 'Horikita', preferredTeam: 'A', preferredExamRole: 'commander' },
  { id: 'u3', clientId: 'c3', name: 'Sudo', preferredTeam: 'A', preferredExamRole: 'guard' },
  { id: 'u4', clientId: 'c4', name: 'Ryuen', preferredTeam: 'B', preferredExamRole: 'vip' },
  { id: 'u5', clientId: 'c5', name: 'Albert', preferredTeam: 'B', preferredExamRole: 'guard' },
  { id: 'u6', clientId: 'c6', name: 'Ibuki', preferredTeam: 'B', preferredExamRole: 'commander' }
];
assert.equal(GAME_MODES.cote_y3v3.defaultMinPlayers, 6);
assert.equal(sanitizeSettings({ gameMode: 'cote_y3v3', durationMins: 90 }).durationMins, 30);
assert.equal(validateLobbyStart(y3Roster, sanitizeSettings({ gameMode: 'cote_y3v3', minPlayers: 6 })).ok, true);

const y3Teamed = assignExamTeams(y3Roster);
assert.equal(y3Teamed.filter((p) => p.team === 'A').length, 3);
assert.equal(y3Teamed.filter((p) => p.team === 'B').length, 3);
assert.equal(y3Teamed.find((p) => p.id === 'c1')?.isVip, true);
assert.equal(y3Teamed.find((p) => p.id === 'c2')?.isCommander, true);
assert.equal(y3Teamed.find((p) => p.id === 'c3')?.isGuard, true);

const y3Scores = { A: 0, B: 0 };
const vipB = y3Teamed.find((p) => p.team === 'B' && p.isVip);
const guardB = y3Teamed.find((p) => p.team === 'B' && p.isGuard);
const agentA = y3Teamed.find((p) => p.team === 'A');
vipB.pos = origin;
guardB.pos = offsetLatLng(origin, 10, 0);
assert.equal(isVipProtectedByGuard(vipB, y3Teamed, 20), true);
assert.equal(applyExamElimination({ players: y3Teamed, scores: y3Scores, attackerId: agentA.id, victimId: vipB.id }).reason, 'vip_guarded');
assert.equal(applyExamElimination({ players: y3Teamed, scores: y3Scores, attackerId: agentA.id, victimId: guardB.id }).pts, 45);
assert.equal(isVipProtectedByGuard(vipB, y3Teamed, 20), false);
assert.equal(applyExamElimination({ players: y3Teamed, scores: y3Scores, attackerId: agentA.id, victimId: vipB.id }).pts, 100);
assert.equal(y3Scores.A, 145);
assert.equal(awardSpotCapture({ scores: y3Scores, team: 'B', pts: 50 }).total, 50);
assert.equal(evaluateExamOutcome(agentA, y3Scores), 'ESCAPED');

// PUBG Real-Time Ballistics (No click-on-person; true angle + range check!)
const shooter = { id: 'p1', name: 'Sniper', pos: origin, hp: 100, armor: 50, kills: 0 };
const enemyEast = { id: 'p2', name: 'Target60', pos: offsetLatLng(origin, 60, 0), hp: 100, armor: 0 };
const enemyFar = { id: 'p3', name: 'Target120', pos: offsetLatLng(origin, 120, 0), hp: 100, armor: 0 };

// Off-angle shot (125 deg vs 90 deg East) must MISS!
assert.equal(resolveBallisticShot({ shooter, players: [shooter, enemyEast], aimHeadingDeg: 125, weapon: WEAPONS.carbine, now }).hit, false);
// Target at 120m out of M416 Carbine 85m range must MISS!
assert.equal(resolveBallisticShot({ shooter, players: [shooter, enemyFar], aimHeadingDeg: 90, weapon: WEAPONS.carbine, now }).hit, false);
// Target at 60m East within Carbine cone (90 deg) must HIT!
const carbineHit = resolveBallisticShot({ shooter, players: [shooter, enemyEast], aimHeadingDeg: 90, weapon: WEAPONS.carbine, now });
assert.equal(carbineHit.hit, true);
assert.ok(carbineHit.distM >= 59 && carbineHit.distM <= 61);
// Target at 120m East within AWM Sniper 140m range must HIT!
const sniperHit = resolveBallisticShot({ shooter, players: [shooter, enemyFar], aimHeadingDeg: 90, weapon: WEAPONS.sniper, now });
assert.equal(sniperHit.hit, true);
assert.equal(tracerLineGeoJSON(origin, 90, 140).features[0].geometry.coordinates.length, 2);
assert.ok(computeNextSafeZone(350, 350, 2) < computeNextSafeZone(350, 350, 1));

// ---------------------------------------------------------------------------
// 5B. Coin Keep (Second Game: Steal Loop, 30s GPS Hide, Global Shutdown & Loot)
// ---------------------------------------------------------------------------
const ckBase = Array.from({ length: 6 }, (_, i) => ({
  id: `ck${i}`,
  name: `Player${i}`,
  pos: offsetLatLng(origin, 100 + i * 20, 0),
  selfHideUsesLeft: 1,
  selfHideCooldownUntil: 0,
  gpsHiddenUntil: 0,
  globalShutdownCharges: 0,
  radarRevealCharges: 0,
  stealBoostCharges: 0
}));

// High scarcity coin ratio: 10 players + 'auto' => strictly 2 coins (1:5 ratio), no vaults!
assert.equal(computeRecommendedCoinCount(10, 5), 2);
assert.equal(computeRecommendedCoinCount(100, 5), 20);
const ckTenPlayers = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, name: `P${i}`, pos: origin }));
const ckAuto = assignInitialCoinHolders(ckTenPlayers, 'auto');
assert.equal(ckAuto.filter((p) => p.hasCoin).length, 2, '10 players must get strictly 2 scarce coins in auto ratio mode');

// 100-player scalability rules check
const hundredPlayers = Array.from({ length: 100 }, (_, i) => ({ id: `h${i}`, clientId: `hc${i}`, name: `Agent${i}` }));
const hundredRoles = assignMatchRoles(hundredPlayers, Math.random, { gameMode: 'classic' });
assert.equal(hundredRoles.length, 100);
assert.ok(hundredRoles.filter((p) => p.role === 'shade').length >= 10, 'Shades must scale proportionally for 100-player lobbies');

// Assign 3 coins for 6 players -> 3 distinct winners possible!
const ckPlayers = assignInitialCoinHolders(ckBase, 3);
assert.equal(ckPlayers.filter((p) => p.hasCoin).length, 3, 'Must assign exactly 3 coin holders');

const holder = ckPlayers.find((p) => p.hasCoin);
const chaser = ckPlayers.find((p) => !p.hasCoin);
holder.pos = origin;
chaser.pos = offsetLatLng(origin, 10, 0);

const nearHolder = findNearestCoinHolder(chaser, ckPlayers, 14);
assert.equal(nearHolder?.player.id, holder.id);
assert.equal(findNearestCoinHolder(holder, ckPlayers, 14), null, 'Coin holder cannot hold 2 coins');

// Steal transfers coin & sets 5s steal grace shield
const stealOk = applyCoinKeepSteal({ players: ckPlayers, thiefId: chaser.id, victimId: holder.id, now, stealGraceMs: 5000 });
assert.equal(stealOk.ok, true);
assert.equal(chaser.hasCoin, true);
assert.equal(holder.hasCoin, false);
assert.equal(
  applyCoinKeepSteal({ players: ckPlayers, thiefId: holder.id, victimId: chaser.id, now: now + 1000, stealGraceMs: 5000 }).reason,
  'steal_grace_active',
  'Cannot instant-steal back within 5s grace window'
);
assert.equal(evaluateCoinKeepOutcome(chaser), 'ESCAPED');
assert.equal(evaluateCoinKeepOutcome(holder), 'TIME EXPIRED');

// Self GPS Disable: 1 starting use, works even while holding coin, 30s + cooldown, capped at max 3!
const hide1 = activateSelfGpsHide(chaser, now, { durationSec: 30, cooldownSec: 45 });
assert.equal(hide1.ok, true);
assert.equal(hide1.usesLeft, 0);
assert.equal(hide1.hiddenUntil, now + 30000);
assert.equal(activateSelfGpsHide(chaser, now + 5000).reason, 'no_uses_left');

// Loot grants extra charge up to maxSelfHideUses (3), then falls back to Global Shutdown!
chaser.selfHideUsesLeft = 3;
const cappedLoot = rollRandomLootAbility(chaser, 3, () => 0.3); // picks 'self_hide' -> capped fallback
assert.equal(cappedLoot.cappedFallback, true);
assert.equal(chaser.selfHideUsesLeft, 3, 'Self GPS Hide must never exceed configured max 3');
assert.equal(chaser.globalShutdownCharges, 1, 'Overflow loot grants Global Shutdown');

const gs = activateGlobalGpsShutdown(chaser, now + 10000, 30);
assert.equal(gs.ok, true);
assert.equal(gs.chargesLeft, 0);
assert.equal(gs.shutdownUntil, now + 40000);

// Flexible duration & Coin Keep settings sanitization
const customCk = sanitizeSettings({
  gameMode: 'coin_keep',
  durationMins: 75,
  coinCount: 3,
  startSelfHideUses: 1,
  maxSelfHideUses: 3,
  lootIntervalMins: 15,
  zoneComplexity: true,
  zoneShiftSec: 60
});
assert.equal(customCk.durationMins, 75);
assert.equal(customCk.coinCount, 3);
assert.equal(customCk.lootIntervalMins, 15);
assert.equal(customCk.zoneShiftSec, 60);
assert.equal(assignMatchRoles(ckBase, Math.random, { gameMode: 'coin_keep' }).every((p) => p.role === 'runner'), true);

// ---------------------------------------------------------------------------
// 6. Admin Serverless Handler Tests
// ---------------------------------------------------------------------------
async function invokeHandler(fn, req) {
  let status = 0, headers = {}, body = '';
  await fn(req, { writeHead(s, h = {}) { status = s; headers = h; }, end(b = '') { body = b; } });
  return { status, headers, json: JSON.parse(body || '{}') };
}
process.env.ADMIN_PASSCODE = 'test-passcode';
const goodPass = await invokeHandler(adminHandler, { method: 'POST', body: { email: 'admin@night.app', passcode: 'test-passcode' } });
assert.equal(goodPass.status, 200);
assert.equal(goodPass.json.isAdmin, true);
delete process.env.ADMIN_PASSCODE;

// ---------------------------------------------------------------------------
// 7. I18N, HTML, SW & Single-Server React UI Route Checks
// ---------------------------------------------------------------------------
const enKeys = Object.keys(I18N.en).sort();
assert.deepEqual(Object.keys(I18N.hi).sort(), enKeys);
assert.deepEqual(Object.keys(I18N.gu).sort(), enKeys);
assert.ok(enKeys.includes('mastermind'));

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.ok(html.includes('id="root"') && html.includes('/src/main.js'), 'Inbuilt React mount must exist');

const swText = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
for (const m of swText.matchAll(/'(\/[^']+)'/g)) {
  if (m[1] === '/') continue;
  assert.equal(fs.existsSync(path.join(root, m[1].replace(/^\//, ''))), true, `SW path missing: ${m[1]}`);
}

let cfgStatus = 0;
configHandler({}, { writeHead(s) { cfgStatus = s; }, end() {} });
assert.equal(cfgStatus, 200);

const testPort = 3459;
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
    ['/src/utils/grid.js', 'application/javascript'],
    ['/src/utils/coin-keep.js', 'application/javascript'],
    ['/src/utils/team-exam.js', 'application/javascript'],
    ['/src/utils/ballistics.js', 'application/javascript'],
    ['/src/ui/react-env.js', 'application/javascript'],
    ['/src/ui/App.js', 'application/javascript'],
    ['/src/ui/AuthAndHub.js', 'application/javascript'],
    ['/src/ui/LobbyFlows.js', 'application/javascript'],
    ['/src/ui/GameScreen.js', 'application/javascript'],
    ['/src/ui/Modals.js', 'application/javascript'],
    ['/src/ui/GameEngine.js', 'application/javascript'],
    ['/api/config', 'application/json'],
    ['/api/admin', 'application/json']
  ];
  for (const [route, expectedMime] of routes) {
    const res = await fetch(`http://localhost:${testPort}${route}`);
    assert.equal(res.status, 200, `GET ${route} failed with ${res.status}`);
    assert.ok((res.headers.get('content-type') || '').includes(expectedMime));
  }
  console.log('Checking RoomStore & Fastify+WebSocket Multiplayer APIs...');
  const rs = new RoomStore();
  const hugeAvatar = 'data:image/jpeg;base64,' + 'A'.repeat(2000);
  const j1 = rs.join({
    roomCode: 'COTE-777X',
    player: { id: 'u1', clientId: 'tab-a', name: 'Host', avatar: hugeAvatar, isHost: true },
    isHost: true,
    settings: { gameMode: 'cote_y3v3', minPlayers: 6 }
  });
  assert.equal(j1.roster.length, 1);
  assert.equal(j1.roster[0].avatar, '', 'Oversized base64 avatar must be stripped from realtime roster');

  const j2 = rs.join({
    roomCode: 'COTE-777X',
    player: { id: 'u1', clientId: 'tab-b', name: 'Phone', isHost: false },
    isHost: false
  });
  assert.equal(j2.roster.length, 2, 'Two devices with same user account must both appear in roster');

  const syncEv = rs.sync({
    roomCode: 'COTE-777X',
    clientId: 'tab-a',
    event: { type: 'lobby_chat', senderClientId: 'tab-a', msg: { id: 'm1', text: 'Go!' } },
    sinceSeq: 0
  });
  assert.equal(syncEv.seq, 1);
  const pollB = rs.sync({ roomCode: 'COTE-777X', clientId: 'tab-b', sinceSeq: 0 });
  assert.equal(pollB.events.length, 1);
  assert.equal(pollB.events[0].type, 'lobby_chat');

  const afterLeave = rs.leave({ roomCode: 'COTE-777X', clientId: 'tab-a' });
  assert.equal(afterLeave.roster.length, 1);
  assert.equal(afterLeave.roster[0].isHost, true, 'Host role must promote automatically when host leaves');

  // Test Fastify HTTP + WebSocket multiplayer sync against live spawned server
  const healthRes = await fetch(`http://localhost:${testPort}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.engine, 'fastify');
  assert.equal(healthJson.ws, true);

  const apiJoin1 = await fetch(`http://localhost:${testPort}/api/room/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomCode: 'FAST-100A', isHost: true, player: { clientId: 'c1', name: 'Alpha', isHost: true }, settings: { minPlayers: 2 } })
  }).then((r) => r.json());
  assert.equal(apiJoin1.roster.length, 1);

  // Two live WebSocket clients join FAST-100A and receive instant pub/sub event
  const ws1 = new WebSocket(`ws://localhost:${testPort}/ws/room?room=FAST-100A&clientId=c1`);
  const ws2 = new WebSocket(`ws://localhost:${testPort}/ws/room?room=FAST-100A&clientId=c2`);
  await Promise.all([
    new Promise((res) => ws1.once('open', res)),
    new Promise((res) => ws2.once('open', res))
  ]);

  const got2PlayersOnWs1 = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('WS roster sync timeout')), 3000);
    ws1.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.kind === 'roster' && Array.isArray(m.roster) && m.roster.length === 2) {
        clearTimeout(t);
        resolve(m.roster);
      }
    });
  });

  ws1.send(JSON.stringify({ kind: 'join', clientId: 'c1', player: { clientId: 'c1', name: 'Alpha', isHost: true } }));
  ws2.send(JSON.stringify({ kind: 'join', clientId: 'c2', player: { clientId: 'c2', name: 'Bravo', isHost: false } }));
  const syncedRoster = await got2PlayersOnWs1;
  assert.equal(syncedRoster.length, 2, 'WS must sync second player to host instantly');

  const gotBroadcastOnWs2 = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('WS broadcast timeout')), 3000);
    ws2.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.kind === 'event' && m.payload?.type === 'countdown_skip') {
        clearTimeout(t);
        resolve(m.payload);
      }
    });
  });
  ws1.send(JSON.stringify({ kind: 'event', clientId: 'c1', payload: { type: 'countdown_skip', matchId: 'm-1' } }));
  const bcast = await gotBroadcastOnWs2;
  assert.equal(bcast.matchId, 'm-1');
  ws1.close();
  ws2.close();

  // Check Vercel serverless /api/room handler compatibility
const vercelRoomOut = await invokeHandler(roomHandler, {
    method: 'POST',
    body: { action: 'join', roomCode: 'VERC-200B', isHost: true, player: { clientId: 'vc1', name: 'Edge', isHost: true } }
  });
  assert.equal(vercelRoomOut.status, 200);
  assert.equal(vercelRoomOut.json.roster.length, 1);

  // Mid-game player leave & Host migration edge-case tests across all 4 modes
  const ckLeave = applyPlayerDisconnect({
    players: [
      { id: 'p1', name: 'HostHolder', isHost: true, hasCoin: true, pocket: 1 },
      { id: 'p2', name: 'Chaser', isHost: false, hasCoin: false, pocket: 0 },
      { id: 'p3', name: 'Runner3', isHost: false, hasCoin: false, pocket: 0 }
    ],
    coins: [],
    leaverId: 'p1',
    gameMode: 'coin_keep',
    wasHost: true
  });
  assert.equal(ckLeave.nextHostId, 'p2');
  assert.equal(ckLeave.players.find((p) => p.id === 'p2')?.isHost, true);
  assert.equal(ckLeave.players.some((p) => p.hasCoin), true, 'Coin Keep must never lose coin when holder leaves');

  const classicShadeLeave = applyPlayerDisconnect({
    players: [
      { id: 's1', name: 'Shade', role: 'shade', pocket: 0, pos: origin },
      { id: 'r1', name: 'R1', role: 'runner', pocket: 2, pos: east100 },
      { id: 'r2', name: 'R2', role: 'runner', pocket: 0, pos: origin }
    ],
    coins: [],
    leaverId: 's1',
    gameMode: 'classic'
  });
  assert.equal(classicShadeLeave.players.some((p) => p.role === 'shade'), true, 'Leaving Shade promotes a survivor');

  const y3VipLeave = applyPlayerDisconnect({
    players: [
      { id: 'a1', name: 'VipA', team: 'A', role: 'vip', isVip: true },
      { id: 'a2', name: 'GuardA', team: 'A', role: 'guard', isGuard: true },
      { id: 'b1', name: 'VipB', team: 'B', role: 'vip', isVip: true }
    ],
    leaverId: 'a1',
    gameMode: 'cote_y3v3'
  });
  assert.equal(y3VipLeave.players.find((p) => p.id === 'a2')?.isVip, true, 'Teammate Guard promotes to VIP when VIP leaves');
  const y3Forfeit = applyPlayerDisconnect({
    players: [{ id: 'a2', name: 'VipA', team: 'A', role: 'vip', isVip: true }, { id: 'b1', name: 'VipB', team: 'B', role: 'vip', isVip: true }],
    leaverId: 'b1',
    gameMode: 'cote_y3v3'
  });
  assert.equal(y3Forfeit.winnerTeam, 'A', 'Team wins by forfeit if all opponents leave');

  const pubgLeave = applyPlayerDisconnect({
    players: [{ id: 'p1', name: 'A', role: 'runner', hp: 90 }, { id: 'p2', name: 'B', role: 'runner', hp: 80 }],
    leaverId: 'p2',
    gameMode: 'pubg_royale'
  });
  assert.equal(pubgLeave.lastSurvivorId, 'p1');

  console.log('ALL COTE GRID, MASTERMIND, FASTIFY+WS & INBUILT REACT UI TESTS PASSED.');
} finally {
  srv.kill();
}
