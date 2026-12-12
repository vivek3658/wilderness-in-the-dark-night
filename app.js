import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { I18N } from './i18n.js';
import { playerMarkerHtml, coinMarkerHtml, vaultMarkerHtml, gateMarkerHtml } from './sprites.js';
import { renderCertificateCanvas } from './certificate.js';
import { haversineM, offsetLatLng, circleGeoJSON, isSpeedTamper } from './game-utils.js';

const CFG = window.APP_CONFIG || {};
const GAME_NAME = CFG.GAME_NAME || 'WILDERNESS IN THE DARK NIGHT';
const PROFILE_CACHE_KEY = 'wilderness_profile_v1';

document.title = GAME_NAME;
document.getElementById('brandHeader').textContent = GAME_NAME;
document.getElementById('lobbyGameName').textContent = GAME_NAME;

// Keyless OpenStreetMap raster style paired with .map-twilight CSS filter for crisp, bright slate streets
const OSM_LIGHT_STYLE = {
  version: 8,
  sources: {
    osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256 }
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#e8ecf2' } },
    { id: 'osm-tiles', type: 'raster', source: 'osm' }
  ]
};

const app = {
  lang: 'en',
  supabase: null,
  onlineMode: false,
  channel: null,
  user: { id: 'local-1', name: 'Aarav', email: '', avatarDataUrl: '' },
  roster: [],
  roomCode: 'NIGHT-404',
  terrain: 'ground',
  durationMins: 60,
  maxCap: 20,
  totalSec: 3600,
  secLeft: 3600,
  nextCoinSec: 120,
  lightOn: true,
  is3D: true,
  tamperFlag: false,
  lastGps: null,
  lastBroadcastAt: 0,
  sonarCd: 0,
  center: [23.0225, 72.5714],
  map: null,
  mapFallbackApplied: false,
  markers: [],
  players: [],
  coins: [],
  vaults: [],
  gate: null,
  owPing: null,
  watchId: null,
  tickHandle: null,
  wakeLock: null,
  deferredInstallPrompt: null
};

const T = (k) => (I18N[app.lang]?.[k] || I18N.en[k] || k);

// PWA Installability & Service Worker Registration
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  app.deferredInstallPrompt = e;
  document.getElementById('installBtn').classList.add('show');
});

document.getElementById('installBtn').onclick = async () => {
  if (!app.deferredInstallPrompt) return;
  app.deferredInstallPrompt.prompt();
  await app.deferredInstallPrompt.userChoice;
  app.deferredInstallPrompt = null;
  document.getElementById('installBtn').classList.remove('show');
};

function applyTranslations() {
  document.querySelectorAll('[data-t]').forEach((el) => {
    el.textContent = T(el.dataset.t);
  });
  renderHud();
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function vibrate(pattern = 60) {
  if (navigator.vibrate) navigator.vibrate(pattern);
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !app.wakeLock) {
      app.wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch { /* Wake lock optional */ }
}

function setToast(msg) {
  document.getElementById('toastText').textContent = msg;
}

function loadCachedProfile() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || 'null');
    if (saved) {
      if (saved.name) {
        app.user.name = saved.name;
        document.getElementById('authName').value = saved.name;
      }
      if (saved.email) {
        app.user.email = saved.email;
        document.getElementById('authEmail').value = saved.email;
      }
      if (saved.avatarDataUrl) {
        app.user.avatarDataUrl = saved.avatarDataUrl;
        document.getElementById('avatarPreview').innerHTML = `<img src="${saved.avatarDataUrl}" alt="Avatar" />`;
      }
    }
  } catch { /* ignore storage errors */ }
}

function saveCachedProfile() {
  try {
    localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({
      name: app.user.name,
      email: app.user.email,
      avatarDataUrl: app.user.avatarDataUrl
    }));
  } catch { /* ignore quota */ }
}

async function initSupabase() {
  loadCachedProfile();
  let url = CFG.SUPABASE_URL || '';
  let key = CFG.SUPABASE_ANON_KEY || '';
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      const data = await res.json();
      url = data.supabaseUrl || url;
      key = data.supabaseAnonKey || key;
    }
  } catch { /* Silent local fallback */ }
  if (url && key) app.supabase = createClient(url, key);
}

function resizeImageToDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 192;
        c.height = 192;
        const ctx = c.getContext('2d');
        const min = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - min) / 2, (img.height - min) / 2, min, min, 0, 0, 192, 192);
        resolve(c.toDataURL('image/jpeg', 0.78));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

document.getElementById('avatarInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  app.user.avatarDataUrl = await resizeImageToDataUrl(file);
  document.getElementById('avatarPreview').innerHTML = `<img src="${app.user.avatarDataUrl}" alt="Avatar" />`;
  saveCachedProfile();
});

