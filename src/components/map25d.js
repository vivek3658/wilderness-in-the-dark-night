// 2.5D Gamified MapLibre Engine:
// - Pitched 2.5D camera with 3D extruded buildings & tactical radar rings
// - Smooth marker diffing (zero DOM thrashing) + Smooth coordinate interpolation
// - Directional vision cone + GPS accuracy halo + sonar wave pulse

import { circleGeoJSON, circlePolygonGeoJSON, visionConeGeoJSON, lerpLatLng } from '../utils/geo.js';
import {
  playerMarkerHtml,
  coinMarkerHtml,
  vaultMarkerHtml,
  gateMarkerHtml,
  overwatchPingHtml
} from './sprites.js';

const DARK_RASTER_FALLBACK = {
  version: 8,
  sources: {
    darkTiles: {
      type: 'raster',
      tiles: ['https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'],
      tileSize: 256
    }
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0b0e15' } },
    { id: 'dark-raster', type: 'raster', source: 'darkTiles', paint: { 'raster-brightness-max': 0.95, 'raster-contrast': 0.15 } }
  ]
};

export class TacticalMap25D {
  constructor(containerId) {
    this.containerId = containerId;
    this.map = null;
    this.fallbackApplied = false;
    this.markerCache = new Map(); // key -> { marker, el, sig, currentPos, targetPos }
    this.sonarAnimFrame = null;
    this.lerpFrame = null;
    this.onUserDrag = null;
    this.onMapClick = null;
  }

  init({ center, is3D = true, radiusM = 220, onUserDrag, onMapClick }) {
    this.onUserDrag = onUserDrag;
    this.onMapClick = onMapClick;
    this.radiusM = radiusM;
    this.center = center;

    if (typeof maplibregl === 'undefined') return;

    if (!this.map) {
      this.map = new maplibregl.Map({
        container: this.containerId,
        style: 'https://tiles.openfreemap.org/styles/liberty',
        center: [center[1], center[0]],
        zoom: 17.8,
        pitch: is3D ? 58 : 0,
        bearing: is3D ? -15 : 0,
        maxPitch: 70,
        antialias: true
      });

      this.map.on('error', () => {
        if (!this.fallbackApplied) {
          this.fallbackApplied = true;
          this.map.setStyle(DARK_RASTER_FALLBACK);
        }
      });

      this.map.on('style.load', () => this.setupLayers());
      this.map.on('dragstart', () => {
        if (this.onUserDrag) this.onUserDrag();
      });
      this.map.on('click', (e) => {
        if (this.onMapClick) this.onMapClick([e.lngLat.lat, e.lngLat.lng]);
      });

      this.startLerpLoop();
    } else {
      this.map.jumpTo({
        center: [center[1], center[0]],
        zoom: 17.8,
        pitch: is3D ? 58 : 0,
        bearing: is3D ? -15 : 0
      });
      this.setupLayers();
    }
  }

  setupLayers() {
    if (!this.map || !this.map.isStyleLoaded()) return;

    const style = this.map.getStyle();
    const hasOpenMapTiles = Boolean(style?.sources?.openmaptiles);

    // Add 3D extruded buildings when vector tiles are available for true 2.5D feel
    if (hasOpenMapTiles && !this.map.getLayer('buildings-25d')) {
      try {
        this.map.addLayer({
          id: 'buildings-25d',
          source: 'openmaptiles',
          'source-layer': 'building',
          type: 'fill-extrusion',
          minzoom: 14.5,
          paint: {
            'fill-extrusion-color': '#1a2030',
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 11],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.82
          }
        });
      } catch { /* ignore if layer missing in fallback */ }
    }

    const r = this.radiusM || 220;
    this.upsertGeoSource('arena-fill-src', circlePolygonGeoJSON(this.center, r), {
      id: 'arena-fill',
      type: 'fill',
      paint: { 'fill-color': '#4e0fd9', 'fill-opacity': 0.06 }
    });

    this.upsertGeoSource('boundary-src', circleGeoJSON(this.center, r), {
      id: 'boundary-line',
      type: 'line',
      paint: { 'line-color': '#c6ff33', 'line-width': 2.5, 'line-dasharray': [3, 3], 'line-opacity': 0.78 }
    });

    this.upsertGeoSource('radar-inner-src', circleGeoJSON(this.center, Math.round(r * 0.5)), {
      id: 'radar-inner-line',
      type: 'line',
      paint: { 'line-color': '#64748b', 'line-width': 1, 'line-dasharray': [2, 4], 'line-opacity': 0.45 }
    });

    this.upsertGeoSource('accuracy-src', { type: 'FeatureCollection', features: [] }, {
      id: 'accuracy-fill',
      type: 'fill',
      paint: { 'fill-color': '#c6ff33', 'fill-opacity': 0.12 }
    });

