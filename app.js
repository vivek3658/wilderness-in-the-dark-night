import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { I18N } from './i18n.js';
import { playerMarkerHtml, coinMarkerHtml, vaultMarkerHtml, gateMarkerHtml } from './sprites.js';
import { renderCertificateCanvas } from './certificate.js';
import {
  haversineM,
  offsetLatLng,
  bearingDeg,
  compassDirection,
  circleGeoJSON,
  isSpeedTamper,
  assignMatchRoles
} from './game-utils.js';

const CFG = window.APP_CONFIG || {};
const GAME_NAME = CFG.GAME_NAME || 'WILDERNESS IN THE DARK NIGHT';
const PROFILE_CACHE_KEY = 'wilderness_prod_user_v1';

document.title = GAME_NAME;
document.getElementById('brandHeader').textContent = GAME_NAME;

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
  channel: null,
  user: null, // { id, name, email, avatar }
  isHost: false,
  roomCode: '',
  matchId: '',
  terrain: 'ground',
  durationMins: 60,
  maxCap: 20,
  prepLeft: 0,
  totalSec: 3600,
  secLeft: 3600,
  nextCoinSec: 120,
  lightOn: true,
  is3D: true,
  followGps: true,
  tamperFlag: false,
  lastGps: null,
  lastBroadcastAt: 0,
  sonarCd: 0,
  center: [23.0225, 72.5714],
  map: null,
  mapFallbackApplied: false,
  markers: [],
  roster: [],
  players: [],
  coins: [],
  vaults: [],
  gate: null,
  owPing: null,
  watchId: null,
  tickHandle: null,
  prepHandle: null,
  wakeLock: null,
  deferredInstallPrompt: null
};

const T = (k) => (I18N[app.lang]?.[k] || I18N.en[k] || k);

// PWA Service Worker & Standalone Install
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
  } catch { /* ignore */ }
}

function releaseWakeLock() {
  if (app.wakeLock) {
    app.wakeLock.release().catch(() => {});
    app.wakeLock = null;
  }
}

function setToast(msg) {
  document.getElementById('toastText').textContent = msg;
}

function loadSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || 'null');
    if (saved?.id && saved?.email) {
      app.user = saved;
      document.getElementById('authName').value = saved.name || '';
      document.getElementById('authEmail').value = saved.email || '';
      if (saved.avatar) {
        document.getElementById('avatarPreview').innerHTML = `<img src="${saved.avatar}" alt="Avatar" />`;
      }
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

function saveSession(user) {
  app.user = user;
  try { localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(user)); } catch { /* ignore */ }
}

async function initBackend() {
  let url = CFG.SUPABASE_URL || '';
  let key = CFG.SUPABASE_ANON_KEY || '';
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      const data = await res.json();
      url = data.supabaseUrl || url;
      key = data.supabaseAnonKey || key;
    }
  } catch { /* ignore */ }
  if (url && key) app.supabase = createClient(url, key);

  if (loadSession()) {
    enterChoiceScreen();
  }
}

// Compress Avatar to ~4KB 128x128 JPEG for zero storage overhead & instant sync
function resizeAvatar(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const ctx = c.getContext('2d');
        const min = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - min) / 2, (img.height - min) / 2, min, min, 0, 0, 128, 128);
        resolve(c.toDataURL('image/jpeg', 0.72));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

let pendingAvatarData = '';
document.getElementById('avatarInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  pendingAvatarData = await resizeAvatar(file);
  document.getElementById('avatarPreview').innerHTML = `<img src="${pendingAvatarData}" alt="Avatar" />`;
});