document.getElementById('loginBtn').onclick = async () => {
  const name = document.getElementById('authName').value.trim() || 'Aarav';
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPass').value.trim();
  const status = document.getElementById('authStatus');

  app.user.name = name;
  app.user.email = email;
  saveCachedProfile();

  if (!app.supabase) {
    app.onlineMode = false;
    enterLobby();
    return;
  }

  if (!email || !password) {
    status.textContent = 'Enter email & password (or tap Quick Play).';
    return;
  }

  status.textContent = 'Signing in...';
  let { data, error } = await app.supabase.auth.signInWithPassword({ email, password });
  if (error) {
    const signUp = await app.supabase.auth.signUp({ email, password, options: { data: { name } } });
    if (signUp.error) { status.textContent = signUp.error.message; return; }
    data = signUp.data;
  }

  if (data?.user) {
    app.user.id = data.user.id;
    let avatarUrl = '';
    if (app.user.avatarDataUrl.startsWith('data:')) {
      const blob = await (await fetch(app.user.avatarDataUrl)).blob();
      const filePath = `${app.user.id}/avatar.jpg`;
      await app.supabase.storage.from('avatars').upload(filePath, blob, { upsert: true });
      avatarUrl = app.supabase.storage.from('avatars').getPublicUrl(filePath)?.data?.publicUrl || '';
    }
    // Single DB write on login (zero DB calls during live match!)
    await app.supabase.from('profiles').upsert({ id: app.user.id, name, email, avatar_url: avatarUrl });
    app.onlineMode = true;
    status.textContent = '';
    enterLobby();
  }
};

document.getElementById('practiceBtn').onclick = () => {
  app.user.name = document.getElementById('authName').value.trim() || 'Aarav';
  saveCachedProfile();
  app.onlineMode = false;
  enterLobby();
};

function enterLobby() {
  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) document.getElementById('roomCodeInput').value = urlRoom.toUpperCase();
  app.roomCode = document.getElementById('roomCodeInput').value.trim().toUpperCase() || 'NIGHT-404';
  showScreen('lobbyScreen');
  setupRosterAndChannel();
}

function setupRosterAndChannel() {
  const bots = [
    { id: app.user.id, name: app.user.name, avatar: app.user.avatarDataUrl },
    { id: 'bot-2', name: 'Riya', avatar: '' },
    { id: 'bot-3', name: 'Kabir', avatar: '' },
    { id: 'bot-4', name: 'Dev', avatar: '' },
    { id: 'bot-5', name: 'Meera', avatar: '' }
  ];
  app.roster = bots;
  renderRoster(app.onlineMode ? [{ id: app.user.id, name: app.user.name, avatar: app.user.avatarDataUrl }] : bots);

  if (app.onlineMode && app.supabase) {
    if (app.channel) app.supabase.removeChannel(app.channel);
    app.channel = app.supabase.channel(`room:${app.roomCode}`, { config: { presence: { key: app.user.id } } });
    app.channel
      .on('presence', { event: 'sync' }, () => {
        const list = Object.values(app.channel.presenceState()).flat().map((p) => ({
          id: p.id, name: p.name, avatar: p.avatar || ''
        }));
        if (list.length) {
          app.roster = list;
          renderRoster(list);
        }
      })
      .on('broadcast', { event: 'game_event' }, ({ payload }) => handleRemoteEvent(payload))
      .subscribe(async (st) => {
        if (st === 'SUBSCRIBED') {
          await app.channel.track({ id: app.user.id, name: app.user.name, avatar: app.user.avatarDataUrl });
        }
      });
  }
}

function renderRoster(list) {
  document.getElementById('rosterGrid').innerHTML = list.map((p) => `
    <div class="roster-card">
      ${p.avatar ? `<img src="${p.avatar}" alt="${p.name}" />` : `<div class="roster-fallback">${(p.name || 'P')[0].toUpperCase()}</div>`}
      <div style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${p.name}</div>
    </div>
  `).join('');
}

document.getElementById('newCodeBtn').onclick = () => {
  const code = 'NIGHT-' + Math.floor(100 + Math.random() * 899);
  document.getElementById('roomCodeInput').value = code;
  app.roomCode = code;
  setupRosterAndChannel();
};

document.getElementById('copyInviteBtn').onclick = async () => {
  const code = document.getElementById('roomCodeInput').value.trim().toUpperCase();
  const link = `${location.origin}${location.pathname}?room=${encodeURIComponent(code)}`;
  try { await navigator.clipboard.writeText(link); } catch { /* ignore */ }
  document.getElementById('copyInviteBtn').textContent = 'Copied!';
  setTimeout(() => { document.getElementById('copyInviteBtn').textContent = T('btnCopy'); }, 1500);
};

document.querySelectorAll('#terrainChips .chip').forEach((c) => {
  c.onclick = () => {
    document.querySelectorAll('#terrainChips .chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on');
    app.terrain = c.dataset.terrain;
  };
});

document.querySelectorAll('#durChips .chip').forEach((c) => {
  c.onclick = () => {
    document.querySelectorAll('#durChips .chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on');
    app.durationMins = Number(c.dataset.m);
  };
});

document.querySelectorAll('#capChips .chip').forEach((c) => {
  c.onclick = () => {
    document.querySelectorAll('#capChips .chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on');
    app.maxCap = Number(c.dataset.cap);
  };
});

