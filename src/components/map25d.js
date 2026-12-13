// 2.5D COTE Tactical Grid MapLibre Engine:
// - 6x6 GPS Grid + Designated Spots + Zone Sectors
// - PUBG Royale: Shrinking Blue Safe Zone + Long-Range Aim Sight Cone + Ballistic Shot Tracers

import { circleGeoJSON, circlePolygonGeoJSON, visionConeGeoJSON, lerpLatLng, haversineM } from '../utils/geo.js';
import { zonesToGeoJSON } from '../utils/zones.js';
import { gridToGeoJSON, getGridCellForPos } from '../utils/grid.js';
import { tracerLineGeoJSON } from '../utils/ballistics.js';
import {
  playerMarkerHtml,
  coinMarkerHtml,
  lootCrateHtml,
  vaultMarkerHtml,
  gateMarkerHtml,
  overwatchPingHtml,
  designatedSpotHtml
} from './sprites.js';

const DARK_RASTER_FALLBACK = {
  version: 8,
  sources: {
    darkTiles: {
      type: 'raster',
      tiles: ['https://a.basemaps.cartocdn.com/rastertiles/voyager_nolabels/{z}/{x}/{y}.png'],
      tileSize: 256
    }
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#060a18' } },
    {
      id: 'dark-raster',
      type: 'raster',
      source: 'darkTiles',
      paint: {
        'raster-brightness-min': 0.04,
        'raster-brightness-max': 0.52,
        'raster-contrast': 0.32,
        'raster-saturation': 0.45,
        'raster-hue-rotate': 200
      }
    }
  ]
};

export class TacticalMap25D {
  constructor(containerId) {
    this.containerId = containerId;
    this.map = null;
    this.fallbackApplied = false;
    this.markerCache = new Map();
    this.sonarAnimFrame = null;
    this.tracerTimer = null;
    this.lerpFrame = null;
    this.onUserDrag = null;
    this.onMapClick = null;
    this.onObjectiveClick = null;
    this.lastRenderArgs = null;
  }