// Strict Production Auth via login_player RPC (Zero email rate limit!)
document.getElementById('loginBtn').onclick = async () => {
  const name = document.getElementById('authName').value.trim();
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPass').value;
  const status = document.getElementById('authStatus');

  if (!name || name.length < 2) { status.textContent = 'Enter your name (min 2 chars).'; return; }
  if (!email || !email.includes('@')) { status.textContent = 'Enter a valid email address.'; return; }
  if (!password || password.length < 4) { status.textContent = 'Password must be at least 4 characters.'; return; }

  if (!app.supabase) {
    status.textContent = 'Server configuration missing. Check deployment settings.';
    return;
  }

  status.textContent = 'Verifying...';
  const avatarToSave = pendingAvatarData || app.user?.avatar || '';
  const { data, error } = await app.supabase.rpc('login_player', {
    p_name: name,
    p_email: email,
    p_password: password,
    p_avatar: avatarToSave
  });

  if (error || !data) {
    status.textContent = error?.message || 'Sign-in failed. Try again.';
    return;
  }

  status.textContent = '';
  saveSession({
    id: data.id,
    name: data.name,
    email: data.email,
    avatar: data.avatar || avatarToSave
  });
  enterChoiceScreen();
};

function enterChoiceScreen() {
  document.getElementById('choiceUserTag').textContent = app.user.name.toUpperCase();
  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) {
    app.isHost = false;
    joinLobbyRoom(urlRoom.trim().toUpperCase());
    return;
  }
  showScreen('choiceScreen');
}

document.getElementById('signOutBtn').onclick = () => {
  localStorage.removeItem(PROFILE_CACHE_KEY);
  app.user = null;
  pendingAvatarData = '';
  showScreen('authScreen');
};

document.getElementById('goCreateBtn').onclick = () => {
  app.isHost = true;
  const code = 'NIGHT-' + Math.floor(100 + Math.random() * 899);
  joinLobbyRoom(code);
};

document.getElementById('goJoinBtn').onclick = () => {
  document.getElementById('joinStatus').textContent = '';
  showScreen('joinScreen');
};

document.getElementById('joinBackBtn').onclick = () => showScreen('choiceScreen');

document.getElementById('joinConfirmBtn').onclick = () => {
  const code = document.getElementById('joinCodeInput').value.trim().toUpperCase();
  if (!code || code.length < 4) {
    document.getElementById('joinStatus').textContent = 'Enter a valid Invite Code (e.g. NIGHT-404).';
    return;
  }
  app.isHost = false;
  joinLobbyRoom(code);
};

// Lobby & Presence Sync
function joinLobbyRoom(code) {
  app.roomCode = code;
  document.getElementById('lobbyCodeDisplay').textContent = code;
  document.getElementById('lobbyRoleBadge').textContent = app.isHost ? 'HOST' : 'PLAYER';
  document.getElementById('lobbyError').textContent = '';

  document.getElementById('startMatchBtn').style.display = app.isHost ? 'flex' : 'none';
  document.getElementById('waitingHostBox').style.display = app.isHost ? 'none' : 'block';
  document.querySelectorAll('#hostSettingsCard .chip').forEach((c) => {
    c.disabled = !app.isHost;
    c.style.pointerEvents = app.isHost ? 'auto' : 'none';
  });

  showScreen('lobbyScreen');
  connectRoomChannel();
}

function connectRoomChannel() {
  if (!app.supabase) return;
  if (app.channel) app.supabase.removeChannel(app.channel);

  app.channel = app.supabase.channel(`room:${app.roomCode}`, {
    config: { presence: { key: app.user.id } }
  });

  app.channel
    .on('presence', { event: 'sync' }, () => {
      const raw = Object.values(app.channel.presenceState()).flat();
      const mapById = new Map();
      for (const p of raw) {
        if (p?.id) mapById.set(p.id, { id: p.id, name: p.name, avatar: p.avatar || '', isHost: Boolean(p.isHost) });
      }
      app.roster = Array.from(mapById.values()).sort((a, b) => a.id.localeCompare(b.id));
      renderRoster();
    })
    .on('broadcast', { event: 'game_event' }, ({ payload }) => handleRemoteEvent(payload))
    .subscribe(async (st) => {
      if (st === 'SUBSCRIBED') {
        await app.channel.track({
          id: app.user.id,
          name: app.user.name,
          avatar: app.user.avatar || '',
          isHost: app.isHost
        });
      }
    });
}

