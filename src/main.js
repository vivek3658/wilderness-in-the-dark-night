// Main Application Orchestrator: Screen Flows, Lobby Setup, Chat, QR, GPS & Live Gameplay

import { APP_CONFIG } from './config.js';
import { store, resetMatchRuntime } from './state/store.js';
import { I18N } from './i18n/translations.js';
import {
  haversineM,
  offsetLatLng,
  bearingDeg,
  compassDirection
} from './utils/geo.js';
import {
  normalizeRoomCode,
  generateRoomCode,
  sanitizeSettings,
  assignMatchRoles,
  findNearestCaptureTarget,
  findNearestStealTarget,
  applyCaptureEvent,
  applyStealEvent,
  applyDepositEvent
} from './utils/game-rules.js';
import { GpsPrecisionFilter, formatAccuracyBadge } from './services/gps.js';
import { sfx } from './services/audio.js';
import {
  initBackendClient,
  authenticatePlayer,
  saveMatchResult,
  connectRoomRealtime,
  disconnectRoomRealtime,
  broadcastGameEvent
} from './services/supabase.js';
import { TacticalMap25D } from './components/map25d.js';
import { vibrate, showInteractivePopup } from './components/notifications.js';
import { appendChatMessage, renderChatFeed, bindChatControls } from './components/chatWidget.js';
import {
  buildInviteUrl,
  copyTextSafely,
  openInviteModal,
  triggerNativeShare,
  startQrScanner,
  stopQrScanner
} from './components/qrModal.js';
import { renderCertificateCanvas } from './components/certificate.js';

const PROFILE_CACHE_KEY = 'wilderness_prod_user_v2';
const gpsFilter = new GpsPrecisionFilter();
const mapEngine = new TacticalMap25D('map');

const T = (k) => (I18N[store.lang]?.[k] || I18N.en[k] || k);

document.title = APP_CONFIG.GAME_NAME;
document.getElementById('brandHeader').textContent = APP_CONFIG.GAME_NAME;

// PWA Registration
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  store.deferredInstallPrompt = e;
  document.getElementById('installBtn').classList.add('show');
});

document.getElementById('installBtn').onclick = async () => {
  if (!store.deferredInstallPrompt) return;
  store.deferredInstallPrompt.prompt();
  await store.deferredInstallPrompt.userChoice;
  store.deferredInstallPrompt = null;
  document.getElementById('installBtn').classList.remove('show');
};

function showScreen(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

function setToast(msg) {
  document.getElementById('toastText').textContent = msg;
}

function applyTranslations() {
  document.querySelectorAll('[data-t]').forEach((el) => {
    el.textContent = T(el.dataset.t);
  });
  renderHud();
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !store.wakeLock) {
      store.wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch { /* ignore */ }
}

function releaseWakeLock() {
  if (store.wakeLock) {
    store.wakeLock.release().catch(() => {});
    store.wakeLock = null;
  }
}

// ============================================================================
// 1. AUTHENTICATION & PROFILE SESSION
// ============================================================================

function loadSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || 'null');
    if (saved?.id && saved?.email) {
      store.user = saved;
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
  store.user = user;
  try { localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(user)); } catch { /* ignore */ }
}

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

document.getElementById('loginBtn').onclick = async () => {
  const name = document.getElementById('authName').value.trim();
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPass').value;
  const status = document.getElementById('authStatus');

  if (!name || name.length < 2) { status.textContent = 'Enter your name (min 2 chars).'; return; }
  if (!email || !email.includes('@')) { status.textContent = 'Enter a valid email address.'; return; }
  if (!password || password.length < 4) { status.textContent = 'Password must be at least 4 characters.'; return; }

  status.textContent = 'Entering the night...';
  try {
    const avatarToSave = pendingAvatarData || store.user?.avatar || '';
    const user = await authenticatePlayer({ name, email, password, avatar: avatarToSave });
    status.textContent = '';
    saveSession(user);
    sfx.click();
    enterChoiceScreen();
  } catch (err) {
    status.textContent = err?.message || 'Sign-in failed.';
  }
};

function enterChoiceScreen() {
  document.getElementById('choiceUserTag').textContent = store.user.name.toUpperCase();
  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) {
    const code = normalizeRoomCode(urlRoom);
    if (code.length >= 4) {
      store.isHost = false;
      joinLobbyRoom(code);
      return;
    }
  }
  showScreen('choiceScreen');
}

document.getElementById('signOutBtn').onclick = () => {
  localStorage.removeItem(PROFILE_CACHE_KEY);
  store.user = null;
  pendingAvatarData = '';
  showScreen('authScreen');
};

// ============================================================================
// 2. PRE-LOBBY SETTINGS SETUP -> CREATE LOBBY / JOIN LOBBY FLOW
// ============================================================================

function bindSetupChipGroup(containerId, attr, onSelect) {
  document.querySelectorAll(`#${containerId} .chip`).forEach((chip) => {
    chip.onclick = () => {
      sfx.click();
      document.querySelectorAll(`#${containerId} .chip`).forEach((x) => x.classList.remove('on'));
      chip.classList.add('on');
      onSelect(chip.dataset[attr]);
    };
  });
}

bindSetupChipGroup('setupTerrainChips', 'terrain', (v) => { store.settings.terrain = v; });
bindSetupChipGroup('setupRadiusChips', 'r', (v) => { store.settings.arenaRadiusM = Number(v); });
bindSetupChipGroup('setupDurChips', 'm', (v) => { store.settings.durationMins = Number(v); });
bindSetupChipGroup('setupCapChips', 'cap', (v) => { store.settings.maxCap = Number(v); });
bindSetupChipGroup('setupKillChips', 'kill', (v) => { store.settings.captureRule = v; });
bindSetupChipGroup('setupGpsChips', 'gps', (v) => { store.settings.gpsMode = v; });
bindSetupChipGroup('setupSkipChips', 'skip', (v) => { store.settings.allowSkipTimer = v === '1'; });

document.getElementById('goCreateBtn').onclick = () => {
  sfx.click();
  showScreen('setupLobbyScreen');
};

document.getElementById('setupBackBtn').onclick = () => showScreen('choiceScreen');

document.getElementById('confirmCreateLobbyBtn').onclick = () => {
  store.settings.matchName = document.getElementById('setupMatchName').value.trim() || 'Midnight Heist';
  store.settings = sanitizeSettings(store.settings);
  store.isHost = true;
  const code = generateRoomCode();
  sfx.vault();
  joinLobbyRoom(code);
  showInteractivePopup({
    title: 'Lobby Created!',
    message: `Share code ${code} or scan QR to invite friends`,
    icon: '🏴',
    variant: 'volt'
  });
};

document.getElementById('goJoinBtn').onclick = () => {
  sfx.click();
  document.getElementById('joinStatus').textContent = '';
  document.getElementById('joinCodeInput').value = '';
  showScreen('joinScreen');
};

document.getElementById('joinBackBtn').onclick = () => showScreen('choiceScreen');

document.getElementById('joinConfirmBtn').onclick = () => {
  const code = normalizeRoomCode(document.getElementById('joinCodeInput').value);
  if (!code || code.length < 4) {
    document.getElementById('joinStatus').textContent = 'Enter a valid Invite Code or Link (e.g. NIGHT-404).';
    return;
  }
  store.isHost = false;
  sfx.click();
  joinLobbyRoom(code);
};