document.getElementById('toggleDemoBtn').onclick = () => {
  document.getElementById('practiceDrawer').classList.toggle('open');
};

document.getElementById('toggle3dBtn').onclick = () => {
  app.is3D = !app.is3D;
  document.getElementById('toggle3dBtn').classList.toggle('on', app.is3D);
  if (app.map) {
    app.map.easeTo({ pitch: app.is3D ? 54 : 0, bearing: app.is3D ? -15 : 0, duration: 450 });
  }
};

document.getElementById('startMatchBtn').onclick = () => {
  app.roomCode = document.getElementById('roomCodeInput').value.trim().toUpperCase() || 'NIGHT-404';
  startMatch(true);
};

function startMatch(isHostTrigger = false) {
  showScreen('gameScreen');
  requestWakeLock();
  const hudAv = document.getElementById('hudAvatar');
  hudAv.innerHTML = app.user.avatarDataUrl
    ? `<img src="${app.user.avatarDataUrl}" alt="Me" />`
    : (app.user.name || 'A')[0].toUpperCase();

  app.totalSec = app.durationMins * 60;
  app.secLeft = app.totalSec;
  app.nextCoinSec = CFG.COIN_INTERVAL_SEC || 120;
  app.lightOn = true;
  app.tamperFlag = false;
  app.gate = null;
  app.owPing = null;

  const startWithCenter = (centerCoords) => {
    app.center = centerCoords;
    initMapAndEntities(isHostTrigger);
  };

  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => startWithCenter([pos.coords.latitude, pos.coords.longitude]),
      () => startWithCenter(app.center),
      { enableHighAccuracy: true, timeout: 3000 }
    );
  } else {
    startWithCenter(app.center);
  }
}

function setupVectorLayers() {
  if (!app.map || !app.map.isStyleLoaded()) return;

  // Color #4e0fd9 renders as Electric Volt-Lime (#b5ef28) through .map-twilight CSS filter
  const lineCol = '#4e0fd9';
  const radius = app.terrain === 'ground' ? 220 : 280;

  if (!app.map.getSource('boundary-src')) {
    app.map.addSource('boundary-src', { type: 'geojson', data: circleGeoJSON(app.center, radius) });
    app.map.addLayer({
      id: 'boundary-line',
      type: 'line',
      source: 'boundary-src',
      paint: { 'line-color': lineCol, 'line-width': 2.5, 'line-dasharray': [3, 3], 'line-opacity': 0.7 }
    });
  } else {
    app.map.getSource('boundary-src').setData(circleGeoJSON(app.center, radius));
  }

  if (!app.map.getSource('route-src')) {
    app.map.addSource('route-src', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    app.map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'route-src',
      paint: { 'line-color': lineCol, 'line-width': 3.5, 'line-dasharray': [2, 2], 'line-opacity': 0.95 }
    });
  }
}

function initMapAndEntities(broadcastStart = false) {
  if (!app.map) {
    app.map = new maplibregl.Map({
      container: 'map',
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [app.center[1], app.center[0]],
      zoom: 17.2,
      pitch: app.is3D ? 54 : 0,
      bearing: app.is3D ? -15 : 0,
      antialias: true
    });

    app.map.on('error', () => {
      if (!app.mapFallbackApplied) {
        app.mapFallbackApplied = true;
        app.map.setStyle(OSM_LIGHT_STYLE);
      }
    });

    app.map.on('style.load', () => {
      setupVectorLayers();
    });

    app.map.on('click', (e) => {
      const me = app.players.find((p) => p.id === app.user.id);
      if (!me) return;
      const clicked = [e.lngLat.lat, e.lngLat.lng];
      if (me.role === 'overwatch') {
        app.owPing = { pos: clicked, ttl: 10 };
        broadcastEvent({ type: 'ow_ping', pos: clicked });
        setToast('Overwatch beacon dropped on 3D map!');
        drawMapEntities();
      } else if (!app.onlineMode) {
        moveMeTo(clicked);
      }
    });
  } else {
    app.map.jumpTo({ center: [app.center[1], app.center[0]], zoom: 17.2, pitch: app.is3D ? 54 : 0 });
    setupVectorLayers();
  }

  if (app.onlineMode && app.roster.length > 1) {
    const shadeIdx = Math.floor(Math.random() * app.roster.length);
    app.vaults = [
      { id: 'A', pos: offsetLatLng(app.center, -95, 55) },
      { id: 'B', pos: offsetLatLng(app.center, 95, -55) }
    ];
    app.coins = [
      { id: 1, pos: offsetLatLng(app.center, 45, 65) },
      { id: 2, pos: offsetLatLng(app.center, -58, -55) }
    ];
    app.players = app.roster.map((r, idx) => ({
      id: r.id,
      name: r.name,
      role: idx === shadeIdx ? 'shade' : 'runner',
      pos: offsetLatLng(app.center, (idx - 1) * 18, (idx % 2 === 0 ? 12 : -12)),
      pocket: 0,
      vaulted: 0,
      lightOn: true
    }));

    if (broadcastStart) {
      broadcastEvent({
        type: 'match_start',
        id: app.user.id,
        center: app.center,
        terrain: app.terrain,
        durationMins: app.durationMins,
        vaults: app.vaults,
        coins: app.coins,
        players: app.players
      });
    }
  } else {
    app.vaults = [
      { id: 'A', pos: offsetLatLng(app.center, -90, 50) },
      { id: 'B', pos: offsetLatLng(app.center, 90, -50) }
    ];
    app.coins = [
      { id: 1, pos: offsetLatLng(app.center, 42, 65) },
      { id: 2, pos: offsetLatLng(app.center, -58, -55) }
    ];
    app.players = [
      { id: app.user.id, name: app.user.name, role: 'runner', pos: [...app.center], pocket: 0, vaulted: 0, lightOn: true },
      { id: 'bot-2', name: 'Riya', role: 'runner', pos: offsetLatLng(app.center, 34, 28), pocket: 1, vaulted: 1, lightOn: true },
      { id: 'bot-3', name: 'Kabir', role: 'runner', pos: offsetLatLng(app.center, -46, 22), pocket: 0, vaulted: 2, lightOn: false },
      { id: 'bot-4', name: 'Dev', role: 'runner', pos: offsetLatLng(app.center, 66, -38), pocket: 1, vaulted: 0, lightOn: true },
      { id: 'bot-5', name: 'Meera', role: 'shade', pos: offsetLatLng(app.center, -80, -76), pocket: 0, vaulted: 0, lightOn: true }
    ];
  }

  startLiveGpsWatch();
  if (app.tickHandle) clearInterval(app.tickHandle);
  app.tickHandle = setInterval(gameTick, 1000);
  drawMapEntities();
  renderHud();
}