function renderRoster() {
  document.getElementById('rosterCount').textContent = String(app.roster.length);
  document.getElementById('rosterGrid').innerHTML = app.roster.map((p) => `
    <div class="roster-card">
      ${p.avatar ? `<img src="${p.avatar}" alt="${p.name}" />` : `<div class="roster-fallback">${(p.name || 'P')[0].toUpperCase()}</div>`}
      <div style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${p.name}${p.isHost ? ' ★' : ''}</div>
    </div>
  `).join('');
}

document.getElementById('copyInviteBtn').onclick = async () => {
  const link = `${location.origin}${location.pathname}?room=${encodeURIComponent(app.roomCode)}`;
  try { await navigator.clipboard.writeText(link); } catch { /* ignore */ }
  document.getElementById('copyInviteBtn').textContent = 'Copied!';
  setTimeout(() => { document.getElementById('copyInviteBtn').textContent = T('btnCopy'); }, 1500);
};

document.getElementById('leaveLobbyBtn').onclick = () => leaveCurrentRoom();

document.querySelectorAll('#terrainChips .chip').forEach((c) => {
  c.onclick = () => {
    if (!app.isHost) return;
    document.querySelectorAll('#terrainChips .chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on');
    app.terrain = c.dataset.terrain;
    broadcastEvent({ type: 'lobby_settings', id: app.user.id, terrain: app.terrain, durationMins: app.durationMins, maxCap: app.maxCap });
  };
});

document.querySelectorAll('#durChips .chip').forEach((c) => {
  c.onclick = () => {
    if (!app.isHost) return;
    document.querySelectorAll('#durChips .chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on');
    app.durationMins = Number(c.dataset.m);
    broadcastEvent({ type: 'lobby_settings', id: app.user.id, terrain: app.terrain, durationMins: app.durationMins, maxCap: app.maxCap });
  };
});

document.querySelectorAll('#capChips .chip').forEach((c) => {
  c.onclick = () => {
    if (!app.isHost) return;
    document.querySelectorAll('#capChips .chip').forEach((x) => x.classList.remove('on'));
    c.classList.add('on');
    app.maxCap = Number(c.dataset.cap);
    broadcastEvent({ type: 'lobby_settings', id: app.user.id, terrain: app.terrain, durationMins: app.durationMins, maxCap: app.maxCap });
  };
});

// STRICT HOST START -> 30-SECOND SYNCHRONIZED COUNTDOWN FOR EVERYONE
document.getElementById('startMatchBtn').onclick = () => {
  if (!app.isHost) return;
  const errEl = document.getElementById('lobbyError');
  if (app.roster.length < 2) {
    errEl.textContent = 'Minimum 2 players required in lobby to start.';
    return;
  }
  errEl.textContent = '';

  const startWithCenter = (centerCoords) => {
    app.center = centerCoords;
    const assigned = assignMatchRoles(app.roster);
    const matchId = `${app.roomCode}-${Date.now()}`;
    const vaults = [
      { id: 'A', pos: offsetLatLng(app.center, -95, 55) },
      { id: 'B', pos: offsetLatLng(app.center, 95, -55) }
    ];
    const coins = [
      { id: 1, pos: offsetLatLng(app.center, 45, 65) },
      { id: 2, pos: offsetLatLng(app.center, -58, -55) }
    ];
    const players = assigned.map((p, idx) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      pos: offsetLatLng(app.center, (idx % 2 === 0 ? 6 : -6), idx * 4),
      pocket: 0,
      vaulted: 0,
      lightOn: true
    }));

    const payload = {
      type: 'countdown_start',
      id: app.user.id,
      matchId,
      prepLeft: 30,
      center: app.center,
      terrain: app.terrain,
      durationMins: app.durationMins,
      vaults,
      coins,
      players
    };
    beginSynchronizedCountdown(payload);
    broadcastEvent(payload);
  };

  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => startWithCenter([pos.coords.latitude, pos.coords.longitude]),
      () => startWithCenter(app.center),
      { enableHighAccuracy: true, timeout: 3500 }
    );
  } else {
    startWithCenter(app.center);
  }
};

