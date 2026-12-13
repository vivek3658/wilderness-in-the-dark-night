// Pure game logic: lobby validation, role assignment, capture/kill/steal/deposit state transitions.

import { haversineM, offsetLatLng } from './geo.js';

export const DEFAULT_SETTINGS = {
  matchName: 'Midnight Heist',
  terrain: 'ground',
  durationMins: 60,
  maxCap: 20,
  arenaRadiusM: 220,
  captureRule: 'eliminate', // 'eliminate' | 'convert'
  gpsMode: 'precise',       // 'precise' | 'tolerant'
  allowSkipTimer: true
};

export function normalizeRoomCode(input) {
  if (!input || typeof input !== 'string') return '';
  let raw = input.trim();
  try {
    if (/^https?:\/\//i.test(raw) || raw.includes('room=')) {
      const parsed = new URL(raw.startsWith('http') ? raw : `https://dummy.local/${raw.replace(/^\/+/, '')}`);
      const roomParam = parsed.searchParams.get('room');
      if (roomParam) raw = roomParam;
    }
  } catch {
    const match = raw.match(/room=([A-Za-z0-9_-]+)/i);
    if (match) raw = match[1];
  }
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 14);
}

export function generateRoomCode(rng = Math.random) {
  const num = Math.floor(100 + rng() * 900);
  const suffix = String.fromCharCode(65 + Math.floor(rng() * 26));
  return `NIGHT-${num}${suffix}`;
}

export function sanitizeSettings(raw = {}) {
  const terrain = raw.terrain === 'chali' ? 'chali' : 'ground';
  const durationMins = [20, 40, 60].includes(Number(raw.durationMins)) ? Number(raw.durationMins) : 60;
  const maxCap = [20, 50, 100].includes(Number(raw.maxCap)) ? Number(raw.maxCap) : 20;
  const arenaRadiusM = [150, 220, 350, 500].includes(Number(raw.arenaRadiusM))
    ? Number(raw.arenaRadiusM)
    : terrain === 'chali' ? 280 : 220;
  const captureRule = raw.captureRule === 'convert' ? 'convert' : 'eliminate';
  const gpsMode = raw.gpsMode === 'tolerant' ? 'tolerant' : 'precise';
  const allowSkipTimer = raw.allowSkipTimer !== false;
  const matchName = String(raw.matchName || 'Midnight Heist').trim().slice(0, 28) || 'Midnight Heist';

  return { matchName, terrain, durationMins, maxCap, arenaRadiusM, captureRule, gpsMode, allowSkipTimer };
}

export function assignMatchRoles(roster, rng = Math.random) {
  if (!Array.isArray(roster) || roster.length < 2) {
    throw new Error('At least 2 players are required to start a match');
  }
  const unique = [];
  const seen = new Set();
  for (const r of roster) {
    if (r?.id && !seen.has(r.id)) {
      seen.add(r.id);
      unique.push(r);
    }
  }
  if (unique.length < 2) {
    throw new Error('At least 2 distinct players are required');
  }

  // 1 Shade for 2-8 players, 2 Shades for 9-19, 3 Shades for 20+
  const shadeCount = unique.length >= 20 ? 3 : unique.length >= 9 ? 2 : 1;
  const indices = unique.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  const shadeIdxSet = new Set(indices.slice(0, shadeCount));

  return unique.map((p, idx) => ({
    id: p.id,
    name: p.name,
    role: shadeIdxSet.has(idx) ? 'shade' : 'runner'
  }));
}

/**
 * Computes effective interaction radius factoring in device GPS accuracy when needed.
 */
export function getEffectiveRadius(baseRadiusM, myAccuracyM = 0, targetAccuracyM = 0, gpsMode = 'precise') {
  const combinedAcc = Math.max(myAccuracyM || 0, targetAccuracyM || 0);
  if (gpsMode === 'tolerant') {
    return baseRadiusM + Math.min(25, Math.max(0, combinedAcc * 0.4));
  }
  return baseRadiusM + Math.min(8, Math.max(0, combinedAcc * 0.25));
}

