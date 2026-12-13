// Pure game logic: strict room code validation, game modes (Wilderness + Coin Keep), Mastermind role (>=4 players), capture/steal/deposit reducers.

import { haversineM, offsetLatLng } from './geo.js';

export const GAME_MODES = {
  classic: {
    id: 'classic',
    title: 'WILDERNESS NIGHT',
    subtitle: '3-Coin Heist, Vaults & 30s Extraction Gate',
    badge: 'COTE GRID · 2–100',
    defaultDuration: 60,
    defaultRadius: 220,
    zoneComplexity: false
  },
  coin_keep: {
    id: 'coin_keep',
    title: 'COIN KEEP: STEAL LOOP',
    subtitle: 'Steal the Coin! Hold till timer ends to win. 30s GPS Hide, Global Blackout & 15m Loot.',
    badge: 'SECOND GAME · 1–5 COINS',
    defaultDuration: 30,
    defaultRadius: 250,
    zoneComplexity: false
  },
  zone_war: {
    id: 'zone_war',
    title: 'SECTOR ZERO: ZONE WAR',
    subtitle: 'Large-Arena 4-Zone Control, Storm Hazards & Mastermind',
    badge: 'ZONE COMPLEXITY',
    defaultDuration: 40,
    defaultRadius: 350,
    zoneComplexity: true
  },
  blitz: {
    id: 'blitz',
    title: 'MIDNIGHT BLITZ',
    subtitle: 'High-Speed 20m Sprint, Rapid Drops & Tight Grid',
    badge: 'FAST SPRINT',
    defaultDuration: 20,
    defaultRadius: 150,
    zoneComplexity: false
  },
  solo_drill: {
    id: 'solo_drill',
    title: 'SHADOW RADAR DRILL',
    subtitle: 'Solo / Practice 2.5D GPS Recon with Live Bot Shade',
    badge: 'SOLO / 1+ PLAYER',
    defaultDuration: 20,
    defaultRadius: 220,
    zoneComplexity: true
  }
};

export const DEFAULT_SETTINGS = {
  gameMode: 'classic',
  matchName: 'Special Exam: Island',
  terrain: 'ground',
  durationMins: 60,
  maxCap: 20,
  arenaRadiusM: 220,
  captureRule: 'eliminate', // 'eliminate' | 'convert'
  gpsMode: 'precise',       // 'precise' | 'tolerant'
  zoneComplexity: false,
  zoneShiftSec: 90,
  allowSkipTimer: true,
  // Coin Keep (Second Game) Settings
  coinCount: 1,
  startSelfHideUses: 1,
  maxSelfHideUses: 3,
  selfHideCooldownSec: 45,
  lootIntervalMins: 15
};

export const ROOM_CODE_REGEX = /^[A-Z]{3,6}-[A-Z0-9]{3,5}$/;

export function isValidRoomCode(code) {
  return ROOM_CODE_REGEX.test(String(code || '').trim().toUpperCase());
}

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
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
  if (!cleaned.includes('-') && /^[A-Z]{3,6}[0-9][A-Z0-9]{2,4}$/.test(cleaned)) {
    const idx = cleaned.search(/[0-9]/);
    if (idx >= 3 && idx <= 6) {
      return `${cleaned.slice(0, idx)}-${cleaned.slice(idx)}`;
    }
  }
  return cleaned;
}

export function generateRoomCode(gameMode = 'classic', rng = Math.random) {
  const prefixMap = {
    classic: 'NIGHT',
    coin_keep: 'COINS',
    zone_war: 'ZONE',
    blitz: 'BLITZ',
    solo_drill: 'DRILL'
  };
  const prefix = prefixMap[gameMode] || 'NIGHT';
  const num = Math.floor(100 + rng() * 900);
  const suffix = String.fromCharCode(65 + Math.floor(rng() * 26));
  return `${prefix}-${num}${suffix}`;
}

