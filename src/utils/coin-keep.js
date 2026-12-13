// Coin Keep ("Steal the Loop") Pure Game Engine:
// - Random initial Coin Holder(s) assignment (1..5 coins; up to N winners!)
// - Steal-the-loop transfer with brief steal-grace shield
// - Self GPS Disable (30s hide, configurable start/max uses & cooldown, even while holding a coin)
// - Global GPS Shutdown (30s total radar blackout)
// - 15-min (configurable) Mystery Loot Crates granting random abilities

export const LOOT_ABILITIES = [
  { id: 'global_shutdown', label: 'Global GPS Shutdown (30s)', desc: 'Blacks out everyone’s GPS radar for 30s!' },
  { id: 'self_hide', label: '+1 Personal GPS Hide (30s)', desc: 'Adds +1 self GPS hide charge (up to max cap).' },
  { id: 'radar_reveal', label: 'Deep Radar Reveal (12s)', desc: 'Exposes even hidden Coin Holders for 12s!' },
  { id: 'steal_boost', label: 'Long-Reach Steal (+10m)', desc: 'Expands steal range by +10m for 25s!' }
];

export function computeRecommendedCoinCount(playerCount, ratioPerCoin = 5) {
  const n = Math.max(1, Number(playerCount) || 1);
  // High scarcity ratio: e.g. 10 players -> 2 coins (1:5), 2-9 -> 1 coin, 50 -> 10 coins
  return Math.max(1, Math.min(n - 1 || 1, Math.floor(n / ratioPerCoin)));
}

export function assignInitialCoinHolders(players, coinCount = 'auto', rng = Math.random) {
  const requested = (coinCount === 'auto' || coinCount === undefined || coinCount === null)
    ? computeRecommendedCoinCount(players.length, 5)
    : Number(coinCount);
  const maxAllowed = players.length >= 4 ? Math.max(1, Math.floor(players.length / 2)) : players.length;
  const count = Math.max(1, Math.min(maxAllowed, Math.round(requested) || 1));
  const indices = players.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  const holderSet = new Set(indices.slice(0, count));
  return players.map((p, idx) => ({
    ...p,
    hasCoin: holderSet.has(idx),
    pocket: holderSet.has(idx) ? 1 : 0,
    stealGraceUntil: 0
  }));
}

export function applyCoinKeepSteal({ players, thiefId, victimId, now = Date.now(), stealGraceMs = 5000 }) {
  const thief = players.find((p) => p.id === thiefId);
  const victim = players.find((p) => p.id === victimId);

  if (!thief || !victim || thief.id === victim.id) return { ok: false, reason: 'invalid_players' };
  if (!victim.hasCoin) return { ok: false, reason: 'victim_has_no_coin' };
  if (thief.hasCoin) return { ok: false, reason: 'thief_already_holds_coin' };
  if ((victim.stealGraceUntil || 0) > now) return { ok: false, reason: 'steal_grace_active' };

  victim.hasCoin = false;
  victim.pocket = 0;
  victim.stateSeq = (victim.stateSeq || 0) + 1;

  thief.hasCoin = true;
  thief.pocket = 1;
  thief.stealGraceUntil = now + stealGraceMs;
  thief.stateSeq = (thief.stateSeq || 0) + 1;

  return { ok: true, thief, victim };
}

export function findNearestCoinHolder(me, players, baseRadiusM = 14) {
  if (!me || me.hasCoin) return null;
  let best = null;
  let bestDist = Infinity;
  const R = 6371000;

  for (const p of players) {
    if (p.id === me.id || !p.hasCoin || !p.pos || !me.pos) continue;
    const dLat = ((p.pos[0] - me.pos[0]) * Math.PI) / 180;
    const dLon = ((p.pos[1] - me.pos[1]) * Math.PI) / 180;
    const lat1 = (me.pos[0] * Math.PI) / 180;
    const lat2 = (p.pos[0] * Math.PI) / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    const d = 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    if (d <= baseRadiusM && d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best ? { player: best, dist: bestDist } : null;
}

export function activateSelfGpsHide(player, now = Date.now(), { durationSec = 30, cooldownSec = 45 } = {}) {
  if (!player) return { ok: false, reason: 'no_player' };
  if ((player.selfHideUsesLeft || 0) <= 0) return { ok: false, reason: 'no_uses_left' };
  if ((player.selfHideCooldownUntil || 0) > now) return { ok: false, reason: 'cooldown_active' };

  player.selfHideUsesLeft -= 1;
  player.gpsHiddenUntil = now + durationSec * 1000;
  player.selfHideCooldownUntil = now + (durationSec + cooldownSec) * 1000;
  player.stateSeq = (player.stateSeq || 0) + 1;
  return { ok: true, usesLeft: player.selfHideUsesLeft, hiddenUntil: player.gpsHiddenUntil };
}

export function activateGlobalGpsShutdown(player, now = Date.now(), durationSec = 30) {
  if (!player) return { ok: false, reason: 'no_player' };
  if ((player.globalShutdownCharges || 0) <= 0) return { ok: false, reason: 'no_charges' };

  player.globalShutdownCharges -= 1;
  player.stateSeq = (player.stateSeq || 0) + 1;
  return {
    ok: true,
    chargesLeft: player.globalShutdownCharges,
    shutdownUntil: now + durationSec * 1000
  };
}

export function rollRandomLootAbility(player, maxSelfHideUses = 3, rng = Math.random) {
  const pool = [...LOOT_ABILITIES];
  const pick = pool[Math.floor(rng() * pool.length)];

  if (!player) return { ability: pick, applied: false };

  if (pick.id === 'self_hide') {
    const current = player.selfHideUsesLeft || 0;
    if (current < maxSelfHideUses) {
      player.selfHideUsesLeft = current + 1;
    } else {
      // If already at max self-hide cap, grant Global Shutdown so loot is never wasted!
      player.globalShutdownCharges = (player.globalShutdownCharges || 0) + 1;
      return { ability: LOOT_ABILITIES[0], applied: true, cappedFallback: true };
    }
  } else if (pick.id === 'global_shutdown') {
    player.globalShutdownCharges = (player.globalShutdownCharges || 0) + 1;
  } else if (pick.id === 'radar_reveal') {
    player.radarRevealCharges = (player.radarRevealCharges || 0) + 1;
  } else if (pick.id === 'steal_boost') {
    player.stealBoostCharges = (player.stealBoostCharges || 0) + 1;
  }

  player.stateSeq = (player.stateSeq || 0) + 1;
  return { ability: pick, applied: true, cappedFallback: false };
}

export function evaluateCoinKeepOutcome(player) {
  return player?.hasCoin ? 'ESCAPED' : 'TIME EXPIRED';
}