// QR Scanner
document.getElementById('openQrScanBtn').onclick = () => {
  startQrScanner((roomCode) => {
    store.isHost = false;
    joinLobbyRoom(roomCode);
  });
};
document.getElementById('closeQrScanBtn').onclick = stopQrScanner;
document.getElementById('cancelQrScanBtn').onclick = stopQrScanner;

// ============================================================================
// 3. ACTIVE LOBBY, GPS PRE-CHECK, CALIBRATION & SQUAD CHAT
// ============================================================================

function buildPresencePayload() {
  return {
    id: store.user.id,
    name: store.user.name,
    avatar: store.user.avatar || '',
    isHost: store.isHost,
    accuracy: Math.round(store.myGps.accuracy || 999),
    rawPos: store.myGps.rawPos,
    pos: store.myGps.pos,
    calibrated: store.myGps.calibrated
  };
}

function renderLobbySettingsSummary() {
  const s = store.settings;
  document.getElementById('lobbyMatchTitlePill').textContent = s.matchName.toUpperCase();
  document.getElementById('rosterCap').textContent = String(s.maxCap);
  document.getElementById('lobbySettingsSummary').innerHTML = `
    <span class="summary-pill">Terrain: <strong>${s.terrain === 'chali' ? 'Street/Chali' : 'Open Ground'}</strong></span>
    <span class="summary-pill">Radius: <strong>${s.arenaRadiusM}m</strong></span>
    <span class="summary-pill">Time: <strong>${s.durationMins}m</strong></span>
    <span class="summary-pill">Rule: <strong>${s.captureRule === 'convert' ? 'Convert' : 'Eliminate'}</strong></span>
    <span class="summary-pill">GPS: <strong>${s.gpsMode === 'tolerant' ? 'Mixed Device' : 'Strict GPS'}</strong></span>
    <span class="summary-pill">Skip Timer: <strong>${s.allowSkipTimer ? 'Yes' : 'No'}</strong></span>
  `;
}

function renderRoster() {
  document.getElementById('rosterCount').textContent = String(store.roster.length);
  document.getElementById('rosterGrid').innerHTML = store.roster.map((p) => {
    const acc = formatAccuracyBadge(p.accuracy, p.calibrated);
    const avHtml = p.avatar
      ? `<img src="${p.avatar}" alt="${p.name}" />`
      : `<div class="roster-fallback">${(p.name || 'P')[0].toUpperCase()}</div>`;
    return `
      <div class="roster-card">
        ${avHtml}
        <div class="roster-info">
          <div class="roster-name">${p.name}${p.isHost ? ' ★' : ''}</div>
          <div class="roster-gps">${acc.text}</div>
        </div>
      </div>`;
  }).join('');

  updateLobbyGpsBanner();
}

function updateLobbyGpsBanner() {
  const banner = document.getElementById('lobbyGpsBanner');
  const txt = document.getElementById('lobbyGpsText');
  const snapBtn = document.getElementById('calibrateHostBtn');
  if (!banner || !txt) return;

  const acc = store.myGps.accuracy;
  const hostEntry = store.roster.find((p) => p.isHost && p.id !== store.user?.id);

  if (store.myGps.calibrated) {
    banner.className = 'gps-banner ok';
    txt.textContent = 'Location calibrated near Host arena (±2m offset).';
    snapBtn.style.display = 'none';
  } else if (acc <= 25) {
    banner.className = 'gps-banner ok';
    txt.textContent = `High-precision GPS locked (±${Math.round(acc)}m).`;
    snapBtn.style.display = 'none';
  } else if (acc < 900) {
    banner.className = 'gps-banner';
    txt.textContent = `Coarse Wi-Fi/Laptop GPS (±${Math.round(acc)}m). Move outdoors or Snap to Host.`;
    snapBtn.style.display = (!store.isHost && hostEntry?.pos) ? 'inline-block' : 'none';
  } else {
    banner.className = 'gps-banner';
    txt.textContent = 'Acquiring GPS lock... Allow location permission for exact play.';
    snapBtn.style.display = 'none';
  }
}

function startLobbyGpsPrecheck() {
  if (store.lobbyWatchId && navigator.geolocation) {
    navigator.geolocation.clearWatch(store.lobbyWatchId);
    store.lobbyWatchId = null;
  }
  if (!navigator.geolocation) return;

  store.lobbyWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      const fix = gpsFilter.ingest({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        heading: pos.coords.heading,
        speed: pos.coords.speed
      });
      if (!fix.accepted) return;
      store.myGps.pos = fix.pos;
      store.myGps.rawPos = fix.rawPos;
      store.myGps.accuracy = fix.accuracy;
      store.myGps.isCoarse = fix.isCoarse;
      store.myGps.calibrated = fix.calibrated;
      if (store.isHost && fix.accuracy <= 60) {
        store.center = fix.pos;
      }
      store.channel?.updatePresence(buildPresencePayload());
      updateLobbyGpsBanner();
    },
    () => {
      updateLobbyGpsBanner();
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
  );
}

document.getElementById('calibrateHostBtn').onclick = () => {
  const hostEntry = store.roster.find((p) => p.isHost && p.pos);
  if (!hostEntry || !store.myGps.rawPos) {
    showInteractivePopup({ title: 'Calibration Waiting', message: 'Host GPS not locked yet.', icon: '📡', variant: 'info' });
    return;
  }
  // Place calibrated position 4m beside host so nearby laptop & phone align accurately
  const target = offsetLatLng(hostEntry.pos, 3, 2);
  gpsFilter.setCalibrationOffset(target, store.myGps.rawPos);
  store.myGps.pos = target;
  store.myGps.calibrated = true;
  store.myGps.isCoarse = false;
  store.channel?.updatePresence(buildPresencePayload());
  updateLobbyGpsBanner();
  renderRoster();
  showInteractivePopup({ title: 'Calibrated to Host!', message: 'Your coarse laptop location is now synced to the arena.', icon: '🎯', variant: 'volt', sound: 'coin' });
};