function startLiveGpsWatch() {
  if (app.watchId && navigator.geolocation) navigator.geolocation.clearWatch(app.watchId);
  if (!navigator.geolocation) return;
  app.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (!app.onlineMode) return;
      const next = [pos.coords.latitude, pos.coords.longitude];
      const now = Date.now();
      const moved = app.lastGps ? haversineM(app.lastGps.pos, next) : 99;
      if (moved >= 2 || now - app.lastBroadcastAt >= 1500) {
        moveMeTo(next);
      }
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 1000 }
  );
}

function moveMeTo(newPos) {
  const me = app.players.find((p) => p.id === app.user.id);
  if (!me || me.role === 'overwatch' || me.role === 'captured') return;

  const now = Date.now();
  if (app.onlineMode && app.lastGps && isSpeedTamper(app.lastGps.pos, app.lastGps.ts, newPos, now, 14)) {
    app.tamperFlag = true;
    vibrate([120, 60, 120]);
    setToast('Speed anomaly detected — actions paused briefly.');
  }
  app.lastGps = { pos: newPos, ts: now };
  me.pos = newPos;

  const limit = app.terrain === 'ground' ? 220 : 280;
  const out = haversineM(app.center, newPos) > limit;
  document.getElementById('mistBorder').classList.toggle('warn', out);
  if (out) vibrate([160, 80, 160]);

  if (me.role !== 'shade') {
    const cIdx = app.coins.findIndex((c) => haversineM(me.pos, c.pos) <= (CFG.PICKUP_RADIUS_M || 14));
    if (cIdx !== -1) {
      const taken = app.coins.splice(cIdx, 1)[0];
      me.pocket++;
      vibrate([60, 40, 60]);
      setToast(`Grabbed Coin! Pocket = ${me.pocket} — Sprint to Vault A or B!`);
      broadcastEvent({ type: 'coin_taken', id: app.user.id, coinId: taken.id });
    }
  }

  if (app.gate && (me.role === 'vanguard' || (app.gate.lastHope && me.role === 'runner'))) {
    if (haversineM(me.pos, app.gate.pos) <= 22) {
      triggerFinish('ESCAPED');
      return;
    }
  }

  if (now - app.lastBroadcastAt >= 1200 || !app.onlineMode) {
    app.lastBroadcastAt = now;
    broadcastEvent({ type: 'pos', id: app.user.id, pos: me.pos, pocket: me.pocket, lightOn: me.lightOn, role: me.role });
  }
  drawMapEntities();
  renderHud();
}

function broadcastEvent(payload) {
  if (app.onlineMode && app.channel) {
    app.channel.send({ type: 'broadcast', event: 'game_event', payload });
  }
}