  init({ containerEl = null, center, is3D = true, radiusM = 220, onUserDrag, onMapClick, onObjectiveClick }) {
    this.onUserDrag = onUserDrag;
    this.onMapClick = onMapClick;
    this.onObjectiveClick = onObjectiveClick;
    this.radiusM = radiusM;
    this.center = center;

    if (typeof maplibregl === 'undefined') return;
    const targetContainer = containerEl || this.containerId;

    if (this.map && containerEl && this.map.getContainer() !== containerEl) {
      this.clearAll();
      this.map.remove();
      this.map = null;
      this.fallbackApplied = false;
    }

    if (!this.map) {
      this.map = new maplibregl.Map({
        container: targetContainer,
        style: 'https://tiles.openfreemap.org/styles/liberty',
        center: [center[1], center[0]],
        zoom: 16.4,
        pitch: is3D ? 56 : 0,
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

      this.map.on('style.load', () => {
        this.setupLayers();
        if (this.lastRenderArgs) this.renderEntities(this.lastRenderArgs);
      });
      this.map.on('dragstart', () => { if (this.onUserDrag) this.onUserDrag(); });
      this.map.on('click', (e) => { if (this.onMapClick) this.onMapClick([e.lngLat.lat, e.lngLat.lng]); });
      this.startLerpLoop();
    } else {
      this.map.jumpTo({ center: [center[1], center[0]], zoom: 16.4, pitch: is3D ? 56 : 0, bearing: is3D ? -15 : 0 });
      this.setupLayers();
    }
  }

  setupLayers() {
    if (!this.map || !this.map.isStyleLoaded()) return;

    const style = this.map.getStyle();
    const hasOpenMapTiles = Boolean(style?.sources?.openmaptiles);

    if (hasOpenMapTiles && !this.map.getLayer('buildings-25d')) {
      try {
        this.map.addLayer({
          id: 'buildings-25d',
          source: 'openmaptiles',
          'source-layer': 'building',
          type: 'fill-extrusion',
          minzoom: 14,
          paint: {
            'fill-extrusion-color': [
              'interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 11],
              0, '#172554',
              12, '#1e3a8a',
              28, '#312e81',
              55, '#4c1d95'
            ],
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 12],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.88
          }
        });
      } catch { /* ignore */ }
    }

    const r = this.radiusM || 220;
    this.upsertGeoSource('arena-fill-src', circlePolygonGeoJSON(this.center, r), {
      id: 'arena-fill',
      type: 'fill',
      paint: { 'fill-color': '#1d4ed8', 'fill-opacity': 0.08 }
    });

    this.upsertGeoSource('cote-grid-cells-src', { type: 'FeatureCollection', features: [] }, {
      id: 'cote-grid-cells-fill',
      type: 'fill',
      paint: {
        'fill-color': ['match', ['get', 'kind'], 'designated', '#f59e0b', 'decoy', '#a855f7', 'active', '#38bdf8', '#0ea5e9'],
        'fill-opacity': ['match', ['get', 'kind'], 'designated', 0.22, 'decoy', 0.2, 'active', 0.13, 0.02]
      }
    });

    this.upsertGeoSource('cote-grid-lines-src', { type: 'FeatureCollection', features: [] }, {
      id: 'cote-grid-lines',
      type: 'line',
      paint: { 'line-color': '#38bdf8', 'line-width': 1.15, 'line-opacity': 0.38 }
    });

    this.upsertGeoSource('zones-src', { type: 'FeatureCollection', features: [] }, {
      id: 'zones-fill',
      type: 'fill',
      paint: {
        'fill-color': ['match', ['get', 'state'], 'safe', '#22c55e', 'surge', '#facc15', 'storm', '#ff3b5c', '#64748b'],
        'fill-opacity': ['match', ['get', 'state'], 'storm', 0.18, 'surge', 0.12, 'safe', 0.09, 0.04]
      }
    });

    if (!this.map.getLayer('zones-line')) {
      this.map.addLayer({
        id: 'zones-line',
        type: 'line',
        source: 'zones-src',
        paint: {
          'line-color': ['match', ['get', 'state'], 'safe', '#22c55e', 'surge', '#facc15', 'storm', '#ff3b5c', '#64748b'],
          'line-width': 2,
          'line-dasharray': [2, 2],
          'line-opacity': 0.72
        }
      });
    }

    // Shrinking Blue Zone for PUBG Royale
    this.upsertGeoSource('blue-zone-src', { type: 'FeatureCollection', features: [] }, {
      id: 'blue-zone-line',
      type: 'line',
      paint: { 'line-color': '#38bdf8', 'line-width': 3, 'line-opacity': 0.9 }
    });

    this.upsertGeoSource('boundary-src', circleGeoJSON(this.center, r), {
      id: 'boundary-line',
      type: 'line',
      paint: { 'line-color': '#c6ff33', 'line-width': 2.2, 'line-dasharray': [3, 3], 'line-opacity': 0.75 }
    });

    this.upsertGeoSource('accuracy-src', { type: 'FeatureCollection', features: [] }, {
      id: 'accuracy-fill',
      type: 'fill',
      paint: { 'fill-color': '#c6ff33', 'fill-opacity': 0.1 }
    });

    this.upsertGeoSource('cone-src', { type: 'FeatureCollection', features: [] }, {
      id: 'cone-fill',
      type: 'fill',
      paint: { 'fill-color': '#38bdf8', 'fill-opacity': 0.16 }
    });

    // Long-range Aim Ballistic Sight Cone & Tracer
    this.upsertGeoSource('aim-cone-src', { type: 'FeatureCollection', features: [] }, {
      id: 'aim-cone-fill',
      type: 'fill',
      paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.2 }
    });

    this.upsertGeoSource('tracer-src', { type: 'FeatureCollection', features: [] }, {
      id: 'tracer-line',
      type: 'line',
      paint: { 'line-color': '#fbbf24', 'line-width': 4, 'line-opacity': 0.95 }
    });

    this.upsertGeoSource('route-src', { type: 'FeatureCollection', features: [] }, {
      id: 'route-line',
      type: 'line',
      paint: { 'line-color': '#c6ff33', 'line-width': 3, 'line-dasharray': [2, 2], 'line-opacity': 0.9 }
    });

    this.upsertGeoSource('sonar-src', { type: 'FeatureCollection', features: [] }, {
      id: 'sonar-line',
      type: 'line',
      paint: { 'line-color': '#ff3b5c', 'line-width': 3, 'line-opacity': 0.85 }
    });

    // Ground-pinned WebGL Coin & Coin-Holder Halo Layers (never disappear during 2.5D tilt)
    this.upsertGeoSource('coins-ground-src', { type: 'FeatureCollection', features: [] }, {
      id: 'coins-ground-halo',
      type: 'circle',
      paint: {
        'circle-radius': 18,
        'circle-color': ['match', ['get', 'kind'], 'holder', '#f59e0b', 'decoy', '#a855f7', '#c6ff33'],
        'circle-opacity': 0.28,
        'circle-stroke-width': 2.5,
        'circle-stroke-color': ['match', ['get', 'kind'], 'holder', '#fbbf24', 'decoy', '#c084fc', '#c6ff33'],
        'circle-stroke-opacity': 0.92
      }
    });

    // High-FPS WebGL Dot Layer for large 15-100 player rooms
    this.upsertGeoSource('players-ground-src', { type: 'FeatureCollection', features: [] }, {
      id: 'players-ground-dots',
      type: 'circle',
      paint: {
        'circle-radius': 7,
        'circle-color': ['match', ['get', 'color'], 'crimson', '#ff3b5c', 'amber', '#f59e0b', 'cyan', '#38bdf8', 'indigo', '#a855f7', '#c6ff33'],
        'circle-stroke-width': 2,
        'circle-stroke-color': '#05070b'
      }
    });
  }

