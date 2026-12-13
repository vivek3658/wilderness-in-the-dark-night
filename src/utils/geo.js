// Pure GPS, geofence, navigation, fixed-zone clamping & GeoJSON utilities.

const EARTH_RADIUS_M = 6371000;

export function haversineM(a, b) {
  if (!a || !b) return Infinity;
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLon = ((b[1] - a[1]) * Math.PI) / 180;
  const lat1 = (a[0] * Math.PI) / 180;
  const lat2 = (b[0] * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function offsetLatLng(base, dxM, dyM) {
  const dLat = dyM / 111111;
  const cosLat = Math.max(0.05, Math.cos((base[0] * Math.PI) / 180));
  const dLng = dxM / (111111 * cosLat);
  return [base[0] + dLat, base[1] + dLng];
}

export function bearingDeg(a, b) {
  const lat1 = (a[0] * Math.PI) / 180;
  const lat2 = (b[0] * Math.PI) / 180;
  const dLon = ((b[1] - a[1]) * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function compassDirection(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

export function angularDiffDeg(a, b) {
  const diff = ((((a - b) % 360) + 540) % 360) - 180;
  return Math.abs(diff);
}

/**
 * Guarantees spawned coordinates lie strictly inside a circular fixed zone.
 */
export function spawnInsideCircle(center, radiusM, marginM = 12, rng = Math.random) {
  const safeR = Math.max(5, radiusM - marginM);
  const r = safeR * Math.sqrt(rng());
  const ang = rng() * Math.PI * 2;
  return offsetLatLng(center, Math.cos(ang) * r, Math.sin(ang) * r);
}

export function clampPosToRadius(center, pos, maxRadiusM) {
  const d = haversineM(center, pos);
  if (!Number.isFinite(d) || d <= maxRadiusM) return pos;
  const brgRad = (bearingDeg(center, pos) * Math.PI) / 180;
  return offsetLatLng(center, Math.sin(brgRad) * maxRadiusM, Math.cos(brgRad) * maxRadiusM);
}

export function circleGeoJSON(centerLatLng, radiusM, steps = 64) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const ang = (i / steps) * Math.PI * 2;
    const p = offsetLatLng(centerLatLng, Math.cos(ang) * radiusM, Math.sin(ang) * radiusM);
    pts.push([p[1], p[0]]);
  }
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: pts } }]
  };
}

export function circlePolygonGeoJSON(centerLatLng, radiusM, steps = 48) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const ang = (i / steps) * Math.PI * 2;
    const p = offsetLatLng(centerLatLng, Math.cos(ang) * radiusM, Math.sin(ang) * radiusM);
    pts.push([p[1], p[0]]);
  }
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] } }]
  };
}

export function visionConeGeoJSON(centerLatLng, headingDeg = 0, rangeM = 38, fovDeg = 68) {
  const pts = [[centerLatLng[1], centerLatLng[0]]];
  const half = fovDeg / 2;
  const segments = 14;
  for (let i = 0; i <= segments; i++) {
    const deg = headingDeg - half + (fovDeg * i) / segments;
    const rad = (deg * Math.PI) / 180;
    const dx = Math.sin(rad) * rangeM;
    const dy = Math.cos(rad) * rangeM;
    const p = offsetLatLng(centerLatLng, dx, dy);
    pts.push([p[1], p[0]]);
  }
  pts.push([centerLatLng[1], centerLatLng[0]]);
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] } }]
  };
}

export function lerpLatLng(a, b, t) {
  if (!a) return b;
  if (!b) return a;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function isSpeedTamper(prevPos, prevTs, nextPos, nextTs, maxSpeedMps = 14, accuracyM = 0) {
  if (!prevPos || !prevTs) return false;
  const dt = (nextTs - prevTs) / 1000;
  if (dt <= 0.4) return false;
  const dist = haversineM(prevPos, nextPos);
  const effectiveDist = Math.max(0, dist - Math.min(accuracyM, 25));
  return effectiveDist / dt > maxSpeedMps;
}