    this.upsertGeoSource('cone-src', { type: 'FeatureCollection', features: [] }, {
      id: 'cone-fill',
      type: 'fill',
      paint: { 'fill-color': '#c6ff33', 'fill-opacity': 0.18 }
    });

    this.upsertGeoSource('route-src', { type: 'FeatureCollection', features: [] }, {
      id: 'route-line',
      type: 'line',
      paint: { 'line-color': '#c6ff33', 'line-width': 3.5, 'line-dasharray': [2, 2], 'line-opacity': 0.95 }
    });

    this.upsertGeoSource('sonar-src', { type: 'FeatureCollection', features: [] }, {
      id: 'sonar-line',
      type: 'line',
      paint: { 'line-color': '#ff3b5c', 'line-width': 3, 'line-opacity': 0.85 }
    });
  }

  upsertGeoSource(sourceId, data, layerSpec) {
    if (!this.map) return;
    if (!this.map.getSource(sourceId)) {
      this.map.addSource(sourceId, { type: 'geojson', data });
      this.map.addLayer({ ...layerSpec, source: sourceId });
    } else {
      this.map.getSource(sourceId).setData(data);
    }
  }

  setCenterAndRadius(center, radiusM) {
    this.center = center;
    this.radiusM = radiusM;
    if (!this.map || !this.map.isStyleLoaded()) return;
    if (this.map.getSource('arena-fill-src')) {
      this.map.getSource('arena-fill-src').setData(circlePolygonGeoJSON(center, radiusM));
    }
    if (this.map.getSource('boundary-src')) {
      this.map.getSource('boundary-src').setData(circleGeoJSON(center, radiusM));
    }
    if (this.map.getSource('radar-inner-src')) {
      this.map.getSource('radar-inner-src').setData(circleGeoJSON(center, Math.round(radiusM * 0.5)));
    }
  }

  set3D(is3D) {
    if (!this.map) return;
    this.map.easeTo({
      pitch: is3D ? 58 : 0,
      bearing: is3D ? -15 : 0,
      duration: 420
    });
  }

  focusOn(pos, zoom = null) {
    if (!this.map || !pos) return;
    const opts = { center: [pos[1], pos[0]], duration: 420 };
    if (zoom) opts.zoom = zoom;
    this.map.easeTo(opts);
  }

  pulseSonar(centerPos, maxRadiusM = 95) {
    if (!this.map || !centerPos) return;
    if (this.sonarAnimFrame) cancelAnimationFrame(this.sonarAnimFrame);
    const start = performance.now();
    const dur = 1600;
    const step = (now) => {
      const p = Math.min(1, (now - start) / dur);
      const r = 6 + p * maxRadiusM;
      const src = this.map?.getSource('sonar-src');
      if (src) {
        src.setData(p < 1 ? circleGeoJSON(centerPos, r, 48) : { type: 'FeatureCollection', features: [] });
      }
      if (this.map?.getLayer('sonar-line')) {
        this.map.setPaintProperty('sonar-line', 'line-opacity', Math.max(0, 0.9 * (1 - p)));
      }
      if (p < 1) {
        this.sonarAnimFrame = requestAnimationFrame(step);
      }
    };
    this.sonarAnimFrame = requestAnimationFrame(step);
  }

  startLerpLoop() {
    if (this.lerpFrame) cancelAnimationFrame(this.lerpFrame);
    const tick = () => {
      for (const entry of this.markerCache.values()) {
        if (entry.currentPos && entry.targetPos) {
          const dLat = Math.abs(entry.targetPos[0] - entry.currentPos[0]);
          const dLng = Math.abs(entry.targetPos[1] - entry.currentPos[1]);
          if (dLat > 1e-7 || dLng > 1e-7) {
            entry.currentPos = lerpLatLng(entry.currentPos, entry.targetPos, 0.25);
            entry.marker.setLngLat([entry.currentPos[1], entry.currentPos[0]]);
          }
        }
      }
      this.lerpFrame = requestAnimationFrame(tick);
    };
    this.lerpFrame = requestAnimationFrame(tick);
  }

  syncMarker(key, pos, html, sig, interpolate = false) {
    if (!this.map || !pos) return;
    const existing = this.markerCache.get(key);
    if (existing) {
      if (existing.sig !== sig) {
        const tmp = document.createElement('div');
        tmp.innerHTML = html.trim();
        const nextEl = tmp.firstElementChild;
        existing.el.replaceWith(nextEl);
        existing.marker.setElement?.(nextEl);
        // MapLibre Marker lacks setElement in older builds; recreate only if signature changed
        existing.marker.remove();
        const m = new maplibregl.Marker({ element: nextEl, anchor: 'bottom' })
          .setLngLat([pos[1], pos[0]])
          .addTo(this.map);
        this.markerCache.set(key, {
          marker: m,
          el: nextEl,
          sig,
          currentPos: pos,
          targetPos: pos
        });
        return;
      }
      if (interpolate) {
        existing.targetPos = pos;
      } else {
        existing.currentPos = pos;
        existing.targetPos = pos;
        existing.marker.setLngLat([pos[1], pos[0]]);
      }
      return;
    }

    const tmp = document.createElement('div');
    tmp.innerHTML = html.trim();
    const el = tmp.firstElementChild;
    const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
      .setLngLat([pos[1], pos[0]])
      .addTo(this.map);
    this.markerCache.set(key, { marker, el, sig, currentPos: pos, targetPos: pos });
  }

  renderEntities({ me, players, vaults, coins, gate, owPing, nearestTarget, hiddenDark, accuracyM = 0, headingDeg = 0 }) {
    if (!this.map) return;

    // Update vector layers (route, vision cone, accuracy halo)
    if (this.map.getSource('route-src')) {
      const features = (!hiddenDark && me && nearestTarget)
        ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[me.pos[1], me.pos[0]], [nearestTarget.pos[1], nearestTarget.pos[0]]] } }]
        : [];
      this.map.getSource('route-src').setData({ type: 'FeatureCollection', features });
    }

    if (this.map.getSource('cone-src')) {
      const coneData = (!hiddenDark && me)
        ? visionConeGeoJSON(me.pos, headingDeg || 0, me.role === 'shade' ? 42 : 32, 68)
        : { type: 'FeatureCollection', features: [] };
      this.map.getSource('cone-src').setData(coneData);
      if (this.map.getLayer('cone-fill')) {
        this.map.setPaintProperty('cone-fill', 'fill-color', me?.role === 'shade' ? '#ff3b5c' : '#c6ff33');
      }
    }

    if (this.map.getSource('accuracy-src')) {
      const accRadius = me && Number.isFinite(accuracyM) && accuracyM > 3 && accuracyM < 180 ? accuracyM : 0;
      this.map.getSource('accuracy-src').setData(
        accRadius > 0 ? circlePolygonGeoJSON(me.pos, accRadius, 32) : { type: 'FeatureCollection', features: [] }
      );
    }

    const activeKeys = new Set();

    if (!hiddenDark) {
      for (const v of vaults) {
        const key = `vault-${v.id}`;
        activeKeys.add(key);
        this.syncMarker(key, v.pos, vaultMarkerHtml(v.id), key, false);
      }
      for (const c of coins) {
        const key = `coin-${c.id}`;
        activeKeys.add(key);
        this.syncMarker(key, c.pos, coinMarkerHtml(), key, false);
      }
    }

    if (gate) {
      const key = 'active-gate';
      activeKeys.add(key);
      const sig = `${gate.lastHope ? 'lh' : 'vg'}-${gate.ttl}`;
      this.syncMarker(key, gate.pos, gateMarkerHtml(gate.lastHope, gate.ttl), sig, false);
    }

    if (owPing) {
      const key = 'ow-ping';
      activeKeys.add(key);
      this.syncMarker(key, owPing.pos, overwatchPingHtml(), key, false);
    }

    const isOw = me?.role === 'overwatch';
    const isShade = me?.role === 'shade';
    const coinBlink = (Date.now() % 4000) < 900;

    for (const p of players) {
      if (p.role === 'captured' || p.role === 'overwatch' || p.role === 'escaped') continue;
      const isMe = p.id === me?.id;
      if (!isMe && !isOw) {
        if (hiddenDark) continue;
        if (isShade && !p.lightOn && !(p.pocket > 0 && coinBlink) && p.role !== 'shade') continue;
      }
      const visRole = (isMe || isOw || isShade) ? p.role : 'runner';
      const label = isOw || isMe ? p.name : 'Agent';
      const key = `player-${p.id}`;
      const hdg = isMe ? headingDeg : (p.heading || 0);
      const sig = `${visRole}-${isMe}-${p.pocket}-${label}-${Math.round(hdg / 15)}`;
      activeKeys.add(key);
      this.syncMarker(key, p.pos, playerMarkerHtml(visRole, isMe, p.pocket, label, hdg), sig, !isMe);
    }

    // Remove stale markers
    for (const [key, entry] of this.markerCache.entries()) {
      if (!activeKeys.has(key)) {
        entry.marker.remove();
        this.markerCache.delete(key);
      }
    }
  }

  clearAll() {
    if (this.sonarAnimFrame) cancelAnimationFrame(this.sonarAnimFrame);
    if (this.lerpFrame) cancelAnimationFrame(this.lerpFrame);
    for (const entry of this.markerCache.values()) {
      entry.marker.remove();
    }
    this.markerCache.clear();
  }
}