function handleRemoteEvent(payload) {
  if (!payload || payload.id === app.user.id) return;
  if (payload.type === 'match_start') {
    app.center = payload.center;
    app.terrain = payload.terrain;
    app.durationMins = payload.durationMins;
    app.vaults = payload.vaults;
    app.coins = payload.coins;
    app.players = payload.players;
    showScreen('gameScreen');
    requestWakeLock();
    initMapAndEntities(false);
  } else if (payload.type === 'pos') {
    const t = app.players.find((p) => p.id === payload.id);
    if (t) {
      Object.assign(t, { pos: payload.pos, pocket: payload.pocket, lightOn: payload.lightOn, role: payload.role });
      drawMapEntities();
    }
  } else if (payload.type === 'coin_taken') {
    app.coins = app.coins.filter((c) => c.id !== payload.coinId);
    drawMapEntities();
  } else if (payload.type === 'coin_spawn') {
    app.coins.push(payload.coin);
    vibrate(40);
    setToast('2-MIN COIN DROPPED! Grab it before rivals!');
    drawMapEntities();
  } else if (payload.type === 'steal') {
    if (payload.victimId === app.user.id) {
      const me = app.players.find((p) => p.id === app.user.id);
      if (me && me.pocket > 0) me.pocket--;
      vibrate([120, 50, 120]);
      setToast('A RIVAL STOLE YOUR COIN! Chase them down!');
      renderHud();
    }
  } else if (payload.type === 'capture') {
    if (payload.victimId === app.user.id) {
      const me = app.players.find((p) => p.id === app.user.id);
      if (me) { me.pocket = 0; me.role = 'captured'; }
      vibrate([150, 60, 150, 60, 200]);
      triggerFinish('CAPTURED');
    }
  } else if (payload.type === 'gate_open') {
    app.gate = payload.gate;
    vibrate([80, 40, 80]);
    drawMapEntities();
    renderHud();
  } else if (payload.type === 'ow_msg') {
    vibrate(50);
    setToast(`OVERWATCH: ${payload.msg}`);
  } else if (payload.type === 'ow_ping') {
    app.owPing = { pos: payload.pos, ttl: 10 };
    drawMapEntities();
  }
}

function gameTick() {
  if (app.secLeft > 0) app.secLeft--;
  app.nextCoinSec--;
  if (app.nextCoinSec <= 0) {
    app.nextCoinSec = CFG.COIN_INTERVAL_SEC || 120;
    spawnRandomCoin();
  }
  if (app.sonarCd > 0) app.sonarCd--;
  if (app.gate) {
    app.gate.ttl--;
    if (app.gate.ttl <= 0) { app.gate = null; setToast('30s Exit Gate closed!'); }
  }
  if (app.owPing) {
    app.owPing.ttl--;
    if (app.owPing.ttl <= 0) app.owPing = null;
  }

  // Heartbeat haptic proximity alert when Shade approaches
  const me = app.players.find((p) => p.id === app.user.id);
  if (me && me.role !== 'shade' && me.role !== 'overwatch' && me.role !== 'captured') {
    const shade = app.players.find((p) => p.role === 'shade');
    if (shade) {
      const sd = haversineM(me.pos, shade.pos);
      if (sd < 15) vibrate([65, 55, 65]);
      else if (sd < 28 && app.secLeft % 2 === 0) vibrate(45);
    }
  }

  if (!app.onlineMode) {
    for (const p of app.players) {
      if (p.id === app.user.id || p.role === 'captured' || p.role === 'overwatch') continue;
      p.pos = offsetLatLng(p.pos, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
    }
  }
  drawMapEntities();
  renderHud();
}

function spawnRandomCoin() {
  const coin = { id: Date.now(), pos: offsetLatLng(app.center, (Math.random() - 0.5) * 210, (Math.random() - 0.5) * 210) };
  app.coins.push(coin);
  broadcastEvent({ type: 'coin_spawn', id: app.user.id, coin });
  vibrate(40);
  setToast('2-MIN COIN DROPPED! Grab it before rivals!');
}

function addDomMarker(pos, html) {
  const el = document.createElement('div');
  el.innerHTML = html.trim();
  const marker = new maplibregl.Marker({ element: el.firstElementChild, anchor: 'bottom' })
    .setLngLat([pos[1], pos[0]])
    .addTo(app.map);
  app.markers.push(marker);
}

function getNearestTarget(me) {
  if (!me) return null;
  let target = null, label = 'Nearest Target', best = Infinity;
  if (app.gate && (me.role === 'vanguard' || app.gate.lastHope)) {
    return { pos: app.gate.pos, dist: haversineM(me.pos, app.gate.pos), label: 'Exit Gate' };
  }
  if (me.pocket > 0 && me.role !== 'shade') {
    app.vaults.forEach((v) => {
      const d = haversineM(me.pos, v.pos);
      if (d < best) { best = d; target = v.pos; label = `Vault ${v.id}`; }
    });
  } else if (me.role !== 'shade' && app.coins.length) {
    app.coins.forEach((c) => {
      const d = haversineM(me.pos, c.pos);
      if (d < best) { best = d; target = c.pos; label = 'Nearest Coin'; }
    });
  } else if (me.role === 'shade') {
    app.players.filter((p) => p.role !== 'shade' && p.role !== 'captured' && p.role !== 'overwatch').forEach((p) => {
      const d = haversineM(me.pos, p.pos);
      if (d < best) { best = d; target = p.pos; label = 'Nearest Runner'; }
    });
  }
  return target ? { pos: target, dist: best, label } : null;
}

function drawMapEntities() {
  if (!app.map) return;

  app.markers.forEach((m) => m.remove());
  app.markers = [];

  const me = app.players.find((p) => p.id === app.user.id);
  const isOw = me?.role === 'overwatch';
  const isShade = me?.role === 'shade';
  const hiddenDark = !isOw && !isShade && !app.lightOn;

  document.getElementById('stealthVeil').classList.toggle('on', hiddenDark);

  const nearest = getNearestTarget(me);
  if (app.map.getSource('route-src')) {
    const features = (!hiddenDark && me && nearest)
      ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[me.pos[1], me.pos[0]], [nearest.pos[1], nearest.pos[0]]] } }]
      : [];
    app.map.getSource('route-src').setData({ type: 'FeatureCollection', features });
  }

  if (!hiddenDark) {
    app.vaults.forEach((v) => addDomMarker(v.pos, vaultMarkerHtml(v.id)));
    app.coins.forEach((c) => addDomMarker(c.pos, coinMarkerHtml()));
  }

  if (app.gate) addDomMarker(app.gate.pos, gateMarkerHtml(app.gate.lastHope, app.gate.ttl));
  if (app.owPing) addDomMarker(app.owPing.pos, `<div class="map-tag-wrap"><div class="map-pill-label volt">OVERWATCH PING</div><div class="map-orb volt"></div></div>`);

  const coinBlink = (Date.now() % 4000) < 900;
  app.players.forEach((p) => {
    if (p.role === 'captured' || p.role === 'overwatch') return;
    const isMe = p.id === app.user.id;
    if (!isMe && !isOw) {
      if (hiddenDark) return;
      if (isShade && !p.lightOn && !(p.pocket > 0 && coinBlink) && p.role !== 'shade') return;
    }
    const visRole = (isMe || isOw || isShade) ? p.role : 'runner';
    const label = isOw ? p.name : `Agent ${p.id === app.user.id ? '' : '#' + p.id.replace('bot-', '')}`;
    addDomMarker(p.pos, playerMarkerHtml(visRole, isMe, p.pocket, label));
  });
}