function joinLobbyRoom(code) {
  store.roomCode = code;
  store.lobbyChat = [];
  document.getElementById('lobbyCodeDisplay').textContent = code;
  document.getElementById('lobbyRoleBadge').textContent = store.isHost ? 'HOST' : 'PLAYER';
  document.getElementById('lobbyError').textContent = '';
  document.getElementById('startMatchBtn').style.display = store.isHost ? 'flex' : 'none';
  document.getElementById('waitingHostBox').style.display = store.isHost ? 'none' : 'block';

  renderLobbySettingsSummary();
  renderChatFeed(document.getElementById('lobbyChatFeed'), store.lobbyChat, store.user.id);
  showScreen('lobbyScreen');
  startLobbyGpsPrecheck();

  let prevRosterIds = new Set();

  connectRoomRealtime(code, store.user, buildPresencePayload(), {
    onPresenceSync(raw) {
      const mapById = new Map();
      for (const p of raw) {
        if (p?.id) {
          mapById.set(p.id, {
            id: p.id,
            name: p.name,
            avatar: p.avatar || '',
            isHost: Boolean(p.isHost),
            accuracy: p.accuracy ?? 999,
            pos: p.pos || null,
            calibrated: Boolean(p.calibrated)
          });
        }
      }
      store.roster = Array.from(mapById.values()).sort((a, b) => a.id.localeCompare(b.id));
      renderRoster();

      // Notify on new player join & push current host settings + chat
      const nextIds = new Set(store.roster.map((p) => p.id));
      for (const p of store.roster) {
        if (!prevRosterIds.has(p.id) && p.id !== store.user.id && prevRosterIds.size > 0) {
          showInteractivePopup({ title: `${p.name} joined!`, message: `${store.roster.length} players in lobby`, icon: '👋', variant: 'info', sound: 'chat' });
          if (store.isHost) {
            broadcastGameEvent({
              type: 'lobby_sync',
              id: store.user.id,
              settings: store.settings,
              chat: store.lobbyChat.slice(-20)
            });
          }
        }
      }
      prevRosterIds = nextIds;

      if (!store.isHost && prevRosterIds.size > 1) {
        broadcastGameEvent({ type: 'lobby_sync_req', id: store.user.id });
      }
    },
    onEvent: handleRemoteEvent
  });

  if (store.isHost) {
    setTimeout(() => {
      broadcastGameEvent({
        type: 'lobby_sync',
        id: store.user.id,
        settings: store.settings,
        chat: store.lobbyChat.slice(-20)
      });
    }, 350);
  }
}

// Invite Share / Copy / QR Modal bindings
document.getElementById('shareInviteBtn').onclick = () => {
  sfx.click();
  openInviteModal(store.roomCode, store.settings.matchName);
};

document.getElementById('copyInviteBtn').onclick = async () => {
  const link = buildInviteUrl(store.roomCode);
  await copyTextSafely(link);
  const btn = document.getElementById('copyInviteBtn');
  btn.textContent = 'Copied!';
  sfx.click();
  setTimeout(() => { btn.textContent = T('btnCopy'); }, 1400);
};

document.getElementById('closeInviteModalBtn').onclick = () => {
  document.getElementById('inviteModal').classList.remove('show');
};
document.getElementById('modalCopyLinkBtn').onclick = async () => {
  await copyTextSafely(buildInviteUrl(store.roomCode));
  showInteractivePopup({ title: 'Invite Link Copied!', message: 'Paste it anywhere to invite friends.', icon: '🔗', variant: 'volt', sound: 'click' });
};
document.getElementById('modalNativeShareBtn').onclick = () => {
  triggerNativeShare(store.roomCode, store.settings.matchName);
};

document.getElementById('leaveLobbyBtn').onclick = () => leaveCurrentRoom();

// Bind Lobby Chat & In-Game Chat
bindChatControls({
  feedEl: document.getElementById('lobbyChatFeed'),
  inputEl: document.getElementById('lobbyChatInput'),
  sendBtn: document.getElementById('lobbyChatSendBtn'),
  quickChipsSelector: '.lobby-q',
  getList: () => store.lobbyChat,
  onSend(text) {
    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderId: store.user.id,
      senderName: store.user.name,
      text,
      ts: Date.now()
    };
    appendChatMessage(store.lobbyChat, msg);
    broadcastGameEvent({ type: 'lobby_chat', id: store.user.id, msg });
  }
});

bindChatControls({
  feedEl: document.getElementById('gameChatFeed'),
  inputEl: document.getElementById('gameChatInput'),
  sendBtn: document.getElementById('gameChatSendBtn'),
  quickChipsSelector: '.game-q',
  getList: () => store.gameChat,
  onSend(text) {
    const me = store.players.find((p) => p.id === store.user.id);
    const msg = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderId: store.user.id,
      senderName: store.user.name,
      role: me?.role || 'runner',
      text,
      ts: Date.now()
    };
    appendChatMessage(store.gameChat, msg);
    broadcastGameEvent({ type: 'game_chat', id: store.user.id, msg });
  }
});

document.getElementById('toggleGameChatBtn').onclick = () => {
  store.chatOpen = !store.chatOpen;
  document.getElementById('gameChatDrawer').classList.toggle('show', store.chatOpen);
  if (store.chatOpen) {
    store.unreadGameChat = 0;
    updateChatBadge();
    renderChatFeed(document.getElementById('gameChatFeed'), store.gameChat, store.user.id);
  }
};
document.getElementById('closeGameChatBtn').onclick = () => {
  store.chatOpen = false;
  document.getElementById('gameChatDrawer').classList.remove('show');
};

function updateChatBadge() {
  const badge = document.getElementById('chatUnreadBadge');
  badge.textContent = String(store.unreadGameChat);
  badge.classList.toggle('show', store.unreadGameChat > 0);
}

// ============================================================================
// 4. MATCH START -> 30s PREP COUNTDOWN -> SKIP TIMER -> LIVE GAMEPLAY
// ============================================================================

document.getElementById('startMatchBtn').onclick = () => {
  if (!store.isHost) return;
  const errEl = document.getElementById('lobbyError');
  if (store.roster.length < 2) {
    errEl.textContent = 'Minimum 2 players required in lobby to start.';
    return;
  }
  errEl.textContent = '';

  const launchMatch = (centerCoords) => {
    store.center = centerCoords;
    const assigned = assignMatchRoles(store.roster);
    const matchId = `${store.roomCode}-${Date.now()}`;
    const r = store.settings.arenaRadiusM || 220;
    const vaultSpread = Math.round(r * 0.45);
    const coinSpread = Math.round(r * 0.3);

    const vaults = [
      { id: 'A', pos: offsetLatLng(store.center, -vaultSpread, Math.round(vaultSpread * 0.55)) },
      { id: 'B', pos: offsetLatLng(store.center, vaultSpread, -Math.round(vaultSpread * 0.55)) }
    ];
    const coins = [
      { id: 1, pos: offsetLatLng(store.center, coinSpread, coinSpread) },
      { id: 2, pos: offsetLatLng(store.center, -coinSpread, -coinSpread) }
    ];

    const rosterMap = new Map(store.roster.map((p) => [p.id, p]));
    const players = assigned.map((p, idx) => {
      const rp = rosterMap.get(p.id);
      const startPos = (rp?.pos && haversineM(store.center, rp.pos) <= r + 40)
        ? rp.pos
        : offsetLatLng(store.center, (idx % 2 === 0 ? 5 : -5), idx * 3);
      return {
        id: p.id,
        name: p.name,
        role: p.role,
        pos: startPos,
        accuracy: rp?.accuracy || 10,
        heading: 0,
        pocket: 0,
        vaulted: 0,
        lightOn: true,
        stateSeq: 0
      };
    });

    const payload = {
      type: 'countdown_start',
      id: store.user.id,
      matchId,
      prepLeft: APP_CONFIG.PREP_DURATION_SEC,
      center: store.center,
      settings: store.settings,
      vaults,
      coins,
      players
    };
    beginSynchronizedCountdown(payload);
    broadcastGameEvent(payload);
  };

  if (store.myGps.pos && store.myGps.accuracy <= 60) {
    launchMatch(store.myGps.pos);
  } else if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => launchMatch([pos.coords.latitude, pos.coords.longitude]),
      () => launchMatch(store.center),
      { enableHighAccuracy: true, timeout: 3000 }
    );
  } else {
    launchMatch(store.center);
  }
};

