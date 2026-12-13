// Zone-Based Large-Game Tactical Engine with Strict Fixed-Arena Clamping

import { haversineM, offsetLatLng, circlePolygonGeoJSON, spawnInsideCircle, clampPosToRadius } from './geo.js';

export const ZONE_TYPES = {
  SAFE: 'safe',
  SURGE: 'surge',
  STORM: 'storm',
  NEUTRAL: 'neutral'
};

export function buildArenaZones(center, arenaRadiusM = 350, phase = 0) {
  // Keep every zone circle strictly inside the fixed arenaRadiusM!
  const offset = Math.round(arenaRadiusM * 0.45);
  const zoneRadius = Math.round(arenaRadiusM * 0.42);

  const specs = [
    { id: 'ALPHA', label: 'Sector Alpha (N)', dx: 0, dy: offset },
    { id: 'BETA', label: 'Sector Beta (E)', dx: offset, dy: 0 },
    { id: 'GAMMA', label: 'Sector Gamma (S)', dx: 0, dy: -offset },
    { id: 'DELTA', label: 'Sector Delta (W)', dx: -offset, dy: 0 }
  ];

  const rotation = [ZONE_TYPES.SAFE, ZONE_TYPES.SURGE, ZONE_TYPES.STORM, ZONE_TYPES.NEUTRAL];

  return specs.map((s, idx) => {
    const state = rotation[(idx + phase) % rotation.length];
    return {
      id: s.id,
      label: s.label,
      center: offsetLatLng(center, s.dx, s.dy),
      radiusM: zoneRadius,
      state
    };
  });
}

export function getPlayerZone(pos, zones = []) {
  if (!pos || !Array.isArray(zones) || !zones.length) return null;
  let best = null;
  let bestDist = Infinity;
  for (const z of zones) {
    const d = haversineM(pos, z.center);
    if (d <= z.radiusM && d < bestDist) {
      bestDist = d;
      best = z;
    }
  }
  return best;
}

export function zonesToGeoJSON(zones = []) {
  const features = [];
  for (const z of zones) {
    const poly = circlePolygonGeoJSON(z.center, z.radiusM, 36).features[0];
    poly.properties = { id: z.id, label: z.label, state: z.state };
    features.push(poly);
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Spawns strictly inside BOTH the active SURGE zone AND the fixed arena boundary.
 */
export function pickSurgeSpawnPoint(center, arenaRadiusM, zones = [], rng = Math.random) {
  const surgeZone = zones.find((z) => z.state === ZONE_TYPES.SURGE);
  if (surgeZone) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = spawnInsideCircle(surgeZone.center, surgeZone.radiusM, 8, rng);
      if (haversineM(center, candidate) <= arenaRadiusM - 10) {
        return candidate;
      }
    }
    return clampPosToRadius(center, surgeZone.center, Math.max(10, arenaRadiusM - 12));
  }
  return spawnInsideCircle(center, arenaRadiusM, 12, rng);
}