  fitArena() {
    if (!this.map || !this.center) return;
    const z = this.radiusM >= 450 ? 15.1 : this.radiusM >= 300 ? 15.7 : 16.4;
    this.map.easeTo({ center: [this.center[1], this.center[0]], zoom: z, duration: 420 });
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

  set3D(is3D) {
    if (!this.map) return;
    this.map.easeTo({ pitch: is3D ? 56 : 0, bearing: is3D ? -15 : 0, duration: 420 });
  }

  focusOn(pos, zoom = null) {
    if (!this.map || !pos) return;
    const opts = { center: [pos[1], pos[0]], duration: 420 };
    if (zoom) opts.zoom = zoom;
    this.map.easeTo(opts);
  }

  flashTracer(originPos, headingDeg, rangeM) {
    if (!this.map || !originPos) return;
    const src = this.map.getSource('tracer-src');
    if (!src) return;
    src.setData(tracerLineGeoJSON(originPos, headingDeg, rangeM));
    if (this.tracerTimer) clearTimeout(this.tracerTimer);
    this.tracerTimer = setTimeout(() => {
      src.setData({ type: 'FeatureCollection', features: [] });
    }, 350);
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
      if (src) src.setData(p < 1 ? circleGeoJSON(centerPos, r, 48) : { type: 'FeatureCollection', features: [] });
      if (this.map?.getLayer('sonar-line')) this.map.setPaintProperty('sonar-line', 'line-opacity', Math.max(0, 0.9 * (1 - p)));
      if (p < 1) this.sonarAnimFrame = requestAnimationFrame(step);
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

  syncMarker(key, pos, html, sig, interpolate = false, onClick = null) {
    if (!this.map || !pos) return;
    const bindClick = (el) => {
      if (onClick && el) {
        el.onclick = (ev) => {
          ev.stopPropagation();
          onClick();
        };
      }
    };
    const existing = this.markerCache.get(key);
    if (existing) {
      if (existing.sig !== sig) {
        const tmp = document.createElement('div');
        tmp.innerHTML = html.trim();
        const nextEl = tmp.firstElementChild;
        bindClick(nextEl);
        existing.marker.remove();
        const m = new maplibregl.Marker({ element: nextEl, anchor: 'bottom' }).setLngLat([pos[1], pos[0]]).addTo(this.map);
        this.markerCache.set(key, { marker: m, el: nextEl, sig, currentPos: pos, targetPos: pos });
        return;
      }
      bindClick(existing.el);
      if (interpolate) existing.targetPos = pos;
      else {
        existing.currentPos = pos;
        existing.targetPos = pos;
        existing.marker.setLngLat([pos[1], pos[0]]);
      }
      return;
    }

    const tmp = document.createElement('div');
    tmp.innerHTML = html.trim();
    const el = tmp.firstElementChild;
    bindClick(el);
    const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([pos[1], pos[0]]).addTo(this.map);
    this.markerCache.set(key, { marker, el, sig, currentPos: pos, targetPos: pos });
  }

  renderEntities(args) {
    this.lastRenderArgs = args;
    const {
      me, players, vaults, coins, gate, owPing,
      zones = [], grid = null, designatedCellId = null, decoys = [], lootCrates = [],
      gameMode = 'classic', globalShutdown = false, radarReveal = false,
      safeZoneRadiusM = null, aimHeadingDeg = 0, aimRangeM = 85, aimHalfConeDeg = 11,
      showGrid = true, revealAllScan = false, jammed = false,
      nearestTarget, hiddenDark, accuracyM = 0, headingDeg = 0
    } = args;
    if (!this.map) return;

    const myCell = grid && me ? getGridCellForPos(me.pos, grid) : null;
    if (this.map.getSource('cote-grid-lines-src') && this.map.getSource('cote-grid-cells-src')) {
      if (showGrid && grid) {
        const gData = gridToGeoJSON(grid, {
          activeCellId: myCell?.id || null,
          designatedCellId,
          decoyCellIds: decoys.map((d) => d.cellId)
        });
        this.map.getSource('cote-grid-lines-src').setData(gData.lines);
        this.map.getSource('cote-grid-cells-src').setData(gData.cells);
      } else {
        this.map.getSource('cote-grid-lines-src').setData({ type: 'FeatureCollection', features: [] });
        this.map.getSource('cote-grid-cells-src').setData({ type: 'FeatureCollection', features: [] });
      }
    }

    if (this.map.getSource('zones-src')) {
      this.map.getSource('zones-src').setData(zones.length ? zonesToGeoJSON(zones) : { type: 'FeatureCollection', features: [] });
    }

    if (this.map.getSource('blue-zone-src')) {
      this.map.getSource('blue-zone-src').setData(
        gameMode === 'pubg_royale' && safeZoneRadiusM
          ? circleGeoJSON(this.center, safeZoneRadiusM, 64)
          : { type: 'FeatureCollection', features: [] }
      );
    }

    if (this.map.getSource('aim-cone-src')) {
      this.map.getSource('aim-cone-src').setData(
        gameMode === 'pubg_royale' && me && me.role !== 'captured'
          ? visionConeGeoJSON(me.pos, aimHeadingDeg, aimRangeM, aimHalfConeDeg * 2)
          : { type: 'FeatureCollection', features: [] }
      );
    }

    if (this.map.getSource('route-src')) {
      const features = (!hiddenDark && !jammed && !globalShutdown && gameMode !== 'pubg_royale' && me && nearestTarget)
        ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[me.pos[1], me.pos[0]], [nearestTarget.pos[1], nearestTarget.pos[0]]] } }]
        : [];
      this.map.getSource('route-src').setData({ type: 'FeatureCollection', features });
    }

    if (this.map.getSource('cone-src')) {
      const coneData = (!hiddenDark && me && gameMode !== 'pubg_royale')
        ? visionConeGeoJSON(me.pos, headingDeg || 0, me.role === 'shade' ? 42 : 32, 68)
        : { type: 'FeatureCollection', features: [] };
      this.map.getSource('cone-src').setData(coneData);
    }

    if (this.map.getSource('accuracy-src')) {
      const accRadius = me && Number.isFinite(accuracyM) && accuracyM > 3 && accuracyM < 180 ? accuracyM : 0;
      this.map.getSource('accuracy-src').setData(
        accRadius > 0 ? circlePolygonGeoJSON(me.pos, accRadius, 32) : { type: 'FeatureCollection', features: [] }
      );
    }

    if (this.map.getSource('coins-ground-src')) {
      const coinPts = [];
      for (const c of coins) {
        if (Array.isArray(c.pos)) coinPts.push({ type: 'Feature', properties: { kind: 'coin' }, geometry: { type: 'Point', coordinates: [c.pos[1], c.pos[0]] } });
      }
      for (const d of decoys) {
        if (Array.isArray(d.pos)) coinPts.push({ type: 'Feature', properties: { kind: 'decoy' }, geometry: { type: 'Point', coordinates: [d.pos[1], d.pos[0]] } });
      }
      if (gameMode === 'coin_keep') {
        for (const p of players) {
          if (p.hasCoin && Array.isArray(p.pos)) {
            const selfHidden = (p.gpsHiddenUntil || 0) > Date.now();
            if (p.id === me?.id || (!globalShutdown && !selfHidden) || radarReveal) {
              coinPts.push({ type: 'Feature', properties: { kind: 'holder' }, geometry: { type: 'Point', coordinates: [p.pos[1], p.pos[0]] } });
            }
          }
        }
      }
      this.map.getSource('coins-ground-src').setData({ type: 'FeatureCollection', features: coinPts });
    }

    const activeKeys = new Set();

    if (showGrid && grid && designatedCellId && (gameMode === 'classic' || gameMode === 'cote_y3v3')) {
      const cell = grid.cells.find((c) => c.id === designatedCellId);
      if (cell) {
        const key = `spot-${cell.id}`;
        activeKeys.add(key);
        this.syncMarker(key, cell.center, designatedSpotHtml(cell.id), key, false, () => this.onObjectiveClick?.({ kind: 'spot', id: cell.id, pos: cell.center, label: `Spot ${cell.id}` }));
      }
    }

    for (const d of decoys) {
      const key = `decoy-${d.id}`;
      const dDist = me?.pos ? Math.round(haversineM(me.pos, d.pos)) : null;
      activeKeys.add(key);
      this.syncMarker(key, d.pos, coinMarkerHtml(true, dDist), `${key}-${dDist}`, false, () => this.onObjectiveClick?.({ kind: 'decoy', id: d.id, pos: d.pos, label: 'Signal' }));
    }
    for (const lc of lootCrates) {
      const key = `loot-${lc.id}`;
      const lDist = me?.pos ? Math.round(haversineM(me.pos, lc.pos)) : null;
      activeKeys.add(key);
      this.syncMarker(key, lc.pos, lootCrateHtml(lc.label || 'LOOT', lDist), `${key}-${lDist}`, false, () => this.onObjectiveClick?.({ kind: 'loot', id: lc.id, pos: lc.pos, label: lc.label || 'Loot Crate' }));
    }
    for (const z of zones) {
      if (z.state === 'neutral') continue;
      const key = `zone-${z.id}`;
      const sig = `${z.id}-${z.state}`;
      const cls = z.state === 'storm' ? 'crimson' : z.state === 'safe' ? 'volt' : '';
      const lbl = z.state === 'storm' ? `${z.id} · STORM` : z.state === 'surge' ? `${z.id} · SURGE` : `${z.id} · SAFE`;
      activeKeys.add(key);
      this.syncMarker(key, z.center, `<div class="map-tag-wrap"><div class="map-pill-label ${cls}">${lbl}</div></div>`, sig, false);
    }
    for (const v of vaults) {
      const key = `vault-${v.id}`;
      const vDist = me?.pos ? Math.round(haversineM(me.pos, v.pos)) : null;
      activeKeys.add(key);
      this.syncMarker(key, v.pos, vaultMarkerHtml(v.id, vDist), `${key}-${vDist}`, false, () => this.onObjectiveClick?.({ kind: 'vault', id: v.id, pos: v.pos, label: `Vault ${v.id}` }));
    }
    for (const c of coins) {
      const key = `coin-${c.id}`;
      const cDist = me?.pos ? Math.round(haversineM(me.pos, c.pos)) : null;
      activeKeys.add(key);
      this.syncMarker(key, c.pos, coinMarkerHtml(false, cDist), `${key}-${cDist}`, false, () => this.onObjectiveClick?.({ kind: 'coin', id: c.id, pos: c.pos, label: `Coin` }));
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

    const now = Date.now();
    const isOw = me?.role === 'overwatch';
    const isShade = me?.role === 'shade';
    const isMastermind = me?.role === 'mastermind';
    const coinBlink = (now % 4000) < 900;
    const playerDots = [];
    const denseMode = players.length > 16;

    for (const p of players) {
      if (p.role === 'captured' || p.role === 'overwatch' || p.role === 'escaped') continue;
      const isMe = p.id === me?.id;

      if (gameMode === 'pubg_royale') {
        const firedRecently = (p.muzzleFlashUntil || 0) > now;
        const closeBy = me ? haversineM(me.pos, p.pos) <= 20 : false;
        if (!isMe && !firedRecently && !closeBy && !radarReveal) continue;
        const key = `player-${p.id}`;
        const hdg = isMe ? aimHeadingDeg : (p.heading || 0);
        const label = firedRecently && !isMe ? `${p.name} [FIRE]` : p.name;
        const sig = `pubg-${isMe}-${firedRecently}-${label}-${Math.round(hdg / 30)}`;
        activeKeys.add(key);
        this.syncMarker(key, p.pos, playerMarkerHtml(isMe ? 'runner' : 'shade', isMe, 0, label, hdg, false), sig, !isMe);
        continue;
      }

      if (gameMode === 'cote_y3v3') {
        const sameTeam = me && p.team === me.team;
        if (!isMe && !sameTeam && !p.lightOn && !radarReveal) continue;
        const color = p.team === 'B' ? 'crimson' : 'cyan';
        if (Array.isArray(p.pos)) playerDots.push({ type: 'Feature', properties: { color }, geometry: { type: 'Point', coordinates: [p.pos[1], p.pos[0]] } });
        if (denseMode && !isMe && !p.isVip && !sameTeam) continue;
        const key = `player-${p.id}`;
        const hdg = isMe ? headingDeg : (p.heading || 0);
        const sig = `y3-${isMe}-${p.team}-${p.isVip}-${p.name}-${Math.round(hdg / 30)}`;
        activeKeys.add(key);
        this.syncMarker(key, p.pos, playerMarkerHtml(p.role, isMe, 0, p.name, hdg, false, p.team), sig, !isMe);
        continue;
      }

      if (gameMode === 'coin_keep') {
        if (!isMe) {
          if (globalShutdown && !radarReveal) continue;
          const selfHidden = (p.gpsHiddenUntil || 0) > now;
          if (selfHidden && !radarReveal) continue;
        }
        const color = p.hasCoin ? 'amber' : isMe ? 'volt' : 'cyan';
        if (Array.isArray(p.pos)) playerDots.push({ type: 'Feature', properties: { color }, geometry: { type: 'Point', coordinates: [p.pos[1], p.pos[0]] } });
        // Always render Coin Holders & self as full interactive DOM markers even in 100-player mode!
        if (denseMode && !isMe && !p.hasCoin) continue;
        const key = `player-${p.id}`;
        const hdg = isMe ? headingDeg : (p.heading || 0);
        const sig = `ck-${isMe}-${Boolean(p.hasCoin)}-${p.name}-${Math.round(hdg / 30)}`;
        activeKeys.add(key);
        this.syncMarker(key, p.pos, playerMarkerHtml('runner', isMe, p.hasCoin ? 1 : 0, p.name, hdg, Boolean(p.hasCoin)), sig, !isMe, p.hasCoin ? () => this.onObjectiveClick?.({ kind: 'holder', id: p.id, pos: p.pos, label: `Coin Holder: ${p.name}` }) : null);
        continue;
      }

      if (!isMe && !isOw && !revealAllScan) {
        if (hiddenDark || globalShutdown) continue;
        if (isShade && !p.lightOn && !(p.pocket > 0 && coinBlink) && p.role !== 'shade') continue;
      }
      const visRole = (isMe || isOw || (isMastermind && revealAllScan))
        ? p.role
        : (isShade && p.role === 'shade') ? 'shade' : (p.role === 'vanguard' ? 'vanguard' : 'runner');
      const color = visRole === 'shade' ? 'crimson' : visRole === 'mastermind' ? 'indigo' : 'volt';
      if (Array.isArray(p.pos)) playerDots.push({ type: 'Feature', properties: { color }, geometry: { type: 'Point', coordinates: [p.pos[1], p.pos[0]] } });
      if (denseMode && !isMe && visRole !== 'shade') continue;
      const label = (isOw || isMe || (isMastermind && revealAllScan)) ? p.name : 'Agent';
      const key = `player-${p.id}`;
      const hdg = isMe ? headingDeg : (p.heading || 0);
      const sig = `${visRole}-${isMe}-${p.pocket}-${label}-${Math.round(hdg / 30)}`;
      activeKeys.add(key);
      this.syncMarker(key, p.pos, playerMarkerHtml(visRole, isMe, p.pocket, label, hdg, false), sig, !isMe);
    }

    if (this.map.getSource('players-ground-src')) {
      this.map.getSource('players-ground-src').setData({ type: 'FeatureCollection', features: playerDots });
    }

    for (const [key, entry] of this.markerCache.entries()) {
      if (!activeKeys.has(key)) {
        entry.marker.remove();
        this.markerCache.delete(key);
      }
    }
  }

  clearAll() {
    if (this.sonarAnimFrame) cancelAnimationFrame(this.sonarAnimFrame);
    if (this.tracerTimer) clearTimeout(this.tracerTimer);
    if (this.lerpFrame) cancelAnimationFrame(this.lerpFrame);
    for (const entry of this.markerCache.values()) entry.marker.remove();
    this.markerCache.clear();
  }
}
