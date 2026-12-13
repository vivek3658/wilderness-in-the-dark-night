// Zone-Based Large-Game Tactical Engine:
// Divides large arenas into 4 rotating tactical sectors (Alpha, Beta, Gamma, Delta)
// with Safe Zones, Coin Surge Zones, and Blackout Storm Hazard Zones.

import { haversineM, offsetLatLng, circlePolygonGeoJSON } from './geo.js';

export const ZONE_TYPES = {
  SAFE: 'safe',     // Stealth bonus / safe vaulting
  SURGE: 'surge',   // Bonus coin drops spawn here
  STORM: 'storm',   // Hazard: staying inside >10s pings location to Shade!
  NEUTRAL: 'neutral'
};

export function buildArenaZones(center, arenaRadiusM = 350, phase = 0) {
  const offset = Math.round(arenaRadiusM * 0.44);
  const zoneRadius = Math.round(arenaRadiusM * 0.36);

  const specs = [
    { id: 'ALPHA', label: 'Sector Alpha (N)', dx: 0, dy: offset },
    { id: 'BETA', label: 'Sector Beta (E)', dx: offset, dy: 0 },
    { id: 'GAMMA', label: 'Sector Gamma (S)', dx: 0, dy: -offset },
    { id: 'DELTA', label: 'Sector Delta (W)', dx: -offset, dy: 0 }
  ];

  // Rotate zone states deterministically by phase so matches stay dynamic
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
    poly.properties = {
      id: z.id,
      label: z.label,
      state: z.state
    };
    features.push(poly);
  }
  return { type: 'FeatureCollection', features };
}

export function pickSurgeSpawnPoint(center, arenaRadiusM, zones = [], rng = Math.random) {
  const surgeZone = zones.find((z) => z.state === ZONE_TYPES.SURGE);
  if (surgeZone) {
    const r = surgeZone.radiusM * 0.72 * Math.sqrt(rng());
    const ang = rng() * Math.PI * 2;
    return offsetLatLng(surgeZone.center, Math.cos(ang) * r, Math.sin(ang) * r);
  }
  const spread = arenaRadiusM * 0.82;
  return offsetLatLng(center, (rng() - 0.5) * spread, (rng() - 0.5) * spread);
}