function renderHud() {
  const me = app.players.find((p) => p.id === app.user.id);
  if (!me) return;

  const mm = String(Math.floor(app.secLeft / 60)).padStart(2, '0');
  const ss = String(app.secLeft % 60).padStart(2, '0');
  const timerPill = document.getElementById('timerPill');
  timerPill.textContent = `${mm}:${ss}`;
  const isFinal20 = app.secLeft <= app.totalSec * (CFG.FINAL_HOPE_PCT || 0.2);
  timerPill.className = 'glass-pill' + (isFinal20 ? ' danger' : '');

  const cm = Math.floor(app.nextCoinSec / 60);
  const cs = String(app.nextCoinSec % 60).padStart(2, '0');
  document.getElementById('coinClock').textContent = `${cm}:${cs}`;

  document.getElementById('pocketVal').textContent = `${me.pocket} 🪙`;
  document.getElementById('vaultVal').textContent = `${me.vaulted}/3`;

  const nearest = getNearestTarget(me);
  document.getElementById('nearestDist').innerHTML = nearest ? `${Math.round(nearest.dist)} <small>m</small>` : `-- <small>m</small>`;
  document.getElementById('nearestLabel').innerHTML = `${nearest ? nearest.label : 'Scanning'} · <span id="roleVal" style="color:${me.role === 'shade' ? 'var(--crimson)' : 'var(--volt)'}; font-weight:800;">${T(me.role)}</span>`;

  const shade = app.players.find((p) => p.role === 'shade');
  const shadeDist = shade ? haversineM(me.pos, shade.pos) : 999;
  document.getElementById('bpmPill').textContent = me.role === 'shade' ? 'SHADE' : `${shadeDist < 20 ? 148 : shadeDist < 45 ? 108 : 68} BPM`;

  const gb = document.getElementById('gateBanner');
  gb.classList.toggle('show', Boolean(app.gate));
  if (app.gate) {
    gb.classList.toggle('lasthope', app.gate.lastHope);
    document.getElementById('gateText').textContent = app.gate.lastHope ? 'FINAL 20% GATE — ANYONE CAN EXIT!' : 'VANGUARD GATE OPEN (3/3 ONLY)';
    document.getElementById('gateClock').textContent = `${app.gate.ttl}s`;
  }

  const dock = document.getElementById('actionDock');
  const nearOther = app.players.find((p) => p.id !== me.id && p.role !== 'captured' && p.role !== 'overwatch' && haversineM(me.pos, p.pos) <= (CFG.STEAL_RADIUS_M || 15));

  if (me.role === 'overwatch') {
    dock.innerHTML = `
      <button class="act-tile volt" id="owHintBtn"><span class="ico">📍</span><span class="lbl">Ping Map</span><span class="sub">Tap 3D map</span></button>
      <button class="act-tile crimson" id="owA"><span class="ico">⚠️</span><span class="lbl">Warn Shade</span><span class="sub">Alert allies</span></button>
      <button class="act-tile" id="owB"><span class="ico">🪙</span><span class="lbl">Call Coin</span><span class="sub">Guide Runners</span></button>
    `;
    document.getElementById('owHintBtn').onclick = () => setToast('Tap anywhere on the 3D map to drop a beacon!');
    document.getElementById('owA').onclick = () => { broadcastEvent({ type: 'ow_msg', msg: '⚠️ Shade nearby!' }); setToast('Sent warning to Runners!'); };
    document.getElementById('owB').onclick = () => { broadcastEvent({ type: 'ow_msg', msg: '🪙 Coin spotted ahead!' }); setToast('Sent Coin alert to Runners!'); };
  } else if (me.role === 'shade') {
    const canCapture = nearOther && nearOther.role !== 'shade';
    dock.innerHTML = `
      <button class="act-tile crimson" id="capBtn" ${!canCapture ? 'disabled' : ''}>
        <span class="ico">💀</span>
        <span class="lbl">${T('capture')}</span>
        <span class="sub">${canCapture ? nearOther.name : 'Get ≤15m'}</span>
      </button>
      <button class="act-tile" id="sonarBtn" ${app.sonarCd > 0 ? 'disabled' : ''}>
        <span class="ico">📡</span>
        <span class="lbl">${app.sonarCd > 0 ? `${app.sonarCd}s` : T('sonar')}</span>
        <span class="sub">3s echo check</span>
      </button>
      <button class="act-tile" id="shadeTip">
        <span class="ico">👁️</span>
        <span class="lbl">Hide Rule</span>
        <span class="sub">Coins blink 4s</span>
      </button>
    `;
    document.getElementById('capBtn').onclick = () => {
      if (!canCapture) return;
      for (let i = 0; i < nearOther.pocket; i++) {
        app.coins.push({ id: Date.now() + i, pos: offsetLatLng(nearOther.pos, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14) });
      }
      nearOther.pocket = 0;
      nearOther.role = 'captured';
      broadcastEvent({ type: 'capture', id: app.user.id, victimId: nearOther.id });
      vibrate([80, 40, 80]);
      setToast(`Captured ${nearOther.name}! Pocket coins dropped!`);
      drawMapEntities();
      renderHud();
    };
    document.getElementById('sonarBtn').onclick = () => {
      app.sonarCd = 12;
      app.players.filter((p) => p.role !== 'shade').forEach((p) => {
        const el = document.createElement('div');
        el.innerHTML = `<div class="map-orb crimson"></div>`;
        const m = new maplibregl.Marker({ element: el.firstElementChild }).setLngLat([p.pos[1], p.pos[0]]).addTo(app.map);
        setTimeout(() => m.remove(), 2500);
      });
      setToast('Sonar Echo pulsed last positions!');
      renderHud();
    };
    document.getElementById('shadeTip').onclick = () => setToast('Hidden Runners are invisible unless carrying Pocket Coins!');
  } else {
    const nearVault = app.vaults.find((v) => haversineM(me.pos, v.pos) <= 20);
    const canSteal = nearOther && nearOther.pocket > 0 && !app.tamperFlag;
    const canDeposit = me.pocket > 0 && Boolean(nearVault) && !app.tamperFlag;

    dock.innerHTML = `
      <button class="act-tile ${app.lightOn ? 'volt' : ''}" id="lightBtn">
        <span class="ico">${app.lightOn ? '🔦' : '🌑'}</span>
        <span class="lbl">${app.lightOn ? 'Light ON' : 'Hidden'}</span>
        <span class="sub">${app.lightOn ? 'Tap to Hide' : 'Invisible'}</span>
      </button>
      <button class="act-tile ${canSteal ? 'crimson' : ''}" id="stealBtn" ${!canSteal ? 'disabled' : ''}>
        <span class="ico">⚡</span>
        <span class="lbl">${T('steal')}</span>
        <span class="sub">${canSteal ? nearOther.name : 'Near ≤15m'}</span>
      </button>
      <button class="act-tile ${canDeposit ? 'volt' : ''}" id="depBtn" ${!canDeposit ? 'disabled' : ''}>
        <span class="ico">🛡️</span>
        <span class="lbl">${T('deposit')}</span>
        <span class="sub">${canDeposit ? `Vault ${nearVault.id}` : 'Go to Vault'}</span>
      </button>
    `;
    document.getElementById('lightBtn').onclick = () => {
      app.lightOn = !app.lightOn;
      me.lightOn = app.lightOn;
      broadcastEvent({ type: 'pos', id: app.user.id, pos: me.pos, pocket: me.pocket, lightOn: me.lightOn, role: me.role });
      drawMapEntities();
      renderHud();
    };
    document.getElementById('stealBtn').onclick = () => {
      if (!canSteal) return;
      nearOther.pocket--;
      me.pocket++;
      broadcastEvent({ type: 'steal', id: app.user.id, victimId: nearOther.id });
      vibrate([80, 40, 80]);
      setToast(`Stole 1 Coin from ${nearOther.name}! Sprint to a Vault!`);
      drawMapEntities();
      renderHud();
    };
    document.getElementById('depBtn').onclick = () => {
      if (!canDeposit) return;
      me.vaulted = Math.min(3, me.vaulted + me.pocket);
      me.pocket = 0;
      vibrate(90);
      if (me.vaulted >= 3) {
        me.role = 'vanguard';
        setToast('3/3 VAULTED! You are VANGUARD — Reach a 30s Gate!');
      } else {
        setToast(`Deposited safely! Pocket = 0. Vault: ${me.vaulted}/3`);
      }
      broadcastEvent({ type: 'pos', id: app.user.id, pos: me.pos, pocket: me.pocket, lightOn: me.lightOn, role: me.role });
      drawMapEntities();
      renderHud();
    };
  }
}

