// Game 4: PUBG-Style Night Battle Royale (Real-Time Long-Range Ballistic Shooting Without Camera)
// Uses device Compass / Touch Aim Dial + Ballistic Cone Raycast (60m-140m range, zero click-on-person auto-aim!)

import { haversineM, bearingDeg, angularDiffDeg, offsetLatLng } from './geo.js';

export const WEAPONS = {
  carbine: {
    id: 'carbine',
    name: 'M416 Night Carbine',
    rangeM: 85,
    halfConeDeg: 11,
    damage: 34,
    cooldownMs: 1100,
    magSize: 8
  },
  sniper: {
    id: 'sniper',
    name: 'AWM Thermal Rifle',
    rangeM: 140,
    halfConeDeg: 5.5,
    damage: 72,
    cooldownMs: 2400,
    magSize: 4
  },
  smg: {
    id: 'smg',
    name: 'UMP9 Suppressor',
    rangeM: 55,
    halfConeDeg: 17,
    damage: 24,
    cooldownMs: 650,
    magSize: 12
  }
};

export function tracerLineGeoJSON(originPos, headingDeg, rangeM) {
  const rad = (headingDeg * Math.PI) / 180;
  const end = offsetLatLng(originPos, Math.sin(rad) * rangeM, Math.cos(rad) * rangeM);
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [[originPos[1], originPos[0]], [end[1], end[0]]]
      }
    }]
  };
}

/**
 * Resolves a real-time directional shot along `aimHeadingDeg` with NO auto-aim.
 * Returns closest valid enemy inside [0, weapon.rangeM] and angularDiff <= weapon.halfConeDeg.
 */
export function resolveBallisticShot({
  shooter,
  players,
  aimHeadingDeg,
  weapon = WEAPONS.carbine,
  now = Date.now()
}) {
  if (!shooter || shooter.role === 'captured' || (shooter.hp ?? 100) <= 0) {
    return { hit: false, reason: 'shooter_eliminated' };
  }

  let bestTarget = null;
  let bestDist = Infinity;
  let bestAngleErr = Infinity;

  for (const p of players) {
    if (p.id === shooter.id) continue;
    if (p.role === 'captured' || p.role === 'escaped' || (p.hp ?? 100) <= 0) continue;
    if (shooter.team && p.team && shooter.team === p.team) continue;

    const dist = haversineM(shooter.pos, p.pos);
    if (dist > weapon.rangeM) continue;

    const targetBrg = bearingDeg(shooter.pos, p.pos);
    const angleErr = angularDiffDeg(aimHeadingDeg, targetBrg);

    // Effective tolerance accounts slightly for very close (<8m) point-blank shots
    const effectiveHalfCone = dist < 8 ? Math.max(weapon.halfConeDeg, 22) : weapon.halfConeDeg;
    if (angleErr <= effectiveHalfCone && dist < bestDist) {
      bestDist = dist;
      bestTarget = p;
      bestAngleErr = angleErr;
    }
  }

  // Muzzle flash reveals shooter position for 4 seconds!
  shooter.muzzleFlashUntil = now + 4000;

  if (!bestTarget) {
    return { hit: false, reason: 'missed', rangeM: weapon.rangeM, aimHeadingDeg };
  }

  // Distance falloff: 100% damage at 0m -> 70% at max range
  const falloff = Math.max(0.7, 1 - (bestDist / weapon.rangeM) * 0.3);
  const rawDmg = Math.round(weapon.damage * falloff);

  let remainingDmg = rawDmg;
  const armorBefore = bestTarget.armor ?? 0;
  if (armorBefore > 0) {
    const absorbed = Math.min(armorBefore, Math.ceil(remainingDmg * 0.55));
    bestTarget.armor = armorBefore - absorbed;
    remainingDmg -= absorbed;
  }

  bestTarget.hp = Math.max(0, (bestTarget.hp ?? 100) - remainingDmg);
  bestTarget.stateSeq = (bestTarget.stateSeq || 0) + 1;

  const eliminated = bestTarget.hp <= 0;
  if (eliminated) {
    bestTarget.role = 'captured';
    shooter.kills = (shooter.kills || 0) + 1;
  }

  return {
    hit: true,
    target: bestTarget,
    distM: Math.round(bestDist),
    angleErrDeg: Number(bestAngleErr.toFixed(1)),
    damage: rawDmg,
    eliminated,
    shooterBearingFromTarget: Math.round(bearingDeg(bestTarget.pos, shooter.pos))
  };
}

export function computeNextSafeZone(currentRadiusM, initialRadiusM, stepIdx) {
  const ratios = [1.0, 0.72, 0.48, 0.28];
  const ratio = ratios[Math.min(stepIdx, ratios.length - 1)];
  return Math.max(30, Math.round(initialRadiusM * ratio));
}