export function findNearestCaptureTarget(me, players, baseRadiusM = 15, gpsMode = 'precise') {
  if (!me || me.role !== 'shade') return null;
  let best = null;
  let bestDist = Infinity;

  for (const p of players) {
    if (p.id === me.id) continue;
    if (p.role === 'shade' || p.role === 'captured' || p.role === 'overwatch' || p.role === 'escaped') continue;
    const d = haversineM(me.pos, p.pos);
    const limit = getEffectiveRadius(baseRadiusM, me.accuracy, p.accuracy, gpsMode);
    if (d <= limit && d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

export function findNearestStealTarget(me, players, baseRadiusM = 12, gpsMode = 'precise') {
  if (!me || me.role === 'shade' || me.role === 'captured' || me.role === 'overwatch') return null;
  let best = null;
  let bestDist = Infinity;

  for (const p of players) {
    if (p.id === me.id) continue;
    if (p.role === 'captured' || p.role === 'overwatch' || p.role === 'escaped') continue;
    if ((p.pocket || 0) <= 0) continue;
    const d = haversineM(me.pos, p.pos);
    const limit = getEffectiveRadius(baseRadiusM, me.accuracy, p.accuracy, gpsMode);
    if (d <= limit && d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

/**
 * Pure reducer for applying a capture/kill event consistently across Host & all Clients.
 */
export function applyCaptureEvent({ players, coins, killerId, victimId, captureRule = 'eliminate', now = Date.now(), rng = Math.random }) {
  const victim = players.find((p) => p.id === victimId);
  if (!victim || victim.role === 'captured' || victim.role === 'escaped' || victim.role === 'overwatch') {
    return { ok: false, droppedCoins: [] };
  }

  const droppedCoins = [];
  const dropCount = victim.pocket || 0;
  for (let i = 0; i < dropCount; i++) {
    const dropped = {
      id: Number(`${now}${i}`),
      pos: offsetLatLng(victim.pos, (rng() - 0.5) * 14, (rng() - 0.5) * 14)
    };
    coins.push(dropped);
    droppedCoins.push(dropped);
  }

  victim.pocket = 0;
  victim.role = captureRule === 'convert' ? 'shade' : 'captured';
  victim.capturedBy = killerId;
  victim.stateSeq = (victim.stateSeq || 0) + 1;

  return { ok: true, victim, droppedCoins, newRole: victim.role };
}

/**
 * Pure reducer for applying a steal event consistently across Host & all Clients.
 */
export function applyStealEvent({ players, thiefId, victimId }) {
  const thief = players.find((p) => p.id === thiefId);
  const victim = players.find((p) => p.id === victimId);
  if (!thief || !victim || (victim.pocket || 0) <= 0) {
    return { ok: false };
  }
  victim.pocket = Math.max(0, victim.pocket - 1);
  thief.pocket = (thief.pocket || 0) + 1;
  victim.stateSeq = (victim.stateSeq || 0) + 1;
  thief.stateSeq = (thief.stateSeq || 0) + 1;
  return { ok: true, thief, victim };
}

/**
 * Pure reducer for depositing pocket coins into a Vault.
 */
export function applyDepositEvent({ player, targetVaultCoins = 3 }) {
  if (!player || (player.pocket || 0) <= 0) return { ok: false, promoted: false };
  player.vaulted = Math.min(targetVaultCoins, (player.vaulted || 0) + player.pocket);
  player.pocket = 0;
  const promoted = player.vaulted >= targetVaultCoins && player.role !== 'vanguard';
  if (promoted) {
    player.role = 'vanguard';
  }
  player.stateSeq = (player.stateSeq || 0) + 1;
  return { ok: true, promoted, vaulted: player.vaulted };
}