async function triggerFinish(outcome) {
  const me = app.players.find((p) => p.id === app.user.id);
  const shade = app.players.find((p) => p.role === 'shade');
  document.getElementById('certModal').classList.add('show');
  document.getElementById('certOutcomeBadge').textContent = outcome;
  document.getElementById('enterOwBtn').style.display = outcome === 'ESCAPED' ? 'block' : 'none';

  await renderCertificateCanvas(document.getElementById('certCanvas'), {
    gameName: GAME_NAME,
    playerName: app.user.name,
    avatarDataUrl: app.user.avatarDataUrl,
    role: (me?.role || 'runner').toUpperCase(),
    outcome,
    vaulted: me?.vaulted || 0,
    roomCode: app.roomCode,
    shadeName: shade?.name || 'Meera'
  });

  // Single end-of-match DB write
  if (app.onlineMode && app.supabase && app.user.id) {
    await app.supabase.from('match_results').insert({
      room_code: app.roomCode,
      player_id: app.user.id,
      player_name: app.user.name,
      final_role: me?.role || 'runner',
      outcome,
      vaulted_coins: me?.vaulted || 0
    });
  }
}

document.getElementById('pCoinBtn').onclick = () => spawnRandomCoin();
document.getElementById('pNearBtn').onclick = () => {
  const me = app.players.find((p) => p.id === app.user.id);
  const other = app.players.find((p) => p.id !== app.user.id && p.role !== 'shade');
  if (me && other) {
    other.pos = offsetLatLng(me.pos, 4, 4);
    other.pocket = Math.max(1, other.pocket);
    setToast(`${other.name} is right beside you with ${other.pocket} Coin! Tap STEAL!`);
    drawMapEntities();
    renderHud();
  }
};
document.getElementById('pGateBtn').onclick = () => {
  app.gate = { pos: offsetLatLng(app.center, 40, -35), ttl: 30, lastHope: false };
  broadcastEvent({ type: 'gate_open', id: app.user.id, gate: app.gate });
  vibrate([80, 40, 80]);
  setToast('30s Vanguard Gate opened! Only 3/3 Vanguards can exit!');
  drawMapEntities();
  renderHud();
};
document.getElementById('pFinalBtn').onclick = () => {
  app.secLeft = Math.round(app.totalSec * 0.15);
  app.gate = { pos: offsetLatLng(app.center, -35, 40), ttl: 30, lastHope: true };
  broadcastEvent({ type: 'gate_open', id: app.user.id, gate: app.gate });
  vibrate([80, 40, 80]);
  setToast('FINAL 20% TIME! Random Gate open — ANYONE can escape!');
  drawMapEntities();
  renderHud();
};
document.getElementById('pShadeBtn').onclick = () => {
  const me = app.players.find((p) => p.id === app.user.id);
  if (me) {
    me.role = me.role === 'shade' ? 'runner' : 'shade';
    setToast(`Switched view to ${me.role.toUpperCase()}!`);
    drawMapEntities();
    renderHud();
  }
};
document.getElementById('pEndBtn').onclick = () => triggerFinish('ESCAPED');

