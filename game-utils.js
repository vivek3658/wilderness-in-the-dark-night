// Pure GPS, geofence & anti-cheat utilities shared by app.js and automated tests.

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
