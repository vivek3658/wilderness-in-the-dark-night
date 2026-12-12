// Pure GPS, geofence, navigation & role-assignment utilities shared by app.js and tests.

export function haversineM(a, b) {
  const R = 6371000;
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLon = ((b[1] - a[1]) * Math.PI) / 180;
  const lat1 = (a[0] * Math.PI) / 180;
  const lat2 = (b[0] * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function offsetLatLng(base, dxM, dyM) {
  const dLat = dyM / 111111;
  const dLng = dxM / (111111 * Math.cos((base[0] * Math.PI) / 180));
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
  const dirs = ['↑ N', '↗ NE', '→ E', '↘ SE', '↓ S', '↙ SW', '← W', '↖ NW'];
  return dirs[Math.round(deg / 45) % 8];
}

export function circleGeoJSON(centerLatLng, radiusM) {
  const pts = [];
  for (let i = 0; i <= 48; i++) {
    const ang = (i / 48) * Math.PI * 2;
    const p = offsetLatLng(centerLatLng, Math.cos(ang) * radiusM, Math.sin(ang) * radiusM);
    pts.push([p[1], p[0]]);
  }
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: pts } }]
  };
}

export function isSpeedTamper(prevPos, prevTs, nextPos, nextTs, maxSpeedMps = 14) {
  if (!prevPos || !prevTs) return false;
  const dt = (nextTs - prevTs) / 1000;
  if (dt <= 0.4) return false;
  return haversineM(prevPos, nextPos) / dt > maxSpeedMps;
}

export function assignMatchRoles(roster, rng = Math.random) {
  if (!Array.isArray(roster) || roster.length < 2) {
    throw new Error('At least 2 players are required to start a match');
  }
  const unique = [];
  const seen = new Set();
  for (const r of roster) {
    if (!seen.has(r.id)) {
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