function beginSynchronizedCountdown(payload) {
  if (app.matchId === payload.matchId) return; // Idempotent guard
  app.matchId = payload.matchId;
  app.center = payload.center;
  app.terrain = payload.terrain;
  app.durationMins = payload.durationMins;
  app.vaults = payload.vaults;
  app.coins = payload.coins;
  app.players = payload.players;
  app.totalSec = app.durationMins * 60;
  app.secLeft = app.totalSec;
  app.nextCoinSec = CFG.COIN_INTERVAL_SEC || 120;
  app.prepLeft = payload.prepLeft ?? 30;
  app.lightOn = true;
  app.tamperFlag = false;
  app.gate = null;
  app.owPing = null;

  showScreen('gameScreen');
  requestWakeLock();
  initMap();

  const me = app.players.find((p) => p.id === app.user.id);
  const pill = document.getElementById('prepRolePill');
  pill.textContent = me?.role === 'shade' ? T('shade') : T('runner');
  pill.className = 'role-reveal-pill' + (me?.role === 'shade' ? ' shade' : '');
  document.getElementById('prepRoleSub').textContent = me?.role === 'shade'
    ? 'Wait 30s, then hunt Runners carrying Pocket Coins!'
    : 'Runners scatter now! Collect 3 Coins & deposit in Vaults!';

  const hudAv = document.getElementById('hudAvatar');
  hudAv.innerHTML = app.user.avatar
    ? `<img src="${app.user.avatar}" alt="Me" />`
    : (app.user.name || 'A')[0].toUpperCase();

  document.getElementById('countdownModal').classList.add('show');
  document.getElementById('prepTimerNum').textContent = String(app.prepLeft);
  vibrate([100, 50, 100]);

  if (app.prepHandle) clearInterval(app.prepHandle);
  app.prepHandle = setInterval(() => {
    app.prepLeft--;
    document.getElementById('prepTimerNum').textContent = String(Math.max(0, app.prepLeft));

    // Host rebroadcasts countdown_start every 3s so late/packet-dropped phones catch up!
    if (app.isHost && app.prepLeft > 0 && app.prepLeft % 3 === 0) {
      broadcastEvent({
        type: 'countdown_start',
        id: app.user.id,
        matchId: app.matchId,
        prepLeft: app.prepLeft,
        center: app.center,
        terrain: app.terrain,
        durationMins: app.durationMins,
        vaults: app.vaults,
        coins: app.coins,
        players: app.players
      });
    }

    if (app.prepLeft <= 0) {
      clearInterval(app.prepHandle);
      app.prepHandle = null;
      document.getElementById('countdownModal').classList.remove('show');
      vibrate([120, 40, 120]);
      startActiveGameplay();
    }
  }, 1000);
}