export function sanitizeSettings(raw = {}) {
  const gameMode = GAME_MODES[raw.gameMode] ? raw.gameMode : 'classic';
  const terrain = raw.terrain === 'chali' ? 'chali' : 'ground';

  // Flexible duration (supports custom 3..120 mins!)
  const parsedDur = Number(raw.durationMins);
  const durationMins = Number.isFinite(parsedDur) && parsedDur >= 3 && parsedDur <= 120
    ? Math.round(parsedDur)
    : (GAME_MODES[gameMode]?.defaultDuration || 60);

  const maxCap = [20, 50, 100].includes(Number(raw.maxCap)) ? Number(raw.maxCap) : 20;
  const arenaRadiusM = [150, 220, 250, 350, 500].includes(Number(raw.arenaRadiusM))
    ? Number(raw.arenaRadiusM)
    : terrain === 'chali' ? 280 : 220;
  const captureRule = raw.captureRule === 'convert' ? 'convert' : 'eliminate';
  const gpsMode = raw.gpsMode === 'tolerant' ? 'tolerant' : 'precise';
  const zoneComplexity = raw.zoneComplexity !== undefined
    ? Boolean(raw.zoneComplexity)
    : (gameMode === 'zone_war' || maxCap >= 50 || arenaRadiusM >= 350);
  const zoneShiftSec = [60, 90, 120].includes(Number(raw.zoneShiftSec)) ? Number(raw.zoneShiftSec) : 90;
  const allowSkipTimer = raw.allowSkipTimer !== false;
  const matchName = String(raw.matchName || GAME_MODES[gameMode]?.title || 'Special Exam').trim().slice(0, 28) || 'Special Exam';

  // Coin Keep settings
  const coinCount = Math.max(1, Math.min(5, Math.round(Number(raw.coinCount) || 1)));
  const maxSelfHideUses = Math.max(1, Math.min(5, Math.round(Number(raw.maxSelfHideUses) || 3)));
  const startSelfHideUses = Math.max(1, Math.min(maxSelfHideUses, Math.round(Number(raw.startSelfHideUses) || 1)));
  const selfHideCooldownSec = [30, 45, 60].includes(Number(raw.selfHideCooldownSec)) ? Number(raw.selfHideCooldownSec) : 45;
  const lootIntervalMins = [2, 5, 10, 15].includes(Number(raw.lootIntervalMins)) ? Number(raw.lootIntervalMins) : 15;

  return {
    gameMode,
    matchName,
    terrain,
    durationMins,
    maxCap,
    arenaRadiusM,
    captureRule,
    gpsMode,
    zoneComplexity,
    zoneShiftSec,
    allowSkipTimer,
    coinCount,
    startSelfHideUses,
    maxSelfHideUses,
    selfHideCooldownSec,
    lootIntervalMins
  };
}

export function assignMatchRoles(roster, rng = Math.random, { allowSolo = false, gameMode = 'classic' } = {}) {
  if (!Array.isArray(roster) || (!allowSolo && roster.length < 2) || roster.length < 1) {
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
  if (!allowSolo && unique.length < 2) {
    throw new Error('At least 2 distinct players are required');
  }

  // Coin Keep has symmetric steal-loop players (no Shades/Mastermind)
  if (gameMode === 'coin_keep') {
    return unique.map((p) => ({ id: p.id, name: p.name, role: 'runner' }));
  }

  if (allowSolo && unique.length === 1) {
    return [{ id: unique[0].id, name: unique[0].name, role: 'runner' }];
  }

  const shadeCount = unique.length >= 20 ? 3 : unique.length >= 9 ? 2 : 1;
  const hasMastermind = unique.length >= 4;

  const indices = unique.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }

  const shadeIdxSet = new Set(indices.slice(0, shadeCount));
  const mastermindIdx = hasMastermind ? indices[shadeCount] : -1;

  return unique.map((p, idx) => ({
    id: p.id,
    name: p.name,
    role: shadeIdxSet.has(idx) ? 'shade' : idx === mastermindIdx ? 'mastermind' : 'runner'
  }));
}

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
