// Game 3: Classroom of the Elite Y3V3 — Large-Squad Limited-Duration Team Exam
// Min 6 Players (configurable), 2 Teams (Class A vs Class B)
// Players decide VIP (Leader), Guard (Protector), and Commander (unlocked for larger teams, moves & connects with VIP)

import { haversineM } from './geo.js';

export const EXAM_ROLES = {
  VIP: 'vip',
  GUARD: 'guard',
  COMMANDER: 'commander',
  AGENT: 'agent'
};

export function assignExamTeams(roster, rng = Math.random) {
  const unique = [];
  const seen = new Set();
  for (const r of roster) {
    const key = r?.clientId || r?.id;
    if (key && !seen.has(key)) {
      seen.add(key);
      unique.push(r);
    }
  }
  if (unique.length < 2) {
    throw new Error('At least 2 distinct players are required for Squad Exam');
  }

  // Respect player team preferences ('A' | 'B'), auto-balancing remaining players
  const teamA = [];
  const teamB = [];
  const undecided = [];

  for (const p of unique) {
    if (p.preferredTeam === 'A') teamA.push(p);
    else if (p.preferredTeam === 'B') teamB.push(p);
    else undecided.push(p);
  }

  // Shuffle undecided
  for (let i = undecided.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [undecided[i], undecided[j]] = [undecided[j], undecided[i]];
  }
  for (const p of undecided) {
    if (teamA.length <= teamB.length) teamA.push(p);
    else teamB.push(p);
  }

  // Rebalance if one side is empty when >= 2 players exist
  if (teamA.length === 0 && teamB.length > 1) teamA.push(teamB.pop());
  if (teamB.length === 0 && teamA.length > 1) teamB.push(teamA.pop());

  const assignTeamRoles = (members, teamId) => {
    const totalCount = unique.length;
    const allowCommander = totalCount >= 6 && members.length >= 3;

    // Pick VIP (prefer player who chose 'vip')
    let vipIdx = members.findIndex((m) => m.preferredExamRole === 'vip');
    if (vipIdx === -1) vipIdx = 0;

    // Pick Guard (prefer player who chose 'guard' and != vip)
    let guardIdx = members.findIndex((m, idx) => idx !== vipIdx && m.preferredExamRole === 'guard');
    if (guardIdx === -1 && members.length >= 2) {
      guardIdx = vipIdx === 0 ? 1 : 0;
    }

    // Pick Commander for large games (moves freely and connects directly with VIP)
    let cmdIdx = -1;
    if (allowCommander) {
      cmdIdx = members.findIndex((m, idx) => idx !== vipIdx && idx !== guardIdx && m.preferredExamRole === 'commander');
      if (cmdIdx === -1) {
        cmdIdx = members.findIndex((_, idx) => idx !== vipIdx && idx !== guardIdx);
      }
    }

    return members.map((m, idx) => {
      let role = EXAM_ROLES.AGENT;
      if (idx === vipIdx) role = EXAM_ROLES.VIP;
      else if (idx === guardIdx) role = EXAM_ROLES.GUARD;
      else if (idx === cmdIdx) role = EXAM_ROLES.COMMANDER;

      return {
        id: m.clientId || m.id,
        name: m.name,
        team: teamId,
        isVip: role === EXAM_ROLES.VIP,
        isGuard: role === EXAM_ROLES.GUARD,
        isCommander: role === EXAM_ROLES.COMMANDER,
        role
      };
    });
  };

  return [...assignTeamRoles(teamA, 'A'), ...assignTeamRoles(teamB, 'B')];
}

export function isVipProtectedByGuard(vip, players, guardRadiusM = 20) {
  if (!vip || !vip.isVip || !Array.isArray(vip.pos)) return false;
  return players.some((p) =>
    p.id !== vip.id &&
    p.team === vip.team &&
    p.role === EXAM_ROLES.GUARD &&
    Array.isArray(p.pos) &&
    haversineM(vip.pos, p.pos) <= guardRadiusM
  );
}

export function applyExamElimination({ players, scores, attackerId, victimId, guardRadiusM = 20 }) {
  const attacker = players.find((p) => p.id === attackerId);
  const victim = players.find((p) => p.id === victimId);
  if (!attacker || !victim || attacker.team === victim.team) return { ok: false, reason: 'invalid' };
  if (victim.role === 'captured' || victim.role === 'eliminated') return { ok: false, reason: 'already_captured' };

  if (victim.isVip && isVipProtectedByGuard(victim, players, guardRadiusM)) {
    return { ok: false, reason: 'vip_guarded' };
  }

  const pts = victim.isVip ? 100 : victim.role === EXAM_ROLES.GUARD ? 45 : 30;
  victim.role = 'captured';
  victim.stateSeq = (victim.stateSeq || 0) + 1;

  scores[attacker.team] = (scores[attacker.team] || 0) + pts;
  return { ok: true, pts, team: attacker.team, wasVip: victim.isVip, victim };
}

export function awardSpotCapture({ scores, team, pts = 50 }) {
  if (team !== 'A' && team !== 'B') return { ok: false };
  scores[team] = (scores[team] || 0) + pts;
  return { ok: true, team, total: scores[team] };
}

export function evaluateExamOutcome(me, scores = { A: 0, B: 0 }) {
  const myScore = scores[me?.team] || 0;
  const otherTeam = me?.team === 'A' ? 'B' : 'A';
  const otherScore = scores[otherTeam] || 0;
  if (myScore > otherScore) return 'ESCAPED';
  if (myScore === otherScore && me?.role !== 'captured') return 'ESCAPED';
  return 'TIME EXPIRED';
}