function initMap() {
  if (!app.map) {
    app.map = new maplibregl.Map({
      container: 'map',
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [app.center[1], app.center[0]],
      zoom: 17.5,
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

    app.map.on('style.load', () => setupVectorLayers());

    // Pause GPS auto-follow if user drags manually
    app.map.on('dragstart', () => {
      app.followGps = false;
      document.getElementById('followGpsBtn').classList.remove('on');
    });

    app.map.on('click', (e) => {
      const me = app.players.find((p) => p.id === app.user.id);
      if (me && me.role === 'overwatch') {
        app.owPing = { pos: [e.lngLat.lat, e.lngLat.lng], ttl: 10 };
        broadcastEvent({ type: 'ow_ping', id: app.user.id, pos: app.owPing.pos });
        setToast('Overwatch beacon dropped!');
        drawMapEntities();
      }
    });
  } else {
    app.map.jumpTo({ center: [app.center[1], app.center[0]], zoom: 17.5, pitch: app.is3D ? 54 : 0 });
    setupVectorLayers();
  }
}

function setupVectorLayers() {
  if (!app.map || !app.map.isStyleLoaded()) return;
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

function startActiveGameplay() {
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
      const next = [pos.coords.latitude, pos.coords.longitude];
      const now = Date.now();
      const moved = app.lastGps ? haversineM(app.lastGps.pos, next) : 99;
      if (moved >= 2 || now - app.lastBroadcastAt >= 1500) {
        onMyGpsUpdate(next);
      }
    },
    () => setToast('GPS signal weak — step into open sky.'),
    { enableHighAccuracy: true, maximumAge: 1000 }
  );
}

function onMyGpsUpdate(newPos) {
  const me = app.players.find((p) => p.id === app.user.id);
  if (!me || me.role === 'overwatch' || me.role === 'captured') return;

  const now = Date.now();
  if (app.lastGps && isSpeedTamper(app.lastGps.pos, app.lastGps.ts, newPos, now, 14)) {
    app.tamperFlag = true;
    vibrate([120, 60, 120]);
    setToast('Speed limit exceeded — actions temporarily locked.');
  } else {
    app.tamperFlag = false;
  }
  app.lastGps = { pos: newPos, ts: now };
  me.pos = newPos;

  if (app.followGps && app.map) {
    app.map.easeTo({ center: [newPos[1], newPos[0]], duration: 500 });
  }

  const limit = app.terrain === 'ground' ? 220 : 280;
  const out = haversineM(app.center, newPos) > limit;
  document.getElementById('mistBorder').classList.toggle('warn', out);
  if (out) vibrate([160, 80, 160]);

  // Coin Pickup (Strict GPS proximity)
  if (me.role !== 'shade' && !app.tamperFlag) {
    const cIdx = app.coins.findIndex((c) => haversineM(me.pos, c.pos) <= (CFG.PICKUP_RADIUS_M || 14));
    if (cIdx !== -1) {
      const taken = app.coins.splice(cIdx, 1)[0];
      me.pocket++;
      vibrate([60, 40, 60]);
      setToast(`Grabbed Coin! Pocket = ${me.pocket} — Deposit at Vault A or B!`);
      broadcastEvent({ type: 'coin_taken', id: app.user.id, coinId: taken.id });
    }
  }

  // Exit Gate Check
  if (app.gate && (me.role === 'vanguard' || (app.gate.lastHope && me.role === 'runner'))) {
    if (haversineM(me.pos, app.gate.pos) <= 22) {
      triggerFinish('ESCAPED');
      return;
    }
  }

  if (now - app.lastBroadcastAt >= 1200) {
    app.lastBroadcastAt = now;
    broadcastEvent({ type: 'pos', id: app.user.id, pos: me.pos, pocket: me.pocket, lightOn: me.lightOn, role: me.role });
  }
  drawMapEntities();
  renderHud();
}

function broadcastEvent(payload) {
  if (app.channel) {
    app.channel.send({ type: 'broadcast', event: 'game_event', payload });
  }
}

function handleRemoteEvent(payload) {
  if (!payload || payload.id === app.user?.id) return;

  if (payload.type === 'lobby_settings') {
    app.terrain = payload.terrain;
    app.durationMins = payload.durationMins;
    app.maxCap = payload.maxCap;
    document.querySelectorAll('#terrainChips .chip').forEach((c) => c.classList.toggle('on', c.dataset.terrain === app.terrain));
    document.querySelectorAll('#durChips .chip').forEach((c) => c.classList.toggle('on', Number(c.dataset.m) === app.durationMins));
    document.querySelectorAll('#capChips .chip').forEach((c) => c.classList.toggle('on', Number(c.dataset.cap) === app.maxCap));
  } else if (payload.type === 'countdown_start') {
    beginSynchronizedCountdown(payload);
  } else if (payload.type === 'state_sync' && !app.isHost) {
    app.secLeft = payload.secLeft;
    app.nextCoinSec = payload.nextCoinSec;
    app.coins = payload.coins;
    app.gate = payload.gate;
    for (const remoteP of payload.players) {
      const localP = app.players.find((x) => x.id === remoteP.id);
      if (localP && localP.id !== app.user.id) {
        Object.assign(localP, { role: remoteP.role, pocket: remoteP.pocket, vaulted: remoteP.vaulted, lightOn: remoteP.lightOn });
      }
    }
    drawMapEntities();
    renderHud();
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
    if (!app.coins.some((c) => c.id === payload.coin.id)) {
      app.coins.push(payload.coin);
      vibrate(40);
      setToast('2-MIN COIN DROPPED! Grab it before rivals!');
      drawMapEntities();
    }
  } else if (payload.type === 'steal') {
    if (payload.victimId === app.user.id) {
      const me = app.players.find((p) => p.id === app.user.id);
      if (me && me.pocket > 0) me.pocket--;
      vibrate([120, 50, 120]);
      setToast('A RIVAL STOLE YOUR COIN!');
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
  } else if (payload.type === 'player_left') {
    app.players = app.players.filter((p) => p.id !== payload.id);
    setToast(`${payload.name || 'A player'} left the match.`);
    drawMapEntities();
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
  if (app.sonarCd > 0) app.sonarCd--;

  // Host is the single clock, Coin-drop, Gate-open, & Sync authority
  if (app.isHost) {
    app.nextCoinSec--;
    if (app.nextCoinSec <= 0) {
      app.nextCoinSec = CFG.COIN_INTERVAL_SEC || 120;
      const coin = { id: Date.now(), pos: offsetLatLng(app.center, (Math.random() - 0.5) * 210, (Math.random() - 0.5) * 210) };
      app.coins.push(coin);
      broadcastEvent({ type: 'coin_spawn', id: app.user.id, coin });
      vibrate(40);
      setToast('2-MIN COIN DROPPED!');
    }

    // Open Vanguard Gate every 6 minutes, OR Last-Hope Gate inside Final 20%
    const isFinal20 = app.secLeft <= app.totalSec * (CFG.FINAL_HOPE_PCT || 0.2);
    if (!app.gate && app.secLeft > 0) {
      if (isFinal20 && app.secLeft % 180 === 0) {
        app.gate = { pos: offsetLatLng(app.center, (Math.random() - 0.5) * 180, (Math.random() - 0.5) * 180), ttl: 30, lastHope: true };
        broadcastEvent({ type: 'gate_open', id: app.user.id, gate: app.gate });
      } else if (!isFinal20 && app.secLeft < app.totalSec && app.secLeft % 360 === 0) {
        app.gate = { pos: offsetLatLng(app.center, (Math.random() - 0.5) * 180, (Math.random() - 0.5) * 180), ttl: 30, lastHope: false };
        broadcastEvent({ type: 'gate_open', id: app.user.id, gate: app.gate });
      }
    }

    if (app.secLeft % 3 === 0) {
      broadcastEvent({
        type: 'state_sync',
        id: app.user.id,
        secLeft: app.secLeft,
        nextCoinSec: app.nextCoinSec,
        coins: app.coins,
        gate: app.gate,
        players: app.players
      });
    }
  } else {
    app.nextCoinSec = Math.max(0, app.nextCoinSec - 1);
  }

  if (app.gate) {
    app.gate.ttl--;
    if (app.gate.ttl <= 0) { app.gate = null; setToast('30s Exit Gate closed!'); }
  }
  if (app.owPing) {
    app.owPing.ttl--;
    if (app.owPing.ttl <= 0) app.owPing = null;
  }

  // Heartbeat haptics near Shade
  const me = app.players.find((p) => p.id === app.user.id);
  if (me && me.role !== 'shade' && me.role !== 'overwatch' && me.role !== 'captured') {
    const shade = app.players.find((p) => p.role === 'shade');
    if (shade) {
      const sd = haversineM(me.pos, shade.pos);
      if (sd < 15) vibrate([65, 55, 65]);
      else if (sd < 28 && app.secLeft % 2 === 0) vibrate(45);
    }
  }

  if (app.secLeft <= 0 && me && me.role !== 'escaped' && me.role !== 'captured') {
    triggerFinish(me.role === 'shade' ? 'ESCAPED' : 'TIME EXPIRED');
    return;
  }

  drawMapEntities();
  renderHud();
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
  let target = null, label = 'Scanning', best = Infinity;
  if (app.gate && (me.role === 'vanguard' || app.gate.lastHope)) {
    const d = haversineM(me.pos, app.gate.pos);
    return { pos: app.gate.pos, dist: d, arrow: compassDirection(bearingDeg(me.pos, app.gate.pos)), label: 'Exit Gate' };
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
  return target ? { pos: target, dist: best, arrow: compassDirection(bearingDeg(me.pos, target)), label } : null;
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
    const label = isOw ? p.name : 'Agent';
    addDomMarker(p.pos, playerMarkerHtml(visRole, isMe, p.pocket, label));
  });
}

function renderHud() {
  const me = app.players.find((p) => p.id === app.user?.id);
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
  document.getElementById('nearestDist').innerHTML = nearest ? `${nearest.arrow} ${Math.round(nearest.dist)} <small>m</small>` : `-- <small>m</small>`;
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
    document.getElementById('owA').onclick = () => { broadcastEvent({ type: 'ow_msg', id: app.user.id, msg: '⚠️ Shade nearby!' }); setToast('Sent warning to Runners!'); };
    document.getElementById('owB').onclick = () => { broadcastEvent({ type: 'ow_msg', id: app.user.id, msg: '🪙 Coin spotted ahead!' }); setToast('Sent Coin alert to Runners!'); };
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
        const dropped = { id: Date.now() + i, pos: offsetLatLng(nearOther.pos, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14) };
        app.coins.push(dropped);
        broadcastEvent({ type: 'coin_spawn', id: app.user.id, coin: dropped });
      }
      nearOther.pocket = 0;
      nearOther.role = 'captured';
      broadcastEvent({ type: 'capture', id: app.user.id, victimId: nearOther.id });
      vibrate([80, 40, 80]);
      setToast(`Captured ${nearOther.name}!`);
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
        <span class="lbl">${app.lightOn ? T('lightOn') : T('hideMode')}</span>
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
    avatarDataUrl: app.user.avatar,
    role: (me?.role || 'runner').toUpperCase(),
    outcome,
    vaulted: me?.vaulted || 0,
    roomCode: app.roomCode,
    shadeName: shade?.name || 'Hidden'
  });

  if (app.supabase && app.user?.id) {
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

function leaveCurrentRoom() {
  if (app.tickHandle) { clearInterval(app.tickHandle); app.tickHandle = null; }
  if (app.prepHandle) { clearInterval(app.prepHandle); app.prepHandle = null; }
  if (app.watchId && navigator.geolocation) { navigator.geolocation.clearWatch(app.watchId); app.watchId = null; }
  releaseWakeLock();

  if (app.channel) {
    broadcastEvent({ type: 'player_left', id: app.user?.id, name: app.user?.name });
    app.supabase?.removeChannel(app.channel);
    app.channel = null;
  }

  document.getElementById('countdownModal').classList.remove('show');
  document.getElementById('leaveModal').classList.remove('show');
  document.getElementById('certModal').classList.remove('show');
  app.matchId = '';
  showScreen('choiceScreen');
}

// Navigation, Follow GPS, 3D & Leave Controls
document.getElementById('followGpsBtn').onclick = () => {
  app.followGps = true;
  document.getElementById('followGpsBtn').classList.add('on');
  const me = app.players.find((p) => p.id === app.user?.id);
  if (app.map && me) app.map.easeTo({ center: [me.pos[1], me.pos[0]], duration: 400 });
};

document.getElementById('toggle3dBtn').onclick = () => {
  app.is3D = !app.is3D;
  document.getElementById('toggle3dBtn').classList.toggle('on', app.is3D);
  if (app.map) app.map.easeTo({ pitch: app.is3D ? 54 : 0, bearing: app.is3D ? -15 : 0, duration: 450 });
};

document.getElementById('leaveGameBtn').onclick = () => document.getElementById('leaveModal').classList.add('show');
document.getElementById('cancelLeaveBtn').onclick = () => document.getElementById('leaveModal').classList.remove('show');
document.getElementById('confirmLeaveBtn').onclick = () => leaveCurrentRoom();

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

document.getElementById('backLobbyBtn').onclick = () => leaveCurrentRoom();

document.querySelectorAll('.lang-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll(`.lang-btn[data-lang="${btn.dataset.lang}"]`).forEach((b) => b.classList.add('active'));
    app.lang = btn.dataset.lang;
    applyTranslations();
  };
});

initBackend().then(applyTranslations);
