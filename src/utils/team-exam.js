// Game 3: Classroom of the Elite Y3V3 — Squad Tactical Special Exam
// Teams (Class A vs Class B), VIP Leaders, Grid Spot Capture (+50 pts) & Rival Tag (+30 / +100 VIP)

export function assignExamTeams(roster, rng = Math.random) {
  const unique = [];
  const seen = new Set();
  for (const r of roster) {
    if (r?.id && !seen.has(r.id)) {
      seen.add(r.id);
      unique.push(r);
    }
  }
  if (unique.length < 2) {
    throw new Error('At least 2 distinct players are required for Squad Exam');
  }

  const shuffled = [...unique];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  let vipASet = false;
  let vipBSet = false;
  return shuffled.map((p, idx) => {
    const team = idx % 2 === 0 ? 'A' : 'B';
    let isVip = false;
    if (team === 'A' && !vipASet) { isVip = true; vipASet = true; }
    if (team === 'B' && !vipBSet) { isVip = true; vipBSet = true; }
    return {
      id: p.id,
      name: p.name,
      team,
      isVip,
      role: isVip ? 'vip' : 'agent'
    };
  });
}

export function applyExamElimination({ players, scores, attackerId, victimId }) {
  const attacker = players.find((p) => p.id === attackerId);
  const victim = players.find((p) => p.id === victimId);
  if (!attacker || !victim || attacker.team === victim.team) return { ok: false };
  if (victim.role === 'captured' || victim.role === 'eliminated') return { ok: false };

  const pts = victim.isVip ? 100 : 30;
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