function beginSynchronizedCountdown(payload) {
  if (store.matchId === payload.matchId) return;
  if (store.lobbyWatchId && navigator.geolocation) {
    navigator.geolocation.clearWatch(store.lobbyWatchId);
    store.lobbyWatchId = null;
  }

  resetMatchRuntime();
  store.matchId = payload.matchId;
  store.center = payload.center;
  store.settings = sanitizeSettings(payload.settings);
  store.vaults = payload.vaults;
  store.coins = payload.coins;
  store.players = payload.players;
  store.totalSec = store.settings.durationMins * 60;
  store.secLeft = store.totalSec;
  store.nextCoinSec = APP_CONFIG.COIN_INTERVAL_SEC;
  store.prepLeft = payload.prepLeft ?? 30;

  showScreen('gameScreen');
  requestWakeLock();

  mapEngine.init({
    center: store.center,
    is3D: store.is3D,
    radiusM: store.settings.arenaRadiusM,
    onUserDrag: () => {
      store.followGps = false;
      document.getElementById('followGpsBtn').classList.remove('on');
    },
    onMapClick: (clickedPos) => {
      const me = store.players.find((p) => p.id === store.user.id);
      if (me && me.role === 'overwatch') {
        store.owPing = { pos: clickedPos, ttl: 10 };
        broadcastGameEvent({ type: 'ow_ping', id: store.user.id, pos: clickedPos });
        setToast('Overwatch beacon dropped!');
        renderMap();
      }
    }
  });

  const me = store.players.find((p) => p.id === store.user.id);
  const pill = document.getElementById('prepRolePill');
  pill.textContent = me?.role === 'shade' ? T('shade') : T('runner');
  pill.className = 'role-reveal-pill' + (me?.role === 'shade' ? ' shade' : '');
  document.getElementById('prepRoleSub').textContent = me?.role === 'shade'
    ? 'Wait for countdown, then hunt & Capture/Kill Runners!'
    : 'Runners scatter now! Collect 3 Coins & deposit in Vaults!';

  const hudAv = document.getElementById('hudAvatar');
  hudAv.innerHTML = store.user.avatar
    ? `<img src="${store.user.avatar}" alt="Me" />`
    : (store.user.name || 'A')[0].toUpperCase();

  // Skip timer visibility
  const skipBtn = document.getElementById('skipTimerBtn');
  const skipHint = document.getElementById('skipWaitingHint');
  const canSkip = store.isHost && store.settings.allowSkipTimer;
  skipBtn.style.display = canSkip ? 'flex' : 'none';
  skipHint.style.display = (!store.isHost && store.settings.allowSkipTimer) ? 'block' : 'none';

  document.getElementById('countdownModal').classList.add('show');
  document.getElementById('prepTimerNum').textContent = String(store.prepLeft);
  vibrate([100, 50, 100]);

  if (store.prepHandle) clearInterval(store.prepHandle);
  store.prepHandle = setInterval(() => {
    store.prepLeft--;
    document.getElementById('prepTimerNum').textContent = String(Math.max(0, store.prepLeft));
    if (store.prepLeft <= 5 && store.prepLeft > 0) sfx.tick();

    if (store.isHost && store.prepLeft > 0 && store.prepLeft % 3 === 0) {
      broadcastGameEvent({
        type: 'countdown_start',
        id: store.user.id,
        matchId: store.matchId,
        prepLeft: store.prepLeft,
        center: store.center,
        settings: store.settings,
        vaults: store.vaults,
        coins: store.coins,
        players: store.players
      });
    }

    if (store.prepLeft <= 0) {
      finishCountdownAndStart();
    }
  }, 1000);
}

function finishCountdownAndStart(wasSkipped = false) {
  if (store.prepHandle) {
    clearInterval(store.prepHandle);
    store.prepHandle = null;
  }
  store.prepLeft = 0;
  document.getElementById('countdownModal').classList.remove('show');
  vibrate([120, 40, 120]);
  showInteractivePopup({
    title: wasSkipped ? 'Timer Skipped — Match Live!' : 'Match Live!',
    message: 'Hunt begins. Watch your radar & stay inside the boundary.',
    icon: '🔥',
    variant: 'volt',
    sound: 'vault'
  });
  startActiveGameplay();
}

document.getElementById('skipTimerBtn').onclick = () => {
  if (!store.isHost || !store.settings.allowSkipTimer) return;
  broadcastGameEvent({ type: 'countdown_skip', id: store.user.id, matchId: store.matchId });
  finishCountdownAndStart(true);
};

function startActiveGameplay() {
  startLiveGpsWatch();
  if (store.tickHandle) clearInterval(store.tickHandle);
  store.tickHandle = setInterval(gameTick, 1000);
  renderMap();
  renderHud();
}

// ============================================================================
// 5. HIGH-PRECISION GPS WATCH & PROXIMITY ACTIONS
// ============================================================================

let lastPosBroadcastAt = 0;

function startLiveGpsWatch() {
  if (store.watchId && navigator.geolocation) {
    navigator.geolocation.clearWatch(store.watchId);
  }
  if (!navigator.geolocation) return;

  store.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const fix = gpsFilter.ingest({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        heading: pos.coords.heading,
        speed: pos.coords.speed
      }, APP_CONFIG.MAX_SPEED_MPS);

      if (!fix.accepted) return;

      store.myGps.pos = fix.pos;
      store.myGps.rawPos = fix.rawPos;
      store.myGps.accuracy = fix.accuracy;
      if (fix.heading !== null) store.myGps.heading = fix.heading;
      store.myGps.isCoarse = fix.isCoarse;
      store.tamperFlag = fix.tamper;

      if (fix.tamper) {
        vibrate([120, 60, 120]);
        setToast('Speed limit exceeded — actions temporarily locked.');
      }

      onMyGpsUpdate(fix.pos);
    },
    () => setToast('GPS signal weak — step into open sky.'),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
  );
}

function onMyGpsUpdate(newPos) {
  const me = store.players.find((p) => p.id === store.user.id);
  if (!me || me.role === 'overwatch' || me.role === 'captured' || me.role === 'escaped') return;

  me.pos = newPos;
  me.accuracy = store.myGps.accuracy;
  me.heading = store.myGps.heading;

  if (store.followGps) {
    mapEngine.focusOn(newPos);
  }

  const limit = store.settings.arenaRadiusM || 220;
  const out = haversineM(store.center, newPos) > limit;
  document.getElementById('mistBorder').classList.toggle('warn', out);
  if (out) vibrate([160, 80, 160]);

  // Coin Pickup (GPS proximity + accuracy tolerance)
  if (me.role !== 'shade' && !store.tamperFlag) {
    const pickupRad = APP_CONFIG.PICKUP_RADIUS_M + (store.settings.gpsMode === 'tolerant' ? 6 : 0);
    const cIdx = store.coins.findIndex((c) => haversineM(me.pos, c.pos) <= pickupRad);
    if (cIdx !== -1) {
      const taken = store.coins.splice(cIdx, 1)[0];
      me.pocket++;
      vibrate([60, 40, 60]);
      setToast(`Grabbed Coin! Pocket = ${me.pocket} — Deposit at Vault A or B!`);
      showInteractivePopup({
        title: 'Coin Collected!',
        message: `Pocket: ${me.pocket} 🪙 — Sprint to Vault A or B`,
        icon: '🪙',
        variant: 'volt',
        sound: 'coin'
      });
      broadcastGameEvent({ type: 'coin_taken', id: store.user.id, coinId: taken.id, pocket: me.pocket });
    }
  }

  // Exit Gate Check
  if (store.gate && (me.role === 'vanguard' || (store.gate.lastHope && me.role === 'runner'))) {
    if (haversineM(me.pos, store.gate.pos) <= APP_CONFIG.GATE_RADIUS_M) {
      me.role = 'escaped';
      broadcastGameEvent({ type: 'player_escaped', id: store.user.id, name: me.name });
      triggerFinish('ESCAPED');
      return;
    }
  }

  const now = Date.now();
  if (now - lastPosBroadcastAt >= APP_CONFIG.POS_BROADCAST_MS) {
    lastPosBroadcastAt = now;
    broadcastGameEvent({
      type: 'pos',
      id: store.user.id,
      pos: me.pos,
      accuracy: Math.round(me.accuracy || 10),
      heading: Math.round(me.heading || 0),
      pocket: me.pocket,
      vaulted: me.vaulted,
      lightOn: me.lightOn,
      role: me.role,
      stateSeq: me.stateSeq || 0
    });
  }

  renderMap();
  renderHud();
}

