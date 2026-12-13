// Pure, Deterministic Mid-Game Player Leave & Host Migration Reducers
// Handles Host failover, Coin Keep coin transfer, Classic coin drop / Shade promotion,
// COTE Y3V3 VIP promotion & team forfeit, and PUBG last-survivor victory cleanly.

export function electNextHostId(players = []) {
  const active = players.filter((p) => p && !p.isBot && p.role !== 'captured');
  const pool = active.length ? active : players.filter((p) => p && !p.isBot);
  if (!pool.length) return null;
  const sorted = [...pool].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return sorted[0].id;
}

export function applyPlayerDisconnect({
  players = [],
  coins = [],
  leaverId,
  gameMode = 'classic',
  wasHost = false
}) {
  const leaver = players.find((p) => p.id === leaverId);
  const remaining = players.filter((p) => p.id !== leaverId);
  const actions = [];

  if (!leaver) {
    return { players: remaining, coins, actions, nextHostId: null, winnerTeam: null, lastSurvivorId: null };
  }

  // Deterministic host failover when the current Host leaves
  let nextHostId = null;
  if (wasHost || leaver.isHost) {
    nextHostId = electNextHostId(remaining);
    if (nextHostId) {
      for (const p of remaining) p.isHost = (p.id === nextHostId);
      actions.push({ kind: 'host_migrated', nextHostId });
    }
  }

  if (gameMode === 'coin_keep') {
    // Critical: If the Coin Holder leaves, never let the scarce coin disappear from the game!
    if (leaver.hasCoin) {
      const eligible = remaining
        .filter((p) => !p.hasCoin && !p.isBot)
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (eligible.length > 0) {
        const successor = eligible[0];
        successor.hasCoin = true;
        successor.pocket = 1;
        successor.stealGraceUntil = Date.now() + 5000;
        successor.stateSeq = (successor.stateSeq || 0) + 1;
        actions.push({ kind: 'coin_reassigned', playerId: successor.id, name: successor.name });
      }
    }
    if (remaining.length === 1) {
      remaining[0].hasCoin = true;
      remaining[0].pocket = 1;
      return { players: remaining, coins, actions, nextHostId, winnerTeam: null, lastSurvivorId: remaining[0].id };
    }
    return { players: remaining, coins, actions, nextHostId, winnerTeam: null, lastSurvivorId: null };
  }

  if (gameMode === 'cote_y3v3') {
    // If a team's VIP leaves, promote a remaining teammate (prefer Guard, else Commander/Agent)
    if (leaver.isVip && leaver.team) {
      const teammates = remaining
        .filter((p) => p.team === leaver.team && p.role !== 'captured')
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (teammates.length > 0) {
        const promo = teammates.find((p) => p.isGuard) || teammates[0];
        promo.isVip = true;
        promo.isGuard = false;
        promo.role = 'vip';
        actions.push({ kind: 'vip_promoted', team: leaver.team, playerId: promo.id, name: promo.name });
      }
    }
    const activeA = remaining.filter((p) => p.team === 'A' && p.role !== 'captured');
    const activeB = remaining.filter((p) => p.team === 'B' && p.role !== 'captured');
    let winnerTeam = null;
    if (activeA.length === 0 && activeB.length > 0) winnerTeam = 'B';
    else if (activeB.length === 0 && activeA.length > 0) winnerTeam = 'A';
    return { players: remaining, coins, actions, nextHostId, winnerTeam, lastSurvivorId: null };
  }

  if (gameMode === 'pubg_royale') {
    const alive = remaining.filter((p) => p.role !== 'captured' && (p.hp ?? 100) > 0);
    const lastSurvivorId = alive.length === 1 ? alive[0].id : null;
    return { players: remaining, coins, actions, nextHostId, winnerTeam: null, lastSurvivorId };
  }

  // Classic / Blitz / Zone War: drop pocket coins cleanly & keep at least 1 Shade active
  const nextCoins = [...coins];
  if ((leaver.pocket || 0) > 0 && Array.isArray(leaver.pos)) {
    for (let i = 0; i < leaver.pocket; i++) {
      nextCoins.push({
        id: Number(`${Date.now()}${i}`),
        pos: [leaver.pos[0] + i * 0.00004, leaver.pos[1] + i * 0.00004]
      });
    }
    actions.push({ kind: 'coins_dropped', count: leaver.pocket });
  }

  const activeShades = remaining.filter((p) => p.role === 'shade');
  const activeRunners = remaining.filter((p) => p.role !== 'shade' && p.role !== 'captured' && p.role !== 'escaped');
  if (leaver.role === 'shade' && activeShades.length === 0 && activeRunners.length > 1) {
    const sorted = [...activeRunners].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    sorted[0].role = 'shade';
    sorted[0].pocket = 0;
    actions.push({ kind: 'shade_promoted', playerId: sorted[0].id, name: sorted[0].name });
  }

  const humansLeft = remaining.filter((p) => !p.isBot && p.role !== 'captured');
  const lastSurvivorId = humansLeft.length === 1 && gameMode !== 'solo_drill' ? humansLeft[0].id : null;

  return { players: remaining, coins: nextCoins, actions, nextHostId, winnerTeam: null, lastSurvivorId };
}