document.getElementById('downloadCertBtn').onclick = () => {
  const link = document.createElement('a');
  link.download = `wilderness-certificate-${app.roomCode}.png`;
  link.href = document.getElementById('certCanvas').toDataURL('image/png');
  link.click();
};

document.getElementById('shareCertBtn').onclick = async () => {
  const canvas = document.getElementById('certCanvas');
  canvas.toBlob(async (blob) => {
    if (navigator.share && blob) {
      const file = new File([blob], 'certificate.png', { type: 'image/png' });
      try { await navigator.share({ title: GAME_NAME, files: [file] }); } catch { /* cancelled */ }
    } else {
      document.getElementById('downloadCertBtn').click();
    }
  });
};

document.getElementById('enterOwBtn').onclick = () => {
  const me = app.players.find((p) => p.id === app.user.id);
  if (me) me.role = 'overwatch';
  document.getElementById('certModal').classList.remove('show');
  setToast('OVERWATCH MODE: Tap 3D map to drop beacons for friends!');
  drawMapEntities();
  renderHud();
};

document.getElementById('backLobbyBtn').onclick = () => {
  document.getElementById('certModal').classList.remove('show');
  showScreen('lobbyScreen');
};

document.querySelectorAll('.lang-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll(`.lang-btn[data-lang="${btn.dataset.lang}"]`).forEach((b) => b.classList.add('active'));
    app.lang = btn.dataset.lang;
    applyTranslations();
  };
});

initSupabase().then(applyTranslations);