// ============================================================================
// 6. REALTIME EVENT REDUCER & GAME TICK
// ============================================================================

function handleRemoteEvent(payload) {
  if (!payload || payload.id === store.user?.id) return;

  if (payload.type === 'lobby_sync_req' && store.isHost) {
    broadcastGameEvent({
      type: 'lobby_sync',
      id: store.user.id,
      settings: store.settings,
      chat: store.lobbyChat.slice(-20)
    });
  } else if (payload.type === 'lobby_sync') {
    store.settings = sanitizeSettings(payload.settings);
    if (Array.isArray(payload.chat)) {
      for (const m of payload.chat) appendChatMessage(store.lobbyChat, m);
      renderChatFeed(document.getElementById('lobbyChatFeed'), store.lobbyChat, store.user.id);
    }
    renderLobbySettingsSummary();
  } else if (payload.type === 'lobby_chat') {
    if (appendChatMessage(store.lobbyChat, payload.msg)) {
      renderChatFeed(document.getElementById('lobbyChatFeed'), store.lobbyChat, store.user.id);
      sfx.chat();
    }
  } else if (payload.type === 'game_chat') {
    if (appendChatMessage(store.gameChat, payload.msg)) {
      if (store.chatOpen) {
        renderChatFeed(document.getElementById('gameChatFeed'), store.gameChat, store.user.id);
      } else {
        store.unreadGameChat++;
        updateChatBadge();
        showInteractivePopup({
          title: `${payload.msg.senderName}`,
          message: payload.msg.text,
          icon: '💬',
          variant: payload.msg.role === 'overwatch' ? 'volt' : 'info',
          actionLabel: 'CHAT',
          onAction: () => document.getElementById('toggleGameChatBtn').click(),
          sound: 'chat'
        });
      }
    }
  } else if (payload.type === 'countdown_start') {
    beginSynchronizedCountdown(payload);
  } else if (payload.type === 'countdown_skip') {
    if (store.matchId === payload.matchId && store.prepHandle) {
      finishCountdownAndStart(true);
    }
  } else if (payload.type === 'state_sync' && !store.isHost) {
    store.secLeft = payload.secLeft;
    store.nextCoinSec = payload.nextCoinSec;
    store.coins = payload.coins;
    store.gate = payload.gate;
    for (const remoteP of payload.players) {
      const localP = store.players.find((x) => x.id === remoteP.id);
      if (localP && localP.id !== store.user.id) {
        if ((remoteP.stateSeq || 0) >= (localP.stateSeq || 0)) {
          Object.assign(localP, {
            role: remoteP.role,
            pocket: remoteP.pocket,
            vaulted: remoteP.vaulted,
            lightOn: remoteP.lightOn,
            stateSeq: remoteP.stateSeq || 0
          });
        }
      }
    }
    renderMap();
    renderHud();
  } else if (payload.type === 'pos') {
    const t = store.players.find((p) => p.id === payload.id);
    if (t) {
      Object.assign(t, {
        pos: payload.pos,
        accuracy: payload.accuracy ?? t.accuracy,
        heading: payload.heading ?? t.heading,
        lightOn: payload.lightOn
      });
      if ((payload.stateSeq || 0) >= (t.stateSeq || 0)) {
        t.pocket = payload.pocket;
        t.vaulted = payload.vaulted ?? t.vaulted;
        t.role = payload.role;
        t.stateSeq = payload.stateSeq || 0;
      }
      renderMap();
      renderHud();
    }
  } else if (payload.type === 'coin_taken') {
    store.coins = store.coins.filter((c) => c.id !== payload.coinId);
    const taker = store.players.find((p) => p.id === payload.id);
    if (taker && payload.pocket !== undefined) taker.pocket = payload.pocket;
    renderMap();
  } else if (payload.type === 'coin_spawn') {
    if (!store.coins.some((c) => c.id === payload.coin.id)) {
      store.coins.push(payload.coin);
      vibrate(40);
      setToast('2-MIN COIN DROPPED! Grab it before rivals!');
      showInteractivePopup({
        title: 'New Coin Dropped!',
        message: 'Check your 2.5D radar for the glowing volt beacon.',
        icon: '🪙',
        variant: 'volt',
        actionLabel: 'FOCUS',
        onAction: () => mapEngine.focusOn(payload.coin.pos),
        sound: 'coin'
      });
      renderMap();
    }
  } else if (payload.type === 'steal') {
    applyStealEvent({ players: store.players, thiefId: payload.id, victimId: payload.victimId });
    if (payload.victimId === store.user.id) {
      vibrate([120, 50, 120]);
      setToast('A RIVAL STOLE YOUR COIN!');
      showInteractivePopup({
        title: 'Coin Stolen!',
        message: 'A rival Runner snatched 1 Coin from your pocket!',
        icon: '⚡',
        variant: 'crimson',
        sound: 'alert'
      });
    }
    renderMap();
    renderHud();
  } else if (payload.type === 'capture') {
    const res = applyCaptureEvent({
      players: store.players,
      coins: store.coins,
      killerId: payload.id,
      victimId: payload.victimId,
      captureRule: store.settings.captureRule
    });
    if (payload.droppedCoins?.length) {
      for (const dc of payload.droppedCoins) {
        if (!store.coins.some((c) => c.id === dc.id)) store.coins.push(dc);
      }
    }
    if (res.ok) {
      if (payload.victimId === store.user.id) {
        vibrate([150, 60, 150, 60, 200]);
        if (store.settings.captureRule === 'convert') {
          showInteractivePopup({
            title: 'Converted to THE SHADE!',
            message: 'You now hunt surviving Runners!',
            icon: '💀',
            variant: 'crimson',
            sound: 'capture'
          });
        } else {
          triggerFinish('CAPTURED');
        }
      } else {
        showInteractivePopup({
          title: `${res.victim.name} Eliminated!`,
          message: store.settings.captureRule === 'convert' ? 'Converted into a Shade!' : 'Captured by The Shade!',
          icon: '💀',
          variant: 'crimson',
          sound: 'capture'
        });
      }
    }
    renderMap();
    renderHud();
  } else if (payload.type === 'gate_open') {
    store.gate = payload.gate;
    vibrate([80, 40, 80]);
    showInteractivePopup({
      title: payload.gate.lastHope ? 'LAST HOPE GATE OPEN!' : 'VANGUARD EXIT GATE OPEN!',
      message: '30 seconds to reach the glowing exit!',
      icon: '🚪',
      variant: payload.gate.lastHope ? 'crimson' : 'volt',
      actionLabel: 'LOCATE',
      onAction: () => mapEngine.focusOn(payload.gate.pos),
      sound: 'vault'
    });
    renderMap();
    renderHud();
  } else if (payload.type === 'player_escaped') {
    const esc = store.players.find((p) => p.id === payload.id);
    if (esc) esc.role = 'escaped';
    showInteractivePopup({ title: `${payload.name} Escaped!`, message: 'Entered Overwatch Commander.', icon: '🏆', variant: 'volt' });
    renderMap();
  } else if (payload.type === 'player_left') {
    store.players = store.players.filter((p) => p.id !== payload.id);
    setToast(`${payload.name || 'A player'} left the match.`);
    renderMap();
  } else if (payload.type === 'ow_msg') {
    vibrate(50);
    setToast(`OVERWATCH: ${payload.msg}`);
    showInteractivePopup({ title: 'Overwatch Alert', message: payload.msg, icon: '👁️', variant: 'volt', sound: 'chat' });
  } else if (payload.type === 'ow_ping') {
    store.owPing = { pos: payload.pos, ttl: 10 };
    showInteractivePopup({
      title: 'Overwatch Beacon!',
      message: 'Tap to focus on Commander ping',
      icon: '📍',
      variant: 'volt',
      actionLabel: 'VIEW',
      onAction: () => mapEngine.focusOn(payload.pos),
      sound: 'sonar'
    });
    renderMap();
  }
}

function gameTick() {
  if (store.secLeft > 0) store.secLeft--;
  if (store.sonarCd > 0) store.sonarCd--;

  if (store.isHost) {
    store.nextCoinSec--;
    if (store.nextCoinSec <= 0) {
      store.nextCoinSec = APP_CONFIG.COIN_INTERVAL_SEC;
      const spread = (store.settings.arenaRadiusM || 220) * 0.85;
      const coin = {
        id: Date.now(),
        pos: offsetLatLng(store.center, (Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread)
      };
      store.coins.push(coin);
      broadcastGameEvent({ type: 'coin_spawn', id: store.user.id, coin });
      vibrate(40);
      setToast('2-MIN COIN DROPPED!');
      showInteractivePopup({
        title: 'New Coin Dropped!',
        message: '2-minute supply drop on the 2.5D map.',
        icon: '🪙',
        variant: 'volt',
        actionLabel: 'FOCUS',
        onAction: () => mapEngine.focusOn(coin.pos),
        sound: 'coin'
      });
    }

    const isFinal20 = store.secLeft <= store.totalSec * APP_CONFIG.FINAL_HOPE_PCT;
    if (!store.gate && store.secLeft > 0) {
      const gateSpread = (store.settings.arenaRadiusM || 220) * 0.78;
      if (isFinal20 && store.secLeft % 180 === 0) {
        store.gate = { pos: offsetLatLng(store.center, (Math.random() - 0.5) * gateSpread, (Math.random() - 0.5) * gateSpread), ttl: 30, lastHope: true };
        broadcastGameEvent({ type: 'gate_open', id: store.user.id, gate: store.gate });
      } else if (!isFinal20 && store.secLeft < store.totalSec && store.secLeft % 360 === 0) {
        store.gate = { pos: offsetLatLng(store.center, (Math.random() - 0.5) * gateSpread, (Math.random() - 0.5) * gateSpread), ttl: 30, lastHope: false };
        broadcastGameEvent({ type: 'gate_open', id: store.user.id, gate: store.gate });
      }
    }

    if (store.secLeft % 2 === 0) {
      broadcastGameEvent({
        type: 'state_sync',
        id: store.user.id,
        secLeft: store.secLeft,
        nextCoinSec: store.nextCoinSec,
        coins: store.coins,
        gate: store.gate,
        players: store.players
      });
    }
  } else {
    store.nextCoinSec = Math.max(0, store.nextCoinSec - 1);
  }

  if (store.gate) {
    store.gate.ttl--;
    if (store.gate.ttl <= 0) {
      store.gate = null;
      setToast('30s Exit Gate closed!');
    }
  }
  if (store.owPing) {
    store.owPing.ttl--;
    if (store.owPing.ttl <= 0) store.owPing = null;
  }

  const me = store.players.find((p) => p.id === store.user.id);
  if (me && me.role !== 'shade' && me.role !== 'overwatch' && me.role !== 'captured' && me.role !== 'escaped') {
    const shades = store.players.filter((p) => p.role === 'shade');
    let minShadeDist = Infinity;
    for (const s of shades) minShadeDist = Math.min(minShadeDist, haversineM(me.pos, s.pos));
    if (minShadeDist < 15) vibrate([65, 55, 65]);
    else if (minShadeDist < 28 && store.secLeft % 2 === 0) vibrate(45);
  }

  if (store.secLeft <= 0 && me && me.role !== 'escaped' && me.role !== 'captured') {
    triggerFinish(me.role === 'shade' ? 'ESCAPED' : 'TIME EXPIRED');
    return;
  }

  renderMap();
  renderHud();
}

// ============================================================================
// 7. 2.5D MAP RENDERING & ZERO-THRASHING HUD
// ============================================================================

function getNearestTarget(me) {
  if (!me) return null;
  let target = null, label = 'Scanning', best = Infinity;
  if (store.gate && (me.role === 'vanguard' || store.gate.lastHope)) {
    const d = haversineM(me.pos, store.gate.pos);
    return { pos: store.gate.pos, dist: d, arrow: compassDirection(bearingDeg(me.pos, store.gate.pos)), label: 'Exit Gate' };
  }
  if (me.pocket > 0 && me.role !== 'shade') {
    store.vaults.forEach((v) => {
      const d = haversineM(me.pos, v.pos);
      if (d < best) { best = d; target = v.pos; label = `Vault ${v.id}`; }
    });
  } else if (me.role !== 'shade' && store.coins.length) {
    store.coins.forEach((c) => {
      const d = haversineM(me.pos, c.pos);
      if (d < best) { best = d; target = c.pos; label = 'Nearest Coin'; }
    });
  } else if (me.role === 'shade') {
    store.players.filter((p) => p.role !== 'shade' && p.role !== 'captured' && p.role !== 'overwatch' && p.role !== 'escaped').forEach((p) => {
      const d = haversineM(me.pos, p.pos);
      if (d < best) { best = d; target = p.pos; label = 'Nearest Runner'; }
    });
  }
  return target ? { pos: target, dist: best, arrow: compassDirection(bearingDeg(me.pos, target)), label } : null;
}

function renderMap() {
  const me = store.players.find((p) => p.id === store.user?.id);
  if (!me) return;
  const isOw = me.role === 'overwatch';
  const isShade = me.role === 'shade';
  const hiddenDark = !isOw && !isShade && !store.lightOn;

  document.getElementById('stealthVeil').classList.toggle('on', hiddenDark);

  mapEngine.renderEntities({
    me,
    players: store.players,
    vaults: store.vaults,
    coins: store.coins,
    gate: store.gate,
    owPing: store.owPing,
    nearestTarget: getNearestTarget(me),
    hiddenDark,
    accuracyM: store.myGps.accuracy,
    headingDeg: store.myGps.heading
  });
}

function updateTile(idx, { ico, lbl, sub, variant = '', disabled = false, onclick = null }) {
  const btn = document.getElementById(`actTile${idx}`);
  if (!btn) return;
  btn.className = `act-tile${variant ? ' ' + variant : ''}`;
  btn.disabled = disabled;
  btn.querySelector('.ico').textContent = ico;
  btn.querySelector('.lbl').textContent = lbl;
  btn.querySelector('.sub').textContent = sub;
  btn.onclick = onclick;
}

function renderHud() {
  const me = store.players.find((p) => p.id === store.user?.id);
  if (!me) return;

  const mm = String(Math.floor(store.secLeft / 60)).padStart(2, '0');
  const ss = String(store.secLeft % 60).padStart(2, '0');
  const timerPill = document.getElementById('timerPill');
  timerPill.textContent = `${mm}:${ss}`;
  const isFinal20 = store.secLeft <= store.totalSec * APP_CONFIG.FINAL_HOPE_PCT;
  timerPill.className = 'glass-pill' + (isFinal20 ? ' danger' : '');

  const accInfo = formatAccuracyBadge(store.myGps.accuracy, store.myGps.calibrated);
  const accPill = document.getElementById('gpsAccPill');
  accPill.textContent = accInfo.text;
  accPill.className = `glass-pill ${accInfo.level === 'volt' ? 'volt' : accInfo.level === 'warn' ? 'warn' : accInfo.level === 'danger' ? 'danger' : ''}`;

  const cm = Math.floor(store.nextCoinSec / 60);
  const cs = String(store.nextCoinSec % 60).padStart(2, '0');
  document.getElementById('coinClock').textContent = `${cm}:${cs}`;

  document.getElementById('pocketVal').textContent = `${me.pocket} 🪙`;
  document.getElementById('vaultVal').textContent = `${me.vaulted}/3`;

  const nearest = getNearestTarget(me);
  document.getElementById('nearestDist').innerHTML = nearest ? `${nearest.arrow} ${Math.round(nearest.dist)} <small>m</small>` : `-- <small>m</small>`;
  document.getElementById('nearestLabel').innerHTML = `${nearest ? nearest.label : 'Scanning'} · <span id="roleVal" style="color:${me.role === 'shade' ? 'var(--crimson)' : 'var(--volt)'}; font-weight:800;">${T(me.role)}</span>`;

  const shade = store.players.find((p) => p.role === 'shade');
  const shadeDist = shade ? haversineM(me.pos, shade.pos) : 999;
  document.getElementById('bpmPill').textContent = me.role === 'shade' ? 'SHADE' : `${shadeDist < 20 ? 148 : shadeDist < 45 ? 108 : 68} BPM`;

  const gb = document.getElementById('gateBanner');
  gb.classList.toggle('show', Boolean(store.gate));
  if (store.gate) {
    gb.classList.toggle('lasthope', store.gate.lastHope);
    document.getElementById('gateText').textContent = store.gate.lastHope ? 'FINAL 20% GATE — ANYONE CAN EXIT!' : 'VANGUARD GATE OPEN (3/3 ONLY)';
    document.getElementById('gateClock').textContent = `${store.gate.ttl}s`;
  }

  if (me.role === 'overwatch') {
    updateTile(0, {
      ico: '📍', lbl: 'Ping Map', sub: 'Tap 2.5D map', variant: 'volt',
      onclick: () => setToast('Tap anywhere on the 2.5D map to drop a beacon!')
    });
    updateTile(1, {
      ico: '⚠️', lbl: 'Warn Shade', sub: 'Alert allies', variant: 'crimson',
      onclick: () => {
        broadcastGameEvent({ type: 'ow_msg', id: store.user.id, msg: '⚠️ Shade nearby!' });
        setToast('Sent warning to Runners!');
      }
    });
    updateTile(2, {
      ico: '🪙', lbl: 'Call Coin', sub: 'Guide Runners',
      onclick: () => {
        broadcastGameEvent({ type: 'ow_msg', id: store.user.id, msg: '🪙 Coin spotted ahead!' });
        setToast('Sent Coin alert to Runners!');
      }
    });
  } else if (me.role === 'shade') {
    const capTarget = findNearestCaptureTarget(me, store.players, APP_CONFIG.CAPTURE_RADIUS_M, store.settings.gpsMode);
    updateTile(0, {
      ico: '💀',
      lbl: T('capture'),
      sub: capTarget ? `${capTarget.player.name} (${Math.round(capTarget.dist)}m)` : 'Get ≤15m',
      variant: capTarget ? 'crimson' : '',
      disabled: !capTarget,
      onclick: () => {
        if (!capTarget) return;
        const victim = capTarget.player;
        const res = applyCaptureEvent({
          players: store.players,
          coins: store.coins,
          killerId: store.user.id,
          victimId: victim.id,
          captureRule: store.settings.captureRule
        });
        if (!res.ok) return;
        broadcastGameEvent({
          type: 'capture',
          id: store.user.id,
          victimId: victim.id,
          droppedCoins: res.droppedCoins
        });
        vibrate([80, 40, 80]);
        setToast(`Eliminated ${victim.name}!`);
        showInteractivePopup({
          title: `Captured ${victim.name}!`,
          message: res.droppedCoins.length ? `${res.droppedCoins.length} Pocket Coin(s) dropped!` : 'Target eliminated.',
          icon: '💀',
          variant: 'crimson',
          sound: 'capture'
        });
        renderMap();
        renderHud();
      }
    });
    updateTile(1, {
      ico: '📡',
      lbl: store.sonarCd > 0 ? `${store.sonarCd}s` : T('sonar'),
      sub: '2.5D pulse scan',
      disabled: store.sonarCd > 0,
      onclick: () => {
        store.sonarCd = 12;
        sfx.sonar();
        mapEngine.pulseSonar(me.pos, 100);
        setToast('Sonar Echo pulsed last Runner positions!');
        renderHud();
      }
    });
    updateTile(2, {
      ico: '👁️', lbl: 'Stealth Rule', sub: 'Coins blink 4s',
      onclick: () => setToast('Hidden Runners are invisible unless carrying Pocket Coins!')
    });
  } else {
    const nearVault = store.vaults.find((v) => haversineM(me.pos, v.pos) <= APP_CONFIG.VAULT_RADIUS_M);
    const stealTarget = findNearestStealTarget(me, store.players, APP_CONFIG.STEAL_RADIUS_M, store.settings.gpsMode);
    const canSteal = Boolean(stealTarget) && !store.tamperFlag;
    const canDeposit = me.pocket > 0 && Boolean(nearVault) && !store.tamperFlag;

    updateTile(0, {
      ico: store.lightOn ? '🔦' : '🌑',
      lbl: store.lightOn ? T('lightOn') : T('hideMode'),
      sub: store.lightOn ? 'Tap to Hide' : 'Invisible',
      variant: store.lightOn ? 'volt' : '',
      onclick: () => {
        store.lightOn = !store.lightOn;
        me.lightOn = store.lightOn;
        sfx.click();
        broadcastGameEvent({
          type: 'pos', id: store.user.id, pos: me.pos, pocket: me.pocket,
          vaulted: me.vaulted, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0
        });
        renderMap();
        renderHud();
      }
    });
    updateTile(1, {
      ico: '⚡',
      lbl: T('steal'),
      sub: canSteal ? `${stealTarget.player.name} (${Math.round(stealTarget.dist)}m)` : 'Near ≤12m',
      variant: canSteal ? 'crimson' : '',
      disabled: !canSteal,
      onclick: () => {
        if (!canSteal) return;
        const victim = stealTarget.player;
        const res = applyStealEvent({ players: store.players, thiefId: store.user.id, victimId: victim.id });
        if (!res.ok) return;
        broadcastGameEvent({ type: 'steal', id: store.user.id, victimId: victim.id });
        vibrate([80, 40, 80]);
        setToast(`Stole 1 Coin from ${victim.name}! Sprint to a Vault!`);
        showInteractivePopup({
          title: 'Heist Success!',
          message: `Stole 1 🪙 from ${victim.name}!`,
          icon: '⚡',
          variant: 'volt',
          sound: 'coin'
        });
        renderMap();
        renderHud();
      }
    });
    updateTile(2, {
      ico: '🛡️',
      lbl: T('deposit'),
      sub: canDeposit ? `Vault ${nearVault.id}` : 'Go to Vault',
      variant: canDeposit ? 'volt' : '',
      disabled: !canDeposit,
      onclick: () => {
        if (!canDeposit) return;
        const res = applyDepositEvent({ player: me, targetVaultCoins: APP_CONFIG.VANGUARD_COINS });
        if (!res.ok) return;
        vibrate(90);
        if (res.promoted) {
          setToast('3/3 VAULTED! You are VANGUARD — Reach a 30s Gate!');
          showInteractivePopup({
            title: 'VANGUARD UNLOCKED!',
            message: '3/3 Coins Secured. Watch for the 30s Exit Gate!',
            icon: '🛡️',
            variant: 'volt',
            sound: 'vault'
          });
        } else {
          setToast(`Deposited safely! Vault: ${me.vaulted}/3`);
          showInteractivePopup({
            title: 'Coins Banked!',
            message: `Safe Vault: ${me.vaulted}/3`,
            icon: '🏦',
            variant: 'volt',
            sound: 'vault'
          });
        }
        broadcastGameEvent({
          type: 'pos', id: store.user.id, pos: me.pos, pocket: me.pocket,
          vaulted: me.vaulted, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0
        });
        renderMap();
        renderHud();
      }
    });
  }
}

// ============================================================================
// 8. END MATCH CERTIFICATE, OVERWATCH & LEAVE ROOM
// ============================================================================

async function triggerFinish(outcome) {
  const me = store.players.find((p) => p.id === store.user.id);
  const shade = store.players.find((p) => p.role === 'shade');
  document.getElementById('certModal').classList.add('show');
  document.getElementById('certOutcomeBadge').textContent = outcome;
  document.getElementById('enterOwBtn').style.display = outcome === 'ESCAPED' ? 'block' : 'none';

  await renderCertificateCanvas(document.getElementById('certCanvas'), {
    gameName: APP_CONFIG.GAME_NAME,
    playerName: store.user.name,
    avatarDataUrl: store.user.avatar,
    role: (me?.role || 'runner').toUpperCase(),
    outcome,
    vaulted: me?.vaulted || 0,
    roomCode: store.roomCode,
    shadeName: shade?.name || 'Hidden'
  });

  saveMatchResult({
    roomCode: store.roomCode,
    playerId: store.user?.id,
    playerName: store.user?.name,
    finalRole: me?.role || 'runner',
    outcome,
    vaultedCoins: me?.vaulted || 0
  });
}

function leaveCurrentRoom() {
  if (store.tickHandle) { clearInterval(store.tickHandle); store.tickHandle = null; }
  if (store.prepHandle) { clearInterval(store.prepHandle); store.prepHandle = null; }
  if (store.watchId && navigator.geolocation) { navigator.geolocation.clearWatch(store.watchId); store.watchId = null; }
  if (store.lobbyWatchId && navigator.geolocation) { navigator.geolocation.clearWatch(store.lobbyWatchId); store.lobbyWatchId = null; }
  releaseWakeLock();

  if (store.channel) {
    broadcastGameEvent({ type: 'player_left', id: store.user?.id, name: store.user?.name });
    disconnectRoomRealtime();
  }

  document.getElementById('countdownModal').classList.remove('show');
  document.getElementById('leaveModal').classList.remove('show');
  document.getElementById('certModal').classList.remove('show');
  document.getElementById('gameChatDrawer').classList.remove('show');
  resetMatchRuntime();
  showScreen('choiceScreen');
}

document.getElementById('followGpsBtn').onclick = () => {
  store.followGps = true;
  document.getElementById('followGpsBtn').classList.add('on');
  const me = store.players.find((p) => p.id === store.user?.id);
  if (me) mapEngine.focusOn(me.pos);
};

document.getElementById('toggle3dBtn').onclick = () => {
  store.is3D = !store.is3D;
  const btn = document.getElementById('toggle3dBtn');
  btn.classList.toggle('on', store.is3D);
  btn.textContent = store.is3D ? '2.5D' : '2D';
  mapEngine.set3D(store.is3D);
};

document.getElementById('leaveGameBtn').onclick = () => document.getElementById('leaveModal').classList.add('show');
document.getElementById('cancelLeaveBtn').onclick = () => document.getElementById('leaveModal').classList.remove('show');
document.getElementById('confirmLeaveBtn').onclick = () => leaveCurrentRoom();

document.getElementById('downloadCertBtn').onclick = () => {
  const link = document.createElement('a');
  link.download = `wilderness-certificate-${store.roomCode}.png`;
  link.href = document.getElementById('certCanvas').toDataURL('image/png');
  link.click();
};

document.getElementById('shareCertBtn').onclick = async () => {
  const canvas = document.getElementById('certCanvas');
  canvas.toBlob(async (blob) => {
    if (navigator.share && blob) {
      const file = new File([blob], 'certificate.png', { type: 'image/png' });
      try { await navigator.share({ title: APP_CONFIG.GAME_NAME, files: [file] }); } catch { /* cancelled */ }
    } else {
      document.getElementById('downloadCertBtn').click();
    }
  });
};

document.getElementById('enterOwBtn').onclick = () => {
  const me = store.players.find((p) => p.id === store.user.id);
  if (me) me.role = 'overwatch';
  document.getElementById('certModal').classList.remove('show');
  setToast('OVERWATCH MODE: Tap 2.5D map to drop beacons for friends!');
  renderMap();
  renderHud();
};

document.getElementById('backLobbyBtn').onclick = () => leaveCurrentRoom();

document.querySelectorAll('.lang-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll(`.lang-btn[data-lang="${btn.dataset.lang}"]`).forEach((b) => b.classList.add('active'));
    store.lang = btn.dataset.lang;
    applyTranslations();
  };
});

// Fast Boot: Load local session immediately, fetch backend config in parallel!
applyTranslations();
const hasSession = loadSession();
initBackendClient().then(() => {
  if (hasSession) enterChoiceScreen();
});
