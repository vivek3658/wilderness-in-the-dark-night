// Core Game Engine Controller bridging GPS, COTE Grid, Zones, Mastermind, Cookies, Realtime & React Store

import { APP_CONFIG } from '../config.js';
import { store, notifyStore, resetMatchRuntime } from '../state/store.js';
import { I18N } from '../i18n/translations.js';
import { haversineM, offsetLatLng, bearingDeg, compassDirection, spawnInsideCircle, clampPosToRadius } from '../utils/geo.js';
import {
  GAME_MODES,
  isValidRoomCode,
  normalizeRoomCode,
  generateRoomCode,
  sanitizeSettings,
  validateLobbyStart,
  assignMatchRoles,
  findNearestCaptureTarget,
  findNearestStealTarget,
  applyCaptureEvent,
  applyStealEvent,
  applyDepositEvent
} from '../utils/game-rules.js';
import { DEFAULT_UI_PREFS, applyThemeToDocument } from '../utils/themes.js';
import {
  saveAuthCookie,
  loadAuthSession,
  clearAuthSession,
  saveActiveRoomCookie,
  loadActiveRoomCookie,
  saveMatchSnapshot,
  loadMatchSnapshot,
  clearActiveRoomCookie,
  saveUiPrefsCookie,
  loadUiPrefsCookie
} from '../utils/session-cookie.js';
import { ZONE_TYPES, buildArenaZones, getPlayerZone, pickSurgeSpawnPoint } from '../utils/zones.js';
import { buildTacticalGrid, getGridCellForPos, pickDesignatedGridCell } from '../utils/grid.js';
import {
  assignInitialCoinHolders,
  applyCoinKeepSteal,
  findNearestCoinHolder,
  activateSelfGpsHide,
  activateGlobalGpsShutdown,
  rollRandomLootAbility,
  evaluateCoinKeepOutcome
} from '../utils/coin-keep.js';
import {
  assignExamTeams,
  isVipProtectedByGuard,
  applyExamElimination,
  awardSpotCapture,
  evaluateExamOutcome
} from '../utils/team-exam.js';
import {
  WEAPONS,
  resolveBallisticShot,
  computeNextSafeZone
} from '../utils/ballistics.js';
import { electNextHostId, applyPlayerDisconnect } from '../utils/disconnect-handler.js';
import { GpsPrecisionFilter, GpsOffWatchdog } from '../services/gps.js';
import { sfx } from '../services/audio.js';
import {
  initBackendClient,
  authenticatePlayer,
  saveMatchResult,
  connectRoomRealtime,
  disconnectRoomRealtime,
  broadcastGameEvent
} from '../services/supabase.js';
import { TacticalMap25D } from '../components/map25d.js';
import { vibrate, showInteractivePopup } from '../components/notifications.js';
import { appendChatMessage } from '../components/chatWidget.js';
import { renderCertificateCanvas } from '../components/certificate.js';

export const gpsFilter = new GpsPrecisionFilter();
export const gpsWatchdog = new GpsOffWatchdog({ alertAtSec: 10, kickAtSec: 15 });
export const mapEngine = new TacticalMap25D('map');

let lastPosBroadcastAt = 0;

export const T = (k) => (I18N[store.lang]?.[k] || I18N.en[k] || k);
export const myMatchId = () => store.clientId || store.user?.id;

export function setScreen(screen) {
  store.screen = screen;
  notifyStore();
}

export function setModal(modalName) {
  store.activeModal = modalName;
  notifyStore();
}

export function setLanguage(lang) {
  store.lang = lang;
  notifyStore();
}

export function setUiPrefs(partial) {
  store.uiPrefs = { ...store.uiPrefs, ...partial };
  applyThemeToDocument(store.uiPrefs);
  saveUiPrefsCookie(store.uiPrefs);
  notifyStore();
}

export function selectGameMode(modeId) {
  const mode = GAME_MODES[modeId] || GAME_MODES.classic;
  store.selectedGameMode = mode.id;
  store.settings.gameMode = mode.id;
  store.settings.durationMins = mode.defaultDuration;
  store.settings.minPlayers = mode.defaultMinPlayers || (mode.id === 'solo_drill' ? 1 : 2);
  store.settings.arenaRadiusM = mode.defaultRadius;
  store.settings.zoneComplexity = mode.zoneComplexity;
  store.settings.matchName = mode.title;
  setScreen('choiceScreen');
}

export function updateSettings(partial) {
  store.settings = { ...store.settings, ...partial };
  if (partial.maxCap >= 50 && partial.zoneComplexity === undefined && !store.settings.zoneComplexity) {
    store.settings.zoneComplexity = true;
    showInteractivePopup({ title: 'Large Squad Mode', message: 'Zone Tactical complexity auto-enabled!', icon: '🗺️', variant: 'volt' });
  }
  notifyStore();
}

export async function loginAction({ name, email, password, avatar, adminPasscode }) {
  const user = await authenticatePlayer({ name, email, password, avatar, adminPasscode });
  store.user = user;
  saveAuthCookie(user);
  sfx.click();
  enterHubOrRestore();
}

export function signOutAction() {
  clearAuthSession();
  clearActiveRoomCookie();
  store.user = null;
  setScreen('authScreen');
}

export function enterHubOrRestore() {
  const urlRoom = new URLSearchParams(window.location.search).get('room');
  if (urlRoom) {
    const code = normalizeRoomCode(urlRoom);
    if (isValidRoomCode(code)) {
      store.isHost = false;
      joinLobbyRoom(code);
      return;
    }
  }

  const savedRoom = loadActiveRoomCookie();
  if (savedRoom?.roomCode) {
    store.isHost = Boolean(savedRoom.isHost);
    store.selectedGameMode = savedRoom.gameMode || 'classic';
    if (savedRoom.settings) store.settings = sanitizeSettings(savedRoom.settings);

    const snap = loadMatchSnapshot(savedRoom.roomCode);
    if (savedRoom.screen === 'gameScreen' && snap && snap.players?.length) {
      restoreMatchFromSnapshot(savedRoom.roomCode, snap);
      return;
    }
    joinLobbyRoom(savedRoom.roomCode, true);
    return;
  }

  setScreen('hubScreen');
}

export function createLobbyAndEnter() {
  store.settings = sanitizeSettings(store.settings);
  store.isHost = true;
  const code = generateRoomCode(store.settings.gameMode);
  sfx.vault();
  joinLobbyRoom(code);
  showInteractivePopup({ title: 'Lobby Created!', message: `Share code ${code} or QR to invite squad`, icon: '🏴', variant: 'volt' });
}

function buildPresencePayload() {
  return {
    id: myMatchId(),
    clientId: store.clientId,
    accountId: store.user.id,
    name: store.user.name,
    avatar: store.user.avatar || '',
    isHost: store.isHost,
    isAdmin: Boolean(store.user.isAdmin),
    isReady: Boolean(store.isReady),
    preferredTeam: store.preferredTeam === 'AUTO' ? '' : store.preferredTeam,
    preferredExamRole: store.preferredExamRole === 'AUTO' ? '' : store.preferredExamRole,
    accuracy: Math.round(store.myGps.accuracy || 999),
    rawPos: store.myGps.rawPos,
    pos: store.myGps.pos,
    calibrated: store.myGps.calibrated
  };
}

export function setExamPreference({ team, role }) {
  if (team !== undefined) store.preferredTeam = team;
  if (role !== undefined) store.preferredExamRole = role;
  store.channel?.updatePresence(buildPresencePayload());
  notifyStore();
}

export function toggleLobbyReady() {
  store.isReady = !store.isReady;
  sfx.click();
  store.channel?.updatePresence(buildPresencePayload());
  notifyStore();
}

export function toggleCountdownMinimized() {
  store.countdownDismissed = !store.countdownDismissed;
  sfx.click();
  renderMap();
  notifyStore();
}

export function selectNavTarget(target) {
  if (!target || !Array.isArray(target.pos)) {
    store.navTargetOverride = null;
    renderMap();
    notifyStore();
    return;
  }
  store.navTargetOverride = target;
  store.followGps = false;
  mapEngine.focusOn(target.pos);
  const me = store.players.find((p) => p.id === myMatchId());
  const d = me?.pos ? Math.round(haversineM(me.pos, target.pos)) : null;
  store.toastText = d !== null ? `Tracking ${target.label} (${d}m)` : `Tracking ${target.label}`;
  sfx.click();
  renderMap();
  notifyStore();
}

function startGpsWatchdogLoop() {
  stopGpsWatchdogLoop();
  gpsWatchdog.reset();
  store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());

  store.gpsWatchdogHandle = setInterval(() => {
    const state = gpsWatchdog.evaluate(Date.now());
    store.gpsWatchdogState = state;
    if (state.status === 'urgent' && state.remainingSec === 5) {
      vibrate([180, 60, 180]);
      sfx.alert();
      showInteractivePopup({
        title: `GPS OFF — ${state.remainingSec}s LEFT!`,
        message: 'Enable location immediately or you will leave the lobby!',
        icon: '📡', variant: 'crimson', durationMs: 4500
      });
    }
    notifyStore();
    if (state.shouldKick) {
      stopGpsWatchdogLoop();
      leaveCurrentRoom('location_off');
    }
  }, 1000);
}

function stopGpsWatchdogLoop() {
  if (store.gpsWatchdogHandle) {
    clearInterval(store.gpsWatchdogHandle);
    store.gpsWatchdogHandle = null;
  }
  gpsWatchdog.reset();
  store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
}

export function retryGpsNow() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      gpsWatchdog.reportAlive();
      store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
      const fix = gpsFilter.ingest({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
      if (fix.accepted) store.myGps.pos = fix.pos;
      notifyStore();
      showInteractivePopup({ title: 'GPS Restored!', message: 'Location lock active.', icon: '✅', variant: 'volt', sound: 'coin' });
    },
    (err) => {
      gpsWatchdog.reportLost(Date.now(), err?.code === 1 ? 'Location permission denied' : 'Location signal off');
      store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
      notifyStore();
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 4000 }
  );
}

function startLobbyGpsPrecheck(highAccuracy = true) {
  if (store.lobbyWatchId && navigator.geolocation) {
    navigator.geolocation.clearWatch(store.lobbyWatchId);
    store.lobbyWatchId = null;
  }
  if (!navigator.geolocation) {
    gpsWatchdog.reportLost(Date.now(), 'Geolocation unsupported');
    return;
  }

  store.lobbyWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (gpsWatchdog.reportAlive()) {
        store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
        showInteractivePopup({ title: 'GPS Active!', message: 'Watchdog cleared.', icon: '✅', variant: 'volt' });
      }
      const fix = gpsFilter.ingest({
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy, heading: pos.coords.heading, speed: pos.coords.speed
      });
      if (!fix.accepted) return;
      store.myGps.pos = fix.pos;
      store.myGps.rawPos = fix.rawPos;
      store.myGps.accuracy = fix.accuracy;
      store.myGps.isCoarse = fix.isCoarse;
      store.myGps.calibrated = fix.calibrated;
      if (store.isHost && fix.accuracy <= 60) store.center = fix.pos;
      store.channel?.updatePresence(buildPresencePayload());
      notifyStore();
    },
    (err) => {
      // Only treat explicit Permission Denied (1) or Position Unavailable (2) as GPS OFF;
      // Code 3 (TIMEOUT) just means slow lock indoors/laptop — drop silently to coarse GPS instead of kicking!
      if (err?.code === 3) {
        if (highAccuracy) startLobbyGpsPrecheck(false);
        return;
      }
      gpsWatchdog.reportLost(Date.now(), err?.code === 1 ? 'Location permission denied' : 'Location is OFF');
      store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
      notifyStore();
    },
    { enableHighAccuracy: highAccuracy, maximumAge: 15000, timeout: 15000 }
  );
}

export function calibrateNearHost() {
  const hostEntry = store.roster.find((p) => p.isHost && p.pos);
  if (!hostEntry || !store.myGps.rawPos) {
    showInteractivePopup({ title: 'Calibration Waiting', message: 'Host GPS not locked yet.', icon: '📡', variant: 'info' });
    return;
  }
  const target = offsetLatLng(hostEntry.pos, 3, 2);
  gpsFilter.setCalibrationOffset(target, store.myGps.rawPos);
  store.myGps.pos = target;
  store.myGps.calibrated = true;
  store.myGps.isCoarse = false;
  store.channel?.updatePresence(buildPresencePayload());
  notifyStore();
  showInteractivePopup({ title: 'Calibrated to Host!', message: 'Coarse laptop location synced to arena.', icon: '🎯', variant: 'volt', sound: 'coin' });
}

function buildStateSyncPayload() {
  return {
    type: 'state_sync',
    id: myMatchId(),
    matchId: store.matchId,
    prepLeft: store.prepLeft,
    center: store.center,
    settings: store.settings,
    vaults: store.vaults,
    totalSec: store.totalSec,
    secLeft: store.secLeft,
    nextCoinSec: store.nextCoinSec,
    nextLootSec: store.nextLootSec,
    zones: store.zones,
    designatedCellId: store.designatedCellId,
    teamScores: store.teamScores,
    safeZoneRadiusM: store.safeZoneRadiusM,
    globalShutdownUntilTs: store.globalShutdownUntilTs,
    globalShutdownBy: store.globalShutdownBy,
    coins: store.coins,
    lootCrates: store.lootCrates,
    gate: store.gate,
    players: store.players
  };
}

function connectLobbyChannel(code) {
  let prevRosterIds = new Set();
  connectRoomRealtime(code, store.user, buildPresencePayload(), {
    onPresenceSync(raw) {
      const mapById = new Map();
      for (const p of raw) {
        const key = p?.clientId || p?.id;
        if (key) {
          mapById.set(key, {
            id: key, clientId: key, accountId: p.accountId || p.id,
            name: p.name, avatar: p.avatar || '', isHost: Boolean(p.isHost),
            isAdmin: Boolean(p.isAdmin), isReady: Boolean(p.isReady),
            preferredTeam: p.preferredTeam || '', preferredExamRole: p.preferredExamRole || '',
            accuracy: p.accuracy ?? 999, pos: p.pos || null, calibrated: Boolean(p.calibrated)
          });
        }
      }
      store.roster = Array.from(mapById.values()).sort((a, b) => a.id.localeCompare(b.id));

      // Deterministic Lobby Host Failover if Host left the lobby
      if (store.roster.length > 0 && !store.roster.some((p) => p.isHost)) {
        const nextHostId = electNextHostId(store.roster);
        if (nextHostId) {
          for (const rp of store.roster) rp.isHost = (rp.id === nextHostId);
          if (nextHostId === myMatchId() && !store.isHost) {
            store.isHost = true;
            store.channel?.updatePresence(buildPresencePayload());
            showInteractivePopup({ title: 'Host Promoted!', message: 'Previous Host left — you now control the lobby.', icon: '👑', variant: 'volt', sound: 'vault' });
          }
        }
      }

      const nextIds = new Set(store.roster.map((p) => p.id));
      for (const p of store.roster) {
        if (!prevRosterIds.has(p.id) && p.id !== myMatchId() && prevRosterIds.size > 0) {
          showInteractivePopup({ title: `${p.name} joined!`, message: `${store.roster.length} players in lobby`, icon: '👋', variant: 'info', sound: 'chat' });
          if (store.isHost) {
            broadcastGameEvent({ type: 'lobby_sync', id: myMatchId(), settings: store.settings, chat: store.lobbyChat.slice(-20) });
          }
        }
      }
      prevRosterIds = nextIds;

      notifyStore();
    },
    onSubscribed() {
      if (store.isHost) {
        broadcastGameEvent({ type: 'lobby_sync', id: myMatchId(), settings: store.settings, chat: store.lobbyChat.slice(-20) });
        if (store.matchId) {
          broadcastGameEvent(buildStateSyncPayload());
        }
      } else {
        broadcastGameEvent({ type: 'lobby_sync_req', id: myMatchId() });
        if (store.matchId) {
          broadcastGameEvent({ type: 'match_resync_req', id: myMatchId(), matchId: store.matchId });
        }
      }
    },
    onEvent: handleRemoteEvent
  });
}

export function joinLobbyRoom(code, isRefreshRestore = false) {
  if (!store.user) {
    setScreen('authScreen');
    return;
  }
  store.roomCode = code;
  if (!isRefreshRestore) store.lobbyChat = [];
  store.roster = [buildPresencePayload()];

  saveActiveRoomCookie({
    roomCode: code, isHost: store.isHost, screen: 'lobbyScreen',
    gameMode: store.settings.gameMode, settings: store.settings
  });

  setScreen('lobbyScreen');
  startLobbyGpsPrecheck(true);
  startGpsWatchdogLoop();
  connectLobbyChannel(code);

  if (store.lobbySyncHandle) clearInterval(store.lobbySyncHandle);
  store.lobbySyncHandle = setInterval(() => {
    if (store.screen !== 'lobbyScreen') return;
    if (store.isHost) {
      broadcastGameEvent({ type: 'lobby_sync', id: myMatchId(), settings: store.settings, chat: store.lobbyChat.slice(-20) });
    } else {
      broadcastGameEvent({ type: 'lobby_sync_req', id: myMatchId() });
    }
  }, 2500);

  if (isRefreshRestore) {
    showInteractivePopup({ title: 'Session Restored', message: `Reconnected to ${code} after refresh`, icon: '🔄', variant: 'volt' });
  }
}

export function sendLobbyChat(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  const msg = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, senderId: myMatchId(), senderName: store.user.name, text: clean, ts: Date.now() };
  appendChatMessage(store.lobbyChat, msg);
  sfx.chat();
  broadcastGameEvent({ type: 'lobby_chat', id: myMatchId(), msg });
  notifyStore();
}

export function sendGameChat(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  const me = store.players.find((p) => p.id === myMatchId());
  const msg = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, senderId: myMatchId(), senderName: store.user.name, role: me?.role || 'runner', text: clean, ts: Date.now() };
  appendChatMessage(store.gameChat, msg);
  sfx.chat();
  broadcastGameEvent({ type: 'game_chat', id: myMatchId(), msg });
  notifyStore();
}

export function startMatchByHost(onError) {
  if (!store.isHost) return;
  const check = validateLobbyStart(store.roster, store.settings);
  if (!check.ok) {
    onError?.(check.error);
    return;
  }
  onError?.('');

  const launch = (centerCoords) => {
    store.center = centerCoords;
    const isSoloDrill = store.settings.gameMode === 'solo_drill';
    const isCoinKeep = store.settings.gameMode === 'coin_keep';
    const isY3V3 = store.settings.gameMode === 'cote_y3v3';
    const isPubg = store.settings.gameMode === 'pubg_royale';

    const r = store.settings.arenaRadiusM || 220;
    const grid = buildTacticalGrid(store.center, r, 6);
    const designated = pickDesignatedGridCell(grid, 0);
    const zones = store.settings.zoneComplexity ? buildArenaZones(store.center, r, 0) : [];

    // Fixed-zone clamped Vaults (strictly inside arenaRadiusM!)
    const vaultDist = Math.round(r * 0.52);
    const vaults = (isCoinKeep || isY3V3 || isPubg) ? [] : [
      { id: 'A', pos: clampPosToRadius(store.center, offsetLatLng(store.center, -vaultDist, Math.round(vaultDist * 0.4)), r - 18) },
      { id: 'B', pos: clampPosToRadius(store.center, offsetLatLng(store.center, vaultDist, -Math.round(vaultDist * 0.4)), r - 18) }
    ];

    const coins = (isCoinKeep || isY3V3 || isPubg) ? [] : [
      { id: 1, pos: spawnInsideCircle(store.center, Math.min(55, Math.max(28, r * 0.35)), 12) },
      { id: 2, pos: zones.length ? pickSurgeSpawnPoint(store.center, r, zones) : spawnInsideCircle(store.center, r, 15) },
      { id: 3, pos: spawnInsideCircle(store.center, r, 15) },
      { id: 4, pos: spawnInsideCircle(store.center, r, 15) }
    ];

    const lootCrates = isPubg
      ? [
          { id: 101, kind: 'sniper', label: 'AWM SNIPER', pos: spawnInsideCircle(store.center, r, 20) },
          { id: 102, kind: 'armor', label: 'ARMOR +50', pos: spawnInsideCircle(store.center, r, 20) },
          { id: 103, kind: 'medkit', label: 'MEDKIT', pos: spawnInsideCircle(store.center, r, 20) }
        ]
      : [];

    const rosterMap = new Map(store.roster.map((p) => [p.id, p]));
    let players = [];

    if (isY3V3) {
      const teamed = assignExamTeams(store.roster);
      players = teamed.map((p, idx) => {
        const rp = rosterMap.get(p.id);
        const startPos = (rp?.pos && haversineM(store.center, rp.pos) <= r)
          ? rp.pos
          : spawnInsideCircle(store.center, Math.min(40, r * 0.4), 4);
        return {
          id: p.id, name: p.name, role: p.role, team: p.team, isHost: Boolean(rp?.isHost), isVip: p.isVip, isGuard: p.isGuard, isCommander: p.isCommander,
          pos: startPos, accuracy: rp?.accuracy || 10, heading: 0, pocket: 0, vaulted: 0, lightOn: true, stateSeq: 0
        };
      });
    } else {
      const assigned = assignMatchRoles(store.roster, Math.random, { allowSolo: isSoloDrill, gameMode: store.settings.gameMode });
      players = assigned.map((p, idx) => {
        const rp = rosterMap.get(p.id);
        const startPos = (rp?.pos && haversineM(store.center, rp.pos) <= r)
          ? rp.pos
          : offsetLatLng(store.center, (idx % 2 === 0 ? 5 : -5), idx * 3);
        return {
          id: p.id, name: p.name, role: p.role, isHost: Boolean(rp?.isHost), pos: startPos,
          accuracy: rp?.accuracy || 10, heading: 0, pocket: 0, vaulted: 0, lightOn: true, stateSeq: 0,
          hasCoin: false,
          selfHideUsesLeft: store.settings.startSelfHideUses || 1,
          selfHideCooldownUntil: 0,
          gpsHiddenUntil: 0,
          globalShutdownCharges: 0,
          radarRevealCharges: 0,
          stealBoostCharges: 0,
          // PUBG Royale stats
          hp: 100,
          armor: 35,
          weaponId: 'carbine',
          ammo: WEAPONS.carbine.magSize,
          medkits: 1,
          kills: 0,
          muzzleFlashUntil: 0
        };
      });
    }

    if (isCoinKeep) {
      players = assignInitialCoinHolders(players, store.settings.coinCount || 1);
    }

    if (isSoloDrill && !players.some((p) => p.role === 'shade')) {
      players.push({
        id: 'bot-shade-1', name: 'Bot Shade', role: 'shade', isBot: true,
        pos: spawnInsideCircle(store.center, r * 0.65, 10),
        accuracy: 5, heading: 270, pocket: 0, vaulted: 0, lightOn: true, stateSeq: 0
      });
    }

    const matchId = `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const payload = {
      type: 'countdown_start',
      id: myMatchId(),
      matchId,
      prepLeft: APP_CONFIG.PREP_DURATION_SEC,
      center: store.center,
      settings: store.settings,
      vaults,
      zones,
      designatedCellId: designated?.id || null,
      coins,
      lootCrates,
      safeZoneRadiusM: r,
      players
    };
    beginSynchronizedCountdown(payload);
    broadcastGameEvent(payload);
  };

  // Instant 0ms match launch — never freeze waiting on cold-start GPS
  launch(store.myGps.pos || store.center);
}

function persistMatchToCookies() {
  if (!store.roomCode || !store.matchId) return;
  saveActiveRoomCookie({
    roomCode: store.roomCode, isHost: store.isHost, screen: 'gameScreen',
    gameMode: store.settings.gameMode, matchId: store.matchId, settings: store.settings
  });
  saveMatchSnapshot({
    roomCode: store.roomCode, matchId: store.matchId, center: store.center, settings: store.settings,
    totalSec: store.totalSec, secLeft: store.secLeft, nextCoinSec: store.nextCoinSec,
    zonePhase: store.zonePhase, nextZoneShiftSec: store.nextZoneShiftSec, zones: store.zones,
    designatedCellId: store.designatedCellId, vaults: store.vaults, coins: store.coins, gate: store.gate, players: store.players
  });
}

function restoreMatchFromSnapshot(roomCode, snap) {
  store.roomCode = roomCode;
  store.matchId = snap.matchId;
  store.center = snap.center;
  store.settings = sanitizeSettings(snap.settings);
  store.totalSec = snap.totalSec || store.settings.durationMins * 60;
  store.secLeft = snap.secLeft ?? store.totalSec;
  store.nextCoinSec = snap.nextCoinSec ?? APP_CONFIG.COIN_INTERVAL_SEC;
  store.zonePhase = snap.zonePhase || 0;
  store.nextZoneShiftSec = snap.nextZoneShiftSec || 90;
  store.zones = snap.zones || [];
  store.grid = buildTacticalGrid(store.center, store.settings.arenaRadiusM, 6);
  store.designatedCellId = snap.designatedCellId || null;
  store.vaults = snap.vaults || [];
  store.coins = snap.coins || [];
  store.gate = snap.gate || null;
  store.players = snap.players || [];

  setScreen('gameScreen');
  requestWakeLock();
  startGpsWatchdogLoop();
  connectLobbyChannel(roomCode);
  startActiveGameplay();
  broadcastGameEvent({ type: 'match_resync_req', id: myMatchId(), matchId: store.matchId });
  showInteractivePopup({ title: 'Exam Session Restored', message: 'Reconnected to live COTE Grid after refresh.', icon: '🔄', variant: 'volt' });
}

function beginSynchronizedCountdown(payload) {
  if (store.matchId === payload.matchId) return;
  if (store.lobbySyncHandle) { clearInterval(store.lobbySyncHandle); store.lobbySyncHandle = null; }
  if (store.lobbyWatchId && navigator.geolocation) {
    navigator.geolocation.clearWatch(store.lobbyWatchId);
    store.lobbyWatchId = null;
  }

  resetMatchRuntime();
  store.matchId = payload.matchId;
  store.center = payload.center;
  store.settings = sanitizeSettings(payload.settings);
  store.grid = buildTacticalGrid(store.center, store.settings.arenaRadiusM, 6);
  store.designatedCellId = payload.designatedCellId || pickDesignatedGridCell(store.grid, 0)?.id || null;
  store.vaults = payload.vaults || [];
  store.zones = payload.zones || [];
  store.coins = payload.coins || [];
  store.lootCrates = payload.lootCrates || [];
  store.safeZoneRadiusM = payload.safeZoneRadiusM || store.settings.arenaRadiusM;
  store.players = payload.players;
  store.totalSec = store.settings.durationMins * 60;
  store.secLeft = store.totalSec;
  store.nextCoinSec = APP_CONFIG.COIN_INTERVAL_SEC;
  store.prepLeft = payload.prepLeft ?? 30;

  persistMatchToCookies();
  setScreen('gameScreen');
  requestWakeLock();
  vibrate([100, 50, 100]);

  if (store.prepLeft <= 0) {
    finishCountdownAndStart(true);
    return;
  }

  if (store.prepHandle) clearInterval(store.prepHandle);
  store.prepHandle = setInterval(() => {
    store.prepLeft--;
    if (store.prepLeft <= 5 && store.prepLeft > 0) sfx.tick();

    if (store.isHost && store.prepLeft > 0 && store.prepLeft % 2 === 0) {
      broadcastGameEvent({
        type: 'countdown_tick', id: myMatchId(), matchId: store.matchId, prepLeft: store.prepLeft
      });
    }
    notifyStore();
    if (store.prepLeft <= 0) finishCountdownAndStart(false);
  }, 1000);
}

export function finishCountdownAndStart(wasSkipped = false) {
  if (store.prepHandle) { clearInterval(store.prepHandle); store.prepHandle = null; }
  store.prepLeft = 0;
  vibrate([120, 40, 120]);
  showInteractivePopup({
    title: wasSkipped ? 'Timer Skipped — Exam Live!' : 'Special Exam Live!',
    message: store.players.some((p) => p.role === 'mastermind') ? 'Beware: A hidden Mastermind is manipulating the grid!' : 'Track the COTE Grid & Designated Spots.',
    icon: '🔥', variant: 'volt', sound: 'vault'
  });
  startActiveGameplay();
  notifyStore();
}

export function skipCountdownTimer() {
  if (!(store.isHost || store.user?.isAdmin) || !store.settings.allowSkipTimer) return;
  broadcastGameEvent({ type: 'countdown_skip', id: myMatchId(), matchId: store.matchId });
  setTimeout(() => broadcastGameEvent({ type: 'countdown_skip', id: myMatchId(), matchId: store.matchId }), 350);
  finishCountdownAndStart(true);
}

export function setManualAimHeading(deg) {
  store.useDeviceCompass = false;
  store.aimHeadingDeg = ((Math.round(deg) % 360) + 360) % 360;
  renderMap();
  notifyStore();
}

export function toggleDeviceCompassAim() {
  store.useDeviceCompass = !store.useDeviceCompass;
  notifyStore();
}

function startCompassListener() {
  if (typeof window === 'undefined') return;
  const handler = (ev) => {
    if (!store.useDeviceCompass || store.settings.gameMode !== 'pubg_royale') return;
    let heading = null;
    if (typeof ev.webkitCompassHeading === 'number') {
      heading = ev.webkitCompassHeading;
    } else if (typeof ev.alpha === 'number' && ev.absolute) {
      heading = (360 - ev.alpha) % 360;
    }
    if (heading !== null && Number.isFinite(heading)) {
      const rounded = Math.round(heading);
      if (Math.abs(rounded - store.aimHeadingDeg) >= 2) {
        store.aimHeadingDeg = rounded;
        renderMap();
        notifyStore();
      }
    }
  };
  window.addEventListener('deviceorientation', handler, true);
  return () => window.removeEventListener('deviceorientation', handler, true);
}

let stopCompassFn = null;

function startActiveGameplay() {
  startLiveGpsWatch();
  if (stopCompassFn) stopCompassFn();
  stopCompassFn = startCompassListener();
  if (store.tickHandle) clearInterval(store.tickHandle);
  store.tickHandle = setInterval(gameTick, 1000);
  if (store.botHandle) clearInterval(store.botHandle);
  if (store.settings.gameMode === 'solo_drill') {
    store.botHandle = setInterval(stepDrillBotShade, 2000);
  }
  renderMap();
  notifyStore();
}

function stepDrillBotShade() {
  const bot = store.players.find((p) => p.isBot);
  const me = store.players.find((p) => p.id === myMatchId());
  if (!bot || !me || me.role === 'captured' || me.role === 'escaped') return;
  const brg = bearingDeg(bot.pos, me.pos);
  const rad = (brg * Math.PI) / 180;
  const stepM = me.lightOn ? 4.2 : 1.5;
  bot.pos = offsetLatLng(bot.pos, Math.sin(rad) * stepM, Math.cos(rad) * stepM);
  bot.heading = brg;
  if (haversineM(bot.pos, me.pos) <= 9 && me.role !== 'shade') {
    applyCaptureEvent({ players: store.players, coins: store.coins, killerId: bot.id, victimId: me.id, captureRule: 'eliminate' });
    triggerFinish('CAPTURED');
  }
  renderMap();
  notifyStore();
}

function startLiveGpsWatch(highAccuracy = true) {
  if (store.watchId && navigator.geolocation) {
    navigator.geolocation.clearWatch(store.watchId);
    store.watchId = null;
  }
  if (!navigator.geolocation) {
    gpsWatchdog.reportLost(Date.now(), 'Geolocation unsupported');
    return;
  }

  store.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (gpsWatchdog.reportAlive()) {
        store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
        showInteractivePopup({ title: 'GPS Restored!', message: 'Tracking resumed.', icon: '✅', variant: 'volt' });
      }
      const fix = gpsFilter.ingest({
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy, heading: pos.coords.heading, speed: pos.coords.speed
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
        store.toastText = 'Speed limit exceeded — actions temporarily locked.';
      }
      onMyGpsUpdate(fix.pos);
    },
    (err) => {
      if (err?.code === 3) {
        if (highAccuracy) startLiveGpsWatch(false);
        return;
      }
      gpsWatchdog.reportLost(Date.now(), err?.code === 1 ? 'Location permission denied' : 'Location is OFF');
      store.gpsWatchdogState = gpsWatchdog.evaluate(Date.now());
      store.toastText = 'GPS signal lost — turn Location ON!';
      notifyStore();
    },
    { enableHighAccuracy: highAccuracy, maximumAge: 10000, timeout: 15000 }
  );
}

function onMyGpsUpdate(newPos) {
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me || me.role === 'overwatch' || me.role === 'captured' || me.role === 'escaped') return;

  me.pos = newPos;
  me.accuracy = store.myGps.accuracy;
  me.heading = store.myGps.heading;
  if (store.followGps) mapEngine.focusOn(newPos);

  const accurateEnough = store.myGps.calibrated || (store.myGps.accuracy <= (store.settings.maxAllowedAccuracyM || 45));

  if (store.settings.gameMode === 'pubg_royale') {
    const lIdx = store.lootCrates.findIndex((lc) => haversineM(me.pos, lc.pos) <= APP_CONFIG.PICKUP_RADIUS_M + 4);
    if (lIdx !== -1 && accurateEnough && !store.tamperFlag) {
      const crate = store.lootCrates.splice(lIdx, 1)[0];
      if (crate.kind === 'sniper' || crate.kind === 'smg') {
        me.weaponId = crate.kind;
        me.ammo = WEAPONS[crate.kind].magSize;
        showInteractivePopup({ title: `EQUIPPED ${WEAPONS[crate.kind].name}`, message: `Range ${WEAPONS[crate.kind].rangeM}m`, icon: '🎯', variant: 'volt', sound: 'vault' });
      } else if (crate.kind === 'armor') {
        me.armor = Math.min(100, (me.armor || 0) + 50);
        showInteractivePopup({ title: 'ARMOR +50 EQUIPPED', message: `Armor: ${me.armor}`, icon: '🛡️', variant: 'volt', sound: 'coin' });
      } else {
        me.medkits = (me.medkits || 0) + 1;
        showInteractivePopup({ title: 'MEDKIT PICKED UP', message: `Medkits: ${me.medkits}`, icon: '➕', variant: 'volt', sound: 'coin' });
      }
      broadcastGameEvent({ type: 'ck_loot_taken', id: myMatchId(), lootId: crate.id });
    }
  } else if (store.settings.gameMode === 'coin_keep') {
    const lIdx = store.lootCrates.findIndex((lc) => haversineM(me.pos, lc.pos) <= APP_CONFIG.PICKUP_RADIUS_M + 4);
    if (lIdx !== -1 && accurateEnough && !store.tamperFlag) {
      const takenLoot = store.lootCrates.splice(lIdx, 1)[0];
      const rolled = rollRandomLootAbility(me, store.settings.maxSelfHideUses || 3);
      vibrate([80, 40, 80]);
      showInteractivePopup({
        title: `LOOT: ${rolled.ability.label}`,
        message: rolled.ability.desc,
        icon: '🎁', variant: 'volt', sound: 'vault'
      });
      broadcastGameEvent({ type: 'ck_loot_taken', id: myMatchId(), lootId: takenLoot.id });
      persistMatchToCookies();
    }
  } else if (me.role !== 'shade' && store.settings.gameMode !== 'cote_y3v3' && accurateEnough && !store.tamperFlag) {
    const pickupRad = APP_CONFIG.PICKUP_RADIUS_M + (store.settings.gpsMode === 'tolerant' ? 6 : 0);
    const cIdx = store.coins.findIndex((c) => haversineM(me.pos, c.pos) <= pickupRad);
    if (cIdx !== -1) {
      const taken = store.coins.splice(cIdx, 1)[0];
      me.pocket++;
      vibrate([60, 40, 60]);
      store.toastText = `Grabbed Coin! Pocket = ${me.pocket} — Deposit at Vault A or B!`;
      showInteractivePopup({ title: 'Coin Collected!', message: `Pocket: ${me.pocket} — Sprint to Vault A or B`, icon: '🪙', variant: 'volt', sound: 'coin' });
      broadcastGameEvent({ type: 'coin_taken', id: myMatchId(), coinId: taken.id, pocket: me.pocket });
      persistMatchToCookies();
    }
  }

  if (store.gate && (me.role === 'vanguard' || (store.gate.lastHope && me.role === 'runner'))) {
    if (haversineM(me.pos, store.gate.pos) <= APP_CONFIG.GATE_RADIUS_M) {
      me.role = 'escaped';
      broadcastGameEvent({ type: 'player_escaped', id: myMatchId(), name: me.name });
      persistMatchToCookies();
      triggerFinish('ESCAPED');
      return;
    }
  }

  const now = Date.now();
  if (now - lastPosBroadcastAt >= APP_CONFIG.POS_BROADCAST_MS) {
    lastPosBroadcastAt = now;
    broadcastGameEvent({
      type: 'pos', id: myMatchId(), pos: me.pos,
      accuracy: Math.round(me.accuracy || 10), heading: Math.round(me.heading || 0),
      pocket: me.pocket, vaulted: me.vaulted, lightOn: me.lightOn,
      role: me.role, stateSeq: me.stateSeq || 0
    });
  }

  renderMap();
  notifyStore();
}

// ============================================================================
// MASTERMIND INTERACTIVE ABILITIES (Unlocked for 4+ Players!)
// ============================================================================

export function mastermindDeployDecoy(cell) {
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me || me.role !== 'mastermind' || store.decoyCd > 0 || !cell) return;
  store.decoyCd = 18;
  const decoy = { id: Date.now(), cellId: cell.id, pos: cell.center, ttl: 18 };
  store.decoys.push(decoy);
  broadcastGameEvent({ type: 'mm_decoy', id: myMatchId(), decoy });
  showInteractivePopup({ title: `Decoy Planted at ${cell.id}!`, message: 'Rivals see a false signal on their grid.', icon: '🎭', variant: 'volt', sound: 'sonar' });
  store.activeModal = null;
  renderMap();
  notifyStore();
}

export function mastermindTriggerScan() {
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me || me.role !== 'mastermind' || store.scanCd > 0) return;
  store.scanCd = 22;
  store.mastermindScanUntilTs = Date.now() + 8000;
  sfx.sonar();
  showInteractivePopup({ title: 'Mastermind Intel Active (8s)!', message: 'All hidden roles & grid cells revealed.', icon: '👁️', variant: 'volt' });
  renderMap();
  notifyStore();
}

export function mastermindTriggerJam() {
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me || me.role !== 'mastermind' || store.jamCd > 0) return;
  store.jamCd = 28;
  broadcastGameEvent({ type: 'mm_jam', id: myMatchId(), durationMs: 10000 });
  showInteractivePopup({ title: 'Grid Radar Jammed!', message: 'Rivals’ route lines disabled for 10s.', icon: '⚡', variant: 'crimson', sound: 'alert' });
  store.activeModal = null;
  notifyStore();
}

// ============================================================================
// GAME ACTIONS & REALTIME REDUCERS
// ============================================================================

export function handleMapClick(clickedPos) {
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me) return;
  if (me.role === 'overwatch') {
    store.owPing = { pos: clickedPos, ttl: 10 };
    broadcastGameEvent({ type: 'ow_ping', id: myMatchId(), pos: clickedPos });
    store.toastText = 'Overwatch beacon dropped!';
    renderMap();
    notifyStore();
  } else if (me.role === 'mastermind' && store.grid && store.decoyCd <= 0) {
    const cell = getGridCellForPos(clickedPos, store.grid);
    if (cell) mastermindDeployDecoy(cell);
  }
}

export function performGameAction(slotIdx) {
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me) return;

  if (store.settings.gameMode === 'pubg_royale') {
    const now = Date.now();
    const weapon = WEAPONS[me.weaponId || 'carbine'] || WEAPONS.carbine;
    if (slotIdx === 0) {
      // Real-Time Directional Long-Range Shot (NO click-on-person!)
      if (now - store.lastShotAt < weapon.cooldownMs) return;
      if ((me.ammo || 0) <= 0) {
        me.ammo = weapon.magSize;
        store.toastText = `Reloaded ${weapon.name}!`;
        sfx.click();
        notifyStore();
        return;
      }
      store.lastShotAt = now;
      me.ammo -= 1;
      mapEngine.flashTracer(me.pos, store.aimHeadingDeg, weapon.rangeM);
      sfx.alert();
      const res = resolveBallisticShot({
        shooter: me,
        players: store.players,
        aimHeadingDeg: store.aimHeadingDeg,
        weapon,
        now
      });
      broadcastGameEvent({
        type: 'pubg_shot',
        id: myMatchId(),
        origin: me.pos,
        aimHeadingDeg: store.aimHeadingDeg,
        rangeM: weapon.rangeM,
        hit: res.hit,
        targetId: res.target?.id || null,
        damage: res.damage || 0,
        eliminated: Boolean(res.eliminated),
        shooterBearing: res.shooterBearingFromTarget || 0
      });
      if (res.hit) {
        vibrate([70, 30, 70]);
        showInteractivePopup({
          title: res.eliminated ? `ELIMINATED ${res.target.name}!` : `HIT ${res.target.name} (-${res.damage} HP)`,
          message: `${res.distM}m · Error ${res.angleErrDeg}°`,
          icon: '🎯', variant: 'volt', sound: 'capture'
        });
        if (store.players.filter((p) => p.role !== 'captured' && (p.hp ?? 100) > 0).length <= 1) {
          triggerFinish('ESCAPED');
        }
      } else {
        store.toastText = `Shot missed along ${store.aimHeadingDeg}° (${weapon.rangeM}m). Muzzle flash exposed!`;
      }
      renderMap(); notifyStore();
    } else if (slotIdx === 1) {
      // Tactical Radar Pulse (6s)
      if (store.sonarCd > 0) return;
      store.sonarCd = 16;
      sfx.sonar();
      mapEngine.pulseSonar(me.pos, 110);
      store.radarRevealUntilTs = now + 4000;
      showInteractivePopup({ title: 'TACTICAL SCAN (4s)', message: 'Nearby signatures swept.', icon: '📡', variant: 'volt' });
      renderMap(); notifyStore();
    } else if (slotIdx === 2) {
      // Use Medkit (+45 HP) or Reload
      if ((me.medkits || 0) > 0 && (me.hp ?? 100) < 100) {
        me.medkits -= 1;
        me.hp = Math.min(100, (me.hp ?? 100) + 45);
        sfx.vault();
        showInteractivePopup({ title: 'MEDKIT APPLIED', message: `HP restored to ${me.hp}`, icon: '➕', variant: 'volt' });
      } else {
        me.ammo = weapon.magSize;
        sfx.click();
        store.toastText = `Reloaded ${weapon.name} (${me.ammo} rounds)`;
      }
      notifyStore();
    }
    return;
  }

  if (store.settings.gameMode === 'cote_y3v3') {
    if (slotIdx === 0) {
      store.lightOn = !store.lightOn; me.lightOn = store.lightOn; sfx.click();
      broadcastGameEvent({ type: 'pos', id: myMatchId(), pos: me.pos, pocket: 0, vaulted: 0, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0 });
      renderMap(); notifyStore();
    } else if (slotIdx === 1) {
      const enemy = store.players.find((p) =>
        p.id !== me.id && p.team !== me.team && p.role !== 'captured' && haversineM(me.pos, p.pos) <= 16
      );
      if (!enemy) return;
      const res = applyExamElimination({ players: store.players, scores: store.teamScores, attackerId: me.id, victimId: enemy.id });
      if (!res.ok) {
        if (res.reason === 'vip_guarded') {
          showInteractivePopup({ title: 'VIP GUARDED!', message: 'Eliminate their Guard within 20m first!', icon: '🛡️', variant: 'crimson', sound: 'alert' });
        }
        return;
      }
      broadcastGameEvent({ type: 'y3_tag', id: myMatchId(), victimId: enemy.id, scores: store.teamScores });
      showInteractivePopup({ title: `TAGGED ${enemy.name} (+${res.pts} PTS)`, message: res.wasVip ? 'VIP LEADER ELIMINATED!' : `Team ${me.team}: ${store.teamScores[me.team]} pts`, icon: '🎯', variant: 'volt', sound: 'capture' });
      renderMap(); notifyStore();
    } else if (slotIdx === 2) {
      if (me.role === 'commander') {
        // Commander links directly to VIP and sends Tactical Spot Order
        const myVip = store.players.find((p) => p.team === me.team && p.isVip && p.role !== 'captured');
        const msgText = store.designatedCellId
          ? `COMMANDER ORDER: Move to Spot ${store.designatedCellId}!${myVip ? ` (VIP ${myVip.name})` : ''}`
          : 'COMMANDER ORDER: Regroup with VIP!';
        broadcastGameEvent({ type: 'y3_order', id: myMatchId(), team: me.team, senderName: me.name, msg: msgText, pos: me.pos });
        showInteractivePopup({ title: 'ORDER SENT TO VIP & SQUAD', message: msgText, icon: '📡', variant: 'volt', sound: 'sonar' });
      } else {
        if (store.sonarCd > 0) return;
        store.sonarCd = 15;
        sfx.sonar();
        mapEngine.pulseSonar(me.pos, 95);
        store.radarRevealUntilTs = Date.now() + 5000;
        renderMap(); notifyStore();
      }
    }
    return;
  }

  if (store.settings.gameMode === 'coin_keep') {
    const now = Date.now();
    if (slotIdx === 0) {
      const res = activateSelfGpsHide(me, now, { durationSec: 30, cooldownSec: store.settings.selfHideCooldownSec || 45 });
      if (!res.ok) {
        store.toastText = res.reason === 'no_uses_left' ? 'No Self GPS Hide uses left!' : 'GPS Hide on cooldown!';
        notifyStore();
        return;
      }
      sfx.click();
      broadcastGameEvent({ type: 'ck_self_hide', id: myMatchId(), hiddenUntil: res.hiddenUntil });
      showInteractivePopup({ title: 'GPS Hidden (30s)!', message: `Remaining uses: ${res.usesLeft}/${store.settings.maxSelfHideUses}`, icon: '🌑', variant: 'volt' });
      renderMap(); notifyStore();
    } else if (slotIdx === 1) {
      const boost = now < store.stealBoostUntilTs ? 10 : 0;
      const rad = APP_CONFIG.STEAL_RADIUS_M + boost + (store.settings.gpsMode === 'tolerant' ? 8 : 2);
      const target = findNearestCoinHolder(me, store.players, rad);
      if (!target || store.tamperFlag) return;
      const res = applyCoinKeepSteal({ players: store.players, thiefId: myMatchId(), victimId: target.player.id, now });
      if (!res.ok) return;
      broadcastGameEvent({ type: 'ck_steal', id: myMatchId(), victimId: target.player.id, ts: now });
      vibrate([80, 40, 80]);
      showInteractivePopup({ title: `STOLE COIN FROM ${target.player.name}!`, message: 'Hold it until the timer ends to win!', icon: '🪙', variant: 'volt', sound: 'coin' });
      persistMatchToCookies(); renderMap(); notifyStore();
    } else if (slotIdx === 2) {
      if ((me.globalShutdownCharges || 0) > 0) {
        const res = activateGlobalGpsShutdown(me, now, 30);
        if (res.ok) {
          store.globalShutdownUntilTs = res.shutdownUntil;
          store.globalShutdownBy = me.name;
          broadcastGameEvent({ type: 'ck_global_shutdown', id: myMatchId(), name: me.name, untilTs: res.shutdownUntil });
          showInteractivePopup({ title: 'GLOBAL GPS BLACKOUT (30s)!', message: 'Everyone’s GPS radar is disabled!', icon: '📡', variant: 'crimson', sound: 'alert' });
          renderMap(); notifyStore();
        }
      } else if ((me.radarRevealCharges || 0) > 0) {
        me.radarRevealCharges -= 1;
        store.radarRevealUntilTs = now + 12000;
        sfx.sonar();
        showInteractivePopup({ title: 'DEEP RADAR REVEAL (12s)!', message: 'All hidden Coin Holders exposed on your map!', icon: '👁️', variant: 'volt' });
        renderMap(); notifyStore();
      } else if ((me.stealBoostCharges || 0) > 0) {
        me.stealBoostCharges -= 1;
        store.stealBoostUntilTs = now + 25000;
        sfx.vault();
        showInteractivePopup({ title: 'LONG-REACH STEAL (+10m)!', message: 'Steal radius boosted for 25s!', icon: '⚡', variant: 'volt' });
        notifyStore();
      }
    }
    return;
  }

  if (me.role === 'overwatch') {
    if (slotIdx === 0) store.toastText = 'Tap anywhere on the 2.5D grid to drop a beacon!';
    if (slotIdx === 1) { broadcastGameEvent({ type: 'ow_msg', id: myMatchId(), msg: '⚠️ Shade nearby!' }); store.toastText = 'Sent Shade warning!'; }
    if (slotIdx === 2) { broadcastGameEvent({ type: 'ow_msg', id: myMatchId(), msg: '🪙 Coin spotted ahead!' }); store.toastText = 'Sent Coin alert!'; }
    notifyStore();
    return;
  }

  if (me.role === 'shade') {
    if (slotIdx === 0) {
      const capTarget = findNearestCaptureTarget(me, store.players, APP_CONFIG.CAPTURE_RADIUS_M, store.settings.gpsMode);
      if (!capTarget) return;
      const victim = capTarget.player;
      const res = applyCaptureEvent({ players: store.players, coins: store.coins, killerId: myMatchId(), victimId: victim.id, captureRule: store.settings.captureRule });
      if (!res.ok) return;
      broadcastGameEvent({ type: 'capture', id: myMatchId(), victimId: victim.id, droppedCoins: res.droppedCoins });
      vibrate([80, 40, 80]);
      showInteractivePopup({ title: `Captured ${victim.name}!`, message: res.droppedCoins.length ? `${res.droppedCoins.length} Coin(s) dropped!` : 'Target eliminated.', icon: '💀', variant: 'crimson', sound: 'capture' });
      renderMap(); notifyStore();
    } else if (slotIdx === 1 && store.sonarCd <= 0) {
      store.sonarCd = 12;
      sfx.sonar();
      mapEngine.pulseSonar(me.pos, 100);
      store.toastText = 'Sonar Echo pulsed!';
      notifyStore();
    } else if (slotIdx === 2) {
      store.toastText = 'Hidden Runners are invisible unless carrying Pocket Coins!';
      notifyStore();
    }
    return;
  }

  if (me.role === 'mastermind') {
    if (slotIdx === 0) {
      store.lightOn = !store.lightOn; me.lightOn = store.lightOn; sfx.click();
      broadcastGameEvent({ type: 'pos', id: myMatchId(), pos: me.pos, pocket: me.pocket, vaulted: me.vaulted, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0 });
      renderMap(); notifyStore();
    } else if (slotIdx === 1) {
      setModal('mastermind');
    } else if (slotIdx === 2) {
      const nearVault = store.vaults.find((v) => haversineM(me.pos, v.pos) <= APP_CONFIG.VAULT_RADIUS_M);
      if (me.pocket > 0 && nearVault && !store.tamperFlag) {
        const res = applyDepositEvent({ player: me, targetVaultCoins: APP_CONFIG.VANGUARD_COINS });
        if (res.ok) {
          vibrate(90);
          showInteractivePopup({ title: res.promoted ? 'VANGUARD UNLOCKED!' : 'Coins Banked!', message: `Safe Vault: ${me.vaulted}/3`, icon: '🛡️', variant: 'volt', sound: 'vault' });
          broadcastGameEvent({ type: 'pos', id: myMatchId(), pos: me.pos, pocket: me.pocket, vaulted: me.vaulted, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0 });
          persistMatchToCookies(); renderMap(); notifyStore();
        }
      } else {
        mastermindTriggerScan();
      }
    }
    return;
  }

  // Standard Runner / Vanguard actions
  if (slotIdx === 0) {
    store.lightOn = !store.lightOn; me.lightOn = store.lightOn; sfx.click();
    broadcastGameEvent({ type: 'pos', id: myMatchId(), pos: me.pos, pocket: me.pocket, vaulted: me.vaulted, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0 });
    renderMap(); notifyStore();
  } else if (slotIdx === 1) {
    const stealTarget = findNearestStealTarget(me, store.players, APP_CONFIG.STEAL_RADIUS_M, store.settings.gpsMode);
    if (!stealTarget || store.tamperFlag) return;
    const victim = stealTarget.player;
    const res = applyStealEvent({ players: store.players, thiefId: myMatchId(), victimId: victim.id });
    if (!res.ok) return;
    broadcastGameEvent({ type: 'steal', id: myMatchId(), victimId: victim.id });
    vibrate([80, 40, 80]);
    showInteractivePopup({ title: 'Heist Success!', message: `Stole 1 Coin from ${victim.name}!`, icon: '⚡', variant: 'volt', sound: 'coin' });
    persistMatchToCookies(); renderMap(); notifyStore();
  } else if (slotIdx === 2) {
    const nearVault = store.vaults.find((v) => haversineM(me.pos, v.pos) <= APP_CONFIG.VAULT_RADIUS_M);
    if (!me.pocket || !nearVault || store.tamperFlag) return;
    const res = applyDepositEvent({ player: me, targetVaultCoins: APP_CONFIG.VANGUARD_COINS });
    if (!res.ok) return;
    vibrate(90);
    showInteractivePopup({
      title: res.promoted ? 'VANGUARD UNLOCKED!' : 'Coins Banked!',
      message: res.promoted ? '3/3 Secured! Reach a 30s Exit Gate!' : `Safe Vault: ${me.vaulted}/3`,
      icon: '🛡️', variant: 'volt', sound: 'vault'
    });
    broadcastGameEvent({ type: 'pos', id: myMatchId(), pos: me.pos, pocket: me.pocket, vaulted: me.vaulted, lightOn: me.lightOn, role: me.role, stateSeq: me.stateSeq || 0 });
    persistMatchToCookies(); renderMap(); notifyStore();
  }
}

function handleRemoteEvent(payload) {
  if (!payload) return;
  if (payload.senderClientId && payload.senderClientId === store.clientId) return;
  if (!payload.senderClientId && payload.id === myMatchId()) return;

  if (payload.type === 'lobby_sync_req' && store.isHost) {
    broadcastGameEvent({ type: 'lobby_sync', id: myMatchId(), settings: store.settings, chat: store.lobbyChat.slice(-20) });
  } else if (payload.type === 'lobby_sync') {
    store.settings = sanitizeSettings(payload.settings);
    if (Array.isArray(payload.chat)) for (const m of payload.chat) appendChatMessage(store.lobbyChat, m);
    notifyStore();
  } else if (payload.type === 'match_resync_req' && store.isHost && store.matchId === payload.matchId) {
    broadcastGameEvent(buildStateSyncPayload());
  } else if (payload.type === 'lobby_chat') {
    if (appendChatMessage(store.lobbyChat, payload.msg)) { sfx.chat(); notifyStore(); }
  } else if (payload.type === 'game_chat') {
    if (appendChatMessage(store.gameChat, payload.msg)) {
      if (!store.chatOpen) {
        store.unreadGameChat++;
        showInteractivePopup({
          title: payload.msg.senderName, message: payload.msg.text, icon: '💬',
          variant: payload.msg.role === 'overwatch' ? 'volt' : 'info',
          actionLabel: 'CHAT', onAction: () => { store.chatOpen = true; store.unreadGameChat = 0; notifyStore(); }, sound: 'chat'
        });
      }
      notifyStore();
    }
  } else if (payload.type === 'countdown_start') {
    beginSynchronizedCountdown(payload);
  } else if (payload.type === 'countdown_tick') {
    if (store.matchId === payload.matchId && Number.isFinite(payload.prepLeft)) {
      store.prepLeft = payload.prepLeft;
      if (store.prepLeft <= 0 && store.prepHandle) finishCountdownAndStart(false);
      else notifyStore();
    }
  } else if (payload.type === 'countdown_skip') {
    if (store.matchId === payload.matchId && store.prepLeft > 0) finishCountdownAndStart(true);
  } else if (payload.type === 'zone_sync') {
    store.zones = payload.zones || [];
    store.zonePhase = payload.zonePhase ?? store.zonePhase;
    if (payload.designatedCellId) store.designatedCellId = payload.designatedCellId;
    showInteractivePopup({ title: 'Exam Grid Shifted!', message: 'New Designated Spot & Zone states active.', icon: '🗺️', variant: 'volt', sound: 'sonar' });
    renderMap(); notifyStore();
  } else if (payload.type === 'y3_order') {
    const me = store.players.find((p) => p.id === myMatchId());
    if (me && me.team === payload.team) {
      store.toastText = payload.msg;
      showInteractivePopup({ title: `COMMANDER ${payload.senderName}`, message: payload.msg, icon: '📡', variant: 'volt', sound: 'sonar' });
      notifyStore();
    }
  } else if (payload.type === 'mm_decoy') {
    if (payload.decoy) {
      store.decoys.push(payload.decoy);
      showInteractivePopup({ title: `Signal at Grid ${payload.decoy.cellId}!`, message: 'Unverified Coin/Agent signature detected.', icon: '🎭', variant: 'info' });
      renderMap(); notifyStore();
    }
  } else if (payload.type === 'mm_jam') {
    store.jamUntilTs = Date.now() + (payload.durationMs || 10000);
    showInteractivePopup({ title: 'RADAR JAMMED!', message: 'Mastermind scrambled navigation lines for 10s!', icon: '⚡', variant: 'crimson', sound: 'alert' });
    renderMap(); notifyStore();
  } else if (payload.type === 'pubg_shot') {
    const shooter = store.players.find((p) => p.id === payload.id);
    if (shooter) shooter.muzzleFlashUntil = Date.now() + 4000;
    if (payload.origin) mapEngine.flashTracer(payload.origin, payload.aimHeadingDeg, payload.rangeM || 85);
    if (payload.hit && payload.targetId === myMatchId()) {
      const me = store.players.find((p) => p.id === myMatchId());
      if (me) {
        let rem = payload.damage || 30;
        if ((me.armor || 0) > 0) {
          const abs = Math.min(me.armor, Math.ceil(rem * 0.55));
          me.armor -= abs;
          rem -= abs;
        }
        me.hp = Math.max(0, (me.hp ?? 100) - rem);
        vibrate([120, 60, 120]);
        if (me.hp <= 0) {
          me.role = 'captured';
          triggerFinish('CAPTURED');
        } else {
          showInteractivePopup({
            title: `TAKING FIRE (-${payload.damage} DMG)`,
            message: `Shot from ${compassDirection(payload.shooterBearing || 0)} (${payload.shooterBearing || 0}°)! HP: ${me.hp}`,
            icon: '⚠️', variant: 'crimson', sound: 'alert'
          });
        }
      }
    } else if (payload.hit && payload.eliminated) {
      const v = store.players.find((p) => p.id === payload.targetId);
      if (v) { v.hp = 0; v.role = 'captured'; }
      const alive = store.players.filter((p) => p.role !== 'captured' && (p.hp ?? 100) > 0);
      if (alive.length === 1 && alive[0].id === myMatchId()) triggerFinish('ESCAPED');
    }
    renderMap(); notifyStore();
  } else if (payload.type === 'pubg_shrink') {
    store.safeZoneRadiusM = payload.safeZoneRadiusM;
    showInteractivePopup({ title: 'BLUE ZONE SHRINKING', message: `Safe radius now ${payload.safeZoneRadiusM}m`, icon: '⚠️', variant: 'crimson', sound: 'alert' });
    renderMap(); notifyStore();
  } else if (payload.type === 'y3_tag') {
    if (payload.scores) store.teamScores = payload.scores;
    const victim = store.players.find((p) => p.id === payload.victimId);
    if (victim) victim.role = 'captured';
    if (payload.victimId === myMatchId()) {
      triggerFinish('CAPTURED');
    } else if (victim) {
      showInteractivePopup({ title: `${victim.name} Tagged!`, message: `Class A ${store.teamScores.A} · Class B ${store.teamScores.B}`, icon: '🎯', variant: 'info', sound: 'capture' });
    }
    renderMap(); notifyStore();
  } else if (payload.type === 'y3_spot') {
    if (payload.scores) store.teamScores = payload.scores;
    if (payload.designatedCellId) store.designatedCellId = payload.designatedCellId;
    showInteractivePopup({ title: `CLASS ${payload.team} CAPTURED SPOT!`, message: `+50 PTS! Next Spot: ${payload.designatedCellId}`, icon: '🏁', variant: 'volt', sound: 'vault' });
    renderMap(); notifyStore();
  } else if (payload.type === 'ck_steal') {
    const res = applyCoinKeepSteal({ players: store.players, thiefId: payload.id, victimId: payload.victimId, now: payload.ts || Date.now() });
    if (res.ok) {
      if (payload.victimId === myMatchId()) {
        vibrate([120, 50, 120]);
        showInteractivePopup({ title: 'YOUR COIN WAS STOLEN!', message: `${res.thief.name} took the Coin — chase them!`, icon: '⚡', variant: 'crimson', sound: 'alert' });
      } else {
        showInteractivePopup({ title: `${res.thief.name} stole a Coin!`, message: `${res.victim.name} lost the Coin.`, icon: '🪙', variant: 'info' });
      }
    }
    renderMap(); notifyStore();
  } else if (payload.type === 'ck_self_hide') {
    const target = store.players.find((p) => p.id === payload.id);
    if (target) target.gpsHiddenUntil = payload.hiddenUntil;
    renderMap(); notifyStore();
  } else if (payload.type === 'ck_global_shutdown') {
    store.globalShutdownUntilTs = payload.untilTs;
    store.globalShutdownBy = payload.name || 'Someone';
    vibrate([140, 50, 140]);
    showInteractivePopup({ title: 'GLOBAL GPS SHUTDOWN (30s)!', message: `${store.globalShutdownBy} blacked out all GPS tracking!`, icon: '📡', variant: 'crimson', sound: 'alert' });
    renderMap(); notifyStore();
  } else if (payload.type === 'ck_loot_spawn') {
    if (payload.loot && !store.lootCrates.some((l) => l.id === payload.loot.id)) {
      store.lootCrates.push(payload.loot);
      showInteractivePopup({ title: 'MYSTERY LOOT DROPPED!', message: 'Grab the crate for a random GPS/Steal ability!', icon: '📦', variant: 'volt', actionLabel: 'FOCUS', onAction: () => mapEngine.focusOn(payload.loot.pos), sound: 'coin' });
      renderMap(); notifyStore();
    }
  } else if (payload.type === 'ck_loot_taken') {
    store.lootCrates = store.lootCrates.filter((l) => l.id !== payload.lootId);
    renderMap(); notifyStore();
  } else if (payload.type === 'state_sync' && !store.isHost) {
    if ((!store.matchId || store.screen !== 'gameScreen') && Array.isArray(payload.players) && payload.players.length > 0 && payload.center) {
      beginSynchronizedCountdown({
        ...payload,
        prepLeft: payload.prepLeft ?? 0
      });
    }
    if (payload.prepLeft === 0 && store.prepLeft > 0) {
      finishCountdownAndStart(true);
    }
    store.secLeft = payload.secLeft;
    store.nextCoinSec = payload.nextCoinSec;
    if (payload.nextLootSec !== undefined) store.nextLootSec = payload.nextLootSec;
    if (Array.isArray(payload.zones)) store.zones = payload.zones;
    if (payload.designatedCellId) store.designatedCellId = payload.designatedCellId;
    if (payload.teamScores) store.teamScores = payload.teamScores;
    if (payload.safeZoneRadiusM) store.safeZoneRadiusM = payload.safeZoneRadiusM;
    if (payload.globalShutdownUntilTs) {
      store.globalShutdownUntilTs = payload.globalShutdownUntilTs;
      store.globalShutdownBy = payload.globalShutdownBy || store.globalShutdownBy;
    }
    store.coins = payload.coins || [];
    if (Array.isArray(payload.lootCrates)) store.lootCrates = payload.lootCrates;
    store.gate = payload.gate;
    const mineId = myMatchId();
    for (const remoteP of payload.players || []) {
      const localP = store.players.find((x) => x.id === remoteP.id);
      if (localP && localP.id !== mineId && (remoteP.stateSeq || 0) >= (localP.stateSeq || 0)) {
        Object.assign(localP, {
          role: remoteP.role, pocket: remoteP.pocket, vaulted: remoteP.vaulted, lightOn: remoteP.lightOn,
          hasCoin: remoteP.hasCoin, hp: remoteP.hp, armor: remoteP.armor, team: remoteP.team,
          isVip: remoteP.isVip, isGuard: remoteP.isGuard, isCommander: remoteP.isCommander,
          gpsHiddenUntil: remoteP.gpsHiddenUntil, stateSeq: remoteP.stateSeq || 0
        });
      }
    }
    renderMap(); notifyStore();
  } else if (payload.type === 'pos') {
    const t = store.players.find((p) => p.id === payload.id);
    if (t) {
      Object.assign(t, { pos: payload.pos, accuracy: payload.accuracy ?? t.accuracy, heading: payload.heading ?? t.heading, lightOn: payload.lightOn });
      if ((payload.stateSeq || 0) >= (t.stateSeq || 0)) {
        t.pocket = payload.pocket; t.vaulted = payload.vaulted ?? t.vaulted; t.role = payload.role; t.stateSeq = payload.stateSeq || 0;
      }
      renderMap(); notifyStore();
    }
  } else if (payload.type === 'coin_taken') {
    store.coins = store.coins.filter((c) => c.id !== payload.coinId);
    const taker = store.players.find((p) => p.id === payload.id);
    if (taker && payload.pocket !== undefined) taker.pocket = payload.pocket;
    renderMap(); notifyStore();
  } else if (payload.type === 'coin_spawn') {
    if (!store.coins.some((c) => c.id === payload.coin.id)) {
      store.coins.push(payload.coin);
      vibrate(40);
      showInteractivePopup({ title: 'New Coin Dropped!', message: 'Check your COTE Grid for the beacon.', icon: '🪙', variant: 'volt', actionLabel: 'FOCUS', onAction: () => mapEngine.focusOn(payload.coin.pos), sound: 'coin' });
      renderMap(); notifyStore();
    }
  } else if (payload.type === 'steal') {
    applyStealEvent({ players: store.players, thiefId: payload.id, victimId: payload.victimId });
    if (payload.victimId === myMatchId()) {
      vibrate([120, 50, 120]);
      showInteractivePopup({ title: 'Coin Stolen!', message: 'A rival snatched 1 Coin from your pocket!', icon: '⚡', variant: 'crimson', sound: 'alert' });
    }
    renderMap(); notifyStore();
  } else if (payload.type === 'capture') {
    const res = applyCaptureEvent({ players: store.players, coins: store.coins, killerId: payload.id, victimId: payload.victimId, captureRule: store.settings.captureRule });
    if (payload.droppedCoins?.length) for (const dc of payload.droppedCoins) if (!store.coins.some((c) => c.id === dc.id)) store.coins.push(dc);
    if (res.ok) {
      if (payload.victimId === myMatchId()) {
        vibrate([150, 60, 150, 60, 200]);
        if (store.settings.captureRule === 'convert') showInteractivePopup({ title: 'Converted to THE SHADE!', message: 'You now hunt surviving Runners!', icon: '💀', variant: 'crimson', sound: 'capture' });
        else triggerFinish('CAPTURED');
      } else {
        showInteractivePopup({ title: `${res.victim.name} Eliminated!`, message: 'Captured by The Shade!', icon: '💀', variant: 'crimson', sound: 'capture' });
      }
    }
    renderMap(); notifyStore();
  } else if (payload.type === 'gate_open') {
    store.gate = payload.gate;
    vibrate([80, 40, 80]);
    showInteractivePopup({ title: payload.gate.lastHope ? 'LAST HOPE GATE OPEN!' : 'EXIT GATE OPEN!', message: '30s to reach the exit!', icon: '🚪', variant: payload.gate.lastHope ? 'crimson' : 'volt', actionLabel: 'LOCATE', onAction: () => mapEngine.focusOn(payload.gate.pos), sound: 'vault' });
    renderMap(); notifyStore();
  } else if (payload.type === 'player_escaped') {
    const esc = store.players.find((p) => p.id === payload.id);
    if (esc) esc.role = 'escaped';
    showInteractivePopup({ title: `${payload.name} Escaped!`, message: 'Entered Overwatch Commander.', icon: '🏆', variant: 'volt' });
    renderMap(); notifyStore();
  } else if (payload.type === 'player_left') {
    const res = applyPlayerDisconnect({
      players: store.players,
      coins: store.coins,
      leaverId: payload.id,
      gameMode: store.settings.gameMode,
      wasHost: Boolean(payload.wasHost)
    });
    store.players = res.players;
    store.coins = res.coins;
    const mine = myMatchId();
    store.toastText = `${payload.name || 'A player'} left the match.`;

    for (const act of res.actions) {
      if (act.kind === 'host_migrated' && act.nextHostId === mine) {
        store.isHost = true;
        showInteractivePopup({ title: 'Host Migrated to You', message: 'You now run the match timer & spawns.', icon: '👑', variant: 'volt' });
      } else if (act.kind === 'coin_reassigned') {
        const isMe = act.playerId === mine;
        showInteractivePopup({
          title: isMe ? 'COIN TRANSFERRED TO YOU!' : `COIN PASSED TO ${act.name}!`,
          message: 'Previous holder left — coin stays live!',
          icon: '🪙', variant: 'volt', sound: 'coin'
        });
      } else if (act.kind === 'vip_promoted') {
        showInteractivePopup({
          title: `NEW CLASS ${act.team} VIP: ${act.name}`,
          message: 'Previous VIP left — leadership promoted!',
          icon: '★', variant: 'volt', sound: 'vault'
        });
      } else if (act.kind === 'shade_promoted') {
        const isMe = act.playerId === mine;
        showInteractivePopup({
          title: isMe ? 'YOU ARE NOW THE SHADE!' : `${act.name} BECAME THE SHADE!`,
          message: 'Previous Shade left — the hunt continues!',
          icon: '💀', variant: 'crimson', sound: 'alert'
        });
      } else if (act.kind === 'coins_dropped') {
        showInteractivePopup({ title: `${payload.name || 'Runner'} Left`, message: `${act.count} Coin(s) dropped on the grid!`, icon: '🪙', variant: 'info' });
      }
    }

    const me = store.players.find((p) => p.id === mine);
    if (res.winnerTeam && me && store.screen === 'gameScreen' && !store.certInfo) {
      triggerFinish(me.team === res.winnerTeam ? 'ESCAPED' : 'CAPTURED');
      return;
    }
    if (res.lastSurvivorId === mine && store.screen === 'gameScreen' && !store.certInfo) {
      triggerFinish('ESCAPED');
      return;
    }

    renderMap(); notifyStore();
  } else if (payload.type === 'ow_msg') {
    vibrate(50);
    store.toastText = `OVERWATCH: ${payload.msg}`;
    showInteractivePopup({ title: 'Overwatch Alert', message: payload.msg, icon: '👁️', variant: 'volt', sound: 'chat' });
    notifyStore();
  } else if (payload.type === 'ow_ping') {
    store.owPing = { pos: payload.pos, ttl: 10 };
    showInteractivePopup({ title: 'Overwatch Beacon!', message: 'Tap to focus on Commander ping', icon: '📍', variant: 'volt', actionLabel: 'VIEW', onAction: () => mapEngine.focusOn(payload.pos), sound: 'sonar' });
    renderMap(); notifyStore();
  }
}

function gameTick() {
  if (store.secLeft > 0) store.secLeft--;
  if (store.sonarCd > 0) store.sonarCd--;
  if (store.decoyCd > 0) store.decoyCd--;
  if (store.scanCd > 0) store.scanCd--;
  if (store.jamCd > 0) store.jamCd--;

  if (store.decoys.length) {
    store.decoys = store.decoys.map((d) => ({ ...d, ttl: d.ttl - 1 })).filter((d) => d.ttl > 0);
  }

  if (store.isHost) {
    if (store.settings.gameMode === 'pubg_royale') {
      store.nextShrinkSec--;
      if (store.nextShrinkSec <= 0) {
        store.nextShrinkSec = 75;
        store.safeZoneStep += 1;
        store.safeZoneRadiusM = computeNextSafeZone(store.safeZoneRadiusM, store.settings.arenaRadiusM, store.safeZoneStep);
        broadcastGameEvent({ type: 'pubg_shrink', id: myMatchId(), safeZoneRadiusM: store.safeZoneRadiusM });
        showInteractivePopup({ title: 'BLUE ZONE SHRUNK', message: `Safe radius: ${store.safeZoneRadiusM}m`, icon: '⚠️', variant: 'crimson', sound: 'alert' });
      }
    } else if (store.settings.gameMode === 'coin_keep') {
      store.nextLootSec--;
      if (store.nextLootSec <= 0) {
        store.nextLootSec = (store.settings.lootIntervalMins || 15) * 60;
        const r = store.settings.arenaRadiusM || 250;
        const pos = store.zones.length ? pickSurgeSpawnPoint(store.center, r, store.zones) : spawnInsideCircle(store.center, r, 14);
        const loot = { id: Date.now(), pos, label: 'LOOT' };
        store.lootCrates.push(loot);
        broadcastGameEvent({ type: 'ck_loot_spawn', id: myMatchId(), loot });
        showInteractivePopup({ title: 'MYSTERY LOOT DROPPED!', message: 'Grab the crate for a random ability!', icon: '📦', variant: 'volt', actionLabel: 'FOCUS', onAction: () => mapEngine.focusOn(loot.pos), sound: 'coin' });
      }
    } else if (store.settings.gameMode !== 'cote_y3v3') {
      store.nextCoinSec--;
      if (store.nextCoinSec <= 0) {
        store.nextCoinSec = store.settings.gameMode === 'blitz' ? 50 : APP_CONFIG.COIN_INTERVAL_SEC;
        const r = store.settings.arenaRadiusM || 220;
        const pos = store.zones.length ? pickSurgeSpawnPoint(store.center, r, store.zones) : spawnInsideCircle(store.center, r, 14);
        const coin = { id: Date.now(), pos };
        store.coins.push(coin);
        broadcastGameEvent({ type: 'coin_spawn', id: myMatchId(), coin });
        vibrate(40);
        store.toastText = 'NEW COIN DROPPED!';
        showInteractivePopup({ title: 'New Coin Dropped!', message: 'Check your COTE Grid.', icon: '🪙', variant: 'volt', actionLabel: 'FOCUS', onAction: () => mapEngine.focusOn(coin.pos), sound: 'coin' });
      }
    }

    if (store.settings.zoneComplexity || store.grid) {
      store.nextZoneShiftSec--;
      if (store.nextZoneShiftSec <= 0) {
        store.nextZoneShiftSec = store.settings.zoneShiftSec || 90;
        store.zonePhase = (store.zonePhase + 1) % 4;
        if (store.settings.zoneComplexity) {
          store.zones = buildArenaZones(store.center, store.settings.arenaRadiusM, store.zonePhase);
        }
        store.designatedCellId = pickDesignatedGridCell(store.grid, store.zonePhase)?.id || store.designatedCellId;
        broadcastGameEvent({ type: 'zone_sync', id: myMatchId(), zones: store.zones, zonePhase: store.zonePhase, designatedCellId: store.designatedCellId });
        showInteractivePopup({ title: 'Exam Grid Shifted!', message: `New Designated Spot: ${store.designatedCellId}`, icon: '🗺️', variant: 'volt', sound: 'sonar' });
      }
    }

    const isFinal20 = store.secLeft <= store.totalSec * APP_CONFIG.FINAL_HOPE_PCT;
    if (store.settings.gameMode === 'classic' || store.settings.gameMode === 'blitz' || store.settings.gameMode === 'solo_drill') {
      if (!store.gate && store.secLeft > 0) {
        const r = store.settings.arenaRadiusM || 220;
        if (isFinal20 && store.secLeft % 180 === 0) {
          store.gate = { pos: spawnInsideCircle(store.center, r, 18), ttl: 30, lastHope: true };
          broadcastGameEvent({ type: 'gate_open', id: myMatchId(), gate: store.gate });
        } else if (!isFinal20 && store.secLeft < store.totalSec && store.secLeft % 360 === 0) {
          store.gate = { pos: spawnInsideCircle(store.center, r, 18), ttl: 30, lastHope: false };
          broadcastGameEvent({ type: 'gate_open', id: myMatchId(), gate: store.gate });
        }
      }
    }

    if (store.secLeft % 3 === 0) {
      broadcastGameEvent(buildStateSyncPayload());
    }
  } else {
    store.nextCoinSec = Math.max(0, store.nextCoinSec - 1);
    store.nextLootSec = Math.max(0, store.nextLootSec - 1);
  }

  if (store.secLeft % 4 === 0) persistMatchToCookies();
  if (store.gate) { store.gate.ttl--; if (store.gate.ttl <= 0) { store.gate = null; store.toastText = '30s Exit Gate closed!'; } }
  if (store.owPing) { store.owPing.ttl--; if (store.owPing.ttl <= 0) store.owPing = null; }

  const me = store.players.find((p) => p.id === myMatchId());
  if (me && me.role !== 'shade' && me.role !== 'overwatch' && me.role !== 'captured' && me.role !== 'escaped') {
    const myZone = getPlayerZone(me.pos, store.zones);
    if (myZone?.state === ZONE_TYPES.STORM) {
      store.stormExposureSec++;
      if (store.stormExposureSec >= 10 && store.stormExposureSec % 4 === 0) {
        me.lightOn = true; store.lightOn = true;
        broadcastGameEvent({ type: 'pos', id: myMatchId(), pos: me.pos, accuracy: me.accuracy, heading: me.heading, pocket: me.pocket, vaulted: me.vaulted, lightOn: true, role: me.role, stateSeq: me.stateSeq || 0 });
        showInteractivePopup({ title: 'STORM EXPOSURE!', message: 'Exit the Red Storm sector — signal revealed!', icon: '⚡', variant: 'crimson', sound: 'alert' });
      }
    } else store.stormExposureSec = 0;

    const shades = store.players.filter((p) => p.role === 'shade');
    let minShadeDist = Infinity;
    for (const s of shades) minShadeDist = Math.min(minShadeDist, haversineM(me.pos, s.pos));
    if (minShadeDist < 15) vibrate([65, 55, 65]);
    else if (minShadeDist < 28 && store.secLeft % 2 === 0) vibrate(45);
  }

  if (me && me.role !== 'captured' && me.role !== 'escaped') {
    if (store.settings.gameMode === 'cote_y3v3' && store.grid && store.designatedCellId) {
      const myCell = getGridCellForPos(me.pos, store.grid);
      if (myCell?.id === store.designatedCellId) {
        store.spotHoldSec += (me.isVip ? 2 : 1);
        if (store.spotHoldSec >= 8) {
          store.spotHoldSec = 0;
          awardSpotCapture({ scores: store.teamScores, team: me.team, pts: 50 });
          store.zonePhase = (store.zonePhase + 1) % 4;
          store.designatedCellId = pickDesignatedGridCell(store.grid, store.zonePhase)?.id || store.designatedCellId;
          broadcastGameEvent({ type: 'y3_spot', id: myMatchId(), team: me.team, scores: store.teamScores, designatedCellId: store.designatedCellId });
          showInteractivePopup({ title: `SPOT CAPTURED (+50 PTS)`, message: `Class ${me.team}: ${store.teamScores[me.team]} pts`, icon: '★', variant: 'volt', sound: 'vault' });
        }
      } else {
        store.spotHoldSec = 0;
      }
    }

    if (store.settings.gameMode === 'pubg_royale') {
      const distFromCenter = haversineM(store.center, me.pos);
      if (distFromCenter > store.safeZoneRadiusM) {
        me.hp = Math.max(0, (me.hp ?? 100) - 4);
        store.toastText = `OUTSIDE BLUE ZONE (-4 HP/s)! Move inside ${store.safeZoneRadiusM}m!`;
        if (me.hp <= 0) {
          me.role = 'captured';
          triggerFinish('CAPTURED');
          return;
        }
      }
    }
  }

  if (store.secLeft <= 0 && me && me.role !== 'escaped' && me.role !== 'captured') {
    if (store.settings.gameMode === 'coin_keep') {
      triggerFinish(evaluateCoinKeepOutcome(me));
    } else if (store.settings.gameMode === 'cote_y3v3') {
      triggerFinish(evaluateExamOutcome(me, store.teamScores));
    } else if (store.settings.gameMode === 'pubg_royale') {
      triggerFinish((me.hp ?? 0) > 0 ? 'ESCAPED' : 'CAPTURED');
    } else {
      triggerFinish(me.role === 'shade' ? 'ESCAPED' : 'TIME EXPIRED');
    }
    return;
  }

  renderMap();
  notifyStore();
}

export function getNearestTarget(me) {
  if (!me) return null;
  if (store.navTargetOverride) {
    const ov = store.navTargetOverride;
    let livePos = null;
    if (ov.kind === 'coin') livePos = store.coins.find((c) => c.id === ov.id)?.pos || null;
    else if (ov.kind === 'holder') {
      const h = store.players.find((p) => p.id === ov.id && p.hasCoin);
      if (h && (Date.now() < store.radarRevealUntilTs || ((h.gpsHiddenUntil || 0) <= Date.now() && Date.now() >= store.globalShutdownUntilTs))) {
        livePos = h.pos;
      }
    }
    else if (ov.kind === 'vault') livePos = store.vaults.find((v) => v.id === ov.id)?.pos || null;
    else if (ov.kind === 'loot') livePos = store.lootCrates.find((l) => l.id === ov.id)?.pos || null;
    else if (ov.kind === 'spot' && store.grid) livePos = store.grid.cells.find((c) => c.id === store.designatedCellId)?.center || null;
    if (livePos) {
      return {
        pos: livePos,
        dist: haversineM(me.pos, livePos),
        arrow: compassDirection(bearingDeg(me.pos, livePos)),
        label: ov.label,
        isOverride: true
      };
    }
    store.navTargetOverride = null;
  }

  let target = null, label = 'Scanning', best = Infinity;
  if (store.settings.gameMode === 'pubg_royale') {
    return { pos: store.center, dist: haversineM(me.pos, store.center), arrow: compassDirection(bearingDeg(me.pos, store.center)), label: `Safe Center (${store.safeZoneRadiusM}m)` };
  }

  if (store.settings.gameMode === 'cote_y3v3' && store.grid && store.designatedCellId) {
    const spot = store.grid.cells.find((c) => c.id === store.designatedCellId);
    if (spot) return { pos: spot.center, dist: haversineM(me.pos, spot.center), arrow: compassDirection(bearingDeg(me.pos, spot.center)), label: `Spot ${spot.id}` };
  }

  if (store.settings.gameMode === 'coin_keep') {
    const holders = store.players.filter((p) => p.hasCoin);
    if (me.hasCoin) {
      if (store.lootCrates.length) {
        store.lootCrates.forEach((lc) => {
          const d = haversineM(me.pos, lc.pos);
          if (d < best) { best = d; target = lc.pos; label = 'Mystery Loot'; }
        });
      } else {
        return { pos: me.pos, dist: 0, arrow: '🪙', label: 'You Hold Coin!' };
      }
    } else if (holders.length) {
      holders.forEach((h) => {
        const d = haversineM(me.pos, h.pos);
        if (d < best) { best = d; target = h.pos; label = `Holder: ${h.name}`; }
      });
    }
    return target ? { pos: target, dist: best, arrow: compassDirection(bearingDeg(me.pos, target)), label } : null;
  }

  if (store.gate && (me.role === 'vanguard' || store.gate.lastHope)) {
    const d = haversineM(me.pos, store.gate.pos);
    return { pos: store.gate.pos, dist: d, arrow: compassDirection(bearingDeg(me.pos, store.gate.pos)), label: 'Exit Gate' };
  }
  if (me.pocket > 0 && me.role !== 'shade') {
    store.vaults.forEach((v) => { const d = haversineM(me.pos, v.pos); if (d < best) { best = d; target = v.pos; label = `Vault ${v.id}`; } });
  } else if (me.role !== 'shade' && store.coins.length) {
    store.coins.forEach((c) => { const d = haversineM(me.pos, c.pos); if (d < best) { best = d; target = c.pos; label = 'Nearest Coin'; } });
  } else if (me.role === 'shade') {
    store.players.filter((p) => p.role !== 'shade' && p.role !== 'captured' && p.role !== 'overwatch' && p.role !== 'escaped').forEach((p) => {
      const d = haversineM(me.pos, p.pos);
      if (d < best) { best = d; target = p.pos; label = 'Nearest Runner'; }
    });
  }
  return target ? { pos: target, dist: best, arrow: compassDirection(bearingDeg(me.pos, target)), label } : null;
}

let renderMapTimer = null;
let renderMapPending = false;

export function renderMap(immediate = false) {
  if (!immediate && store.players.length > 10 && typeof setTimeout !== 'undefined') {
    if (renderMapPending) return;
    renderMapPending = true;
    renderMapTimer = setTimeout(() => {
      renderMapPending = false;
      renderMap(true);
    }, 160);
    return;
  }
  const me = store.players.find((p) => p.id === myMatchId());
  if (!me) return;
  const isOw = me.role === 'overwatch';
  const isShade = me.role === 'shade';
  const hiddenDark = !isOw && !isShade && !store.lightOn && store.settings.gameMode !== 'coin_keep' && store.settings.gameMode !== 'pubg_royale';
  const now = Date.now();
  const activeWeapon = WEAPONS[me.weaponId || 'carbine'] || WEAPONS.carbine;

  try {
    mapEngine.renderEntities({
      me,
      players: store.players,
      vaults: store.vaults,
      coins: store.coins,
      gate: store.gate,
      owPing: store.owPing,
      zones: store.zones,
      grid: store.grid,
      designatedCellId: store.designatedCellId,
      decoys: store.decoys,
      lootCrates: store.lootCrates,
      gameMode: store.settings.gameMode,
      globalShutdown: now < store.globalShutdownUntilTs,
      radarReveal: now < store.radarRevealUntilTs,
      safeZoneRadiusM: store.safeZoneRadiusM,
      aimHeadingDeg: store.aimHeadingDeg,
      aimRangeM: activeWeapon.rangeM,
      aimHalfConeDeg: activeWeapon.halfConeDeg,
      showGrid: store.showGridOverlay,
      revealAllScan: now < store.mastermindScanUntilTs,
      jammed: now < store.jamUntilTs,
      nearestTarget: getNearestTarget(me),
      hiddenDark,
      accuracyM: store.myGps.accuracy,
      headingDeg: store.myGps.heading
    });
  } catch { /* keep game tick alive even if map tiles fail */ }
}

export async function triggerFinish(outcome) {
  const me = store.players.find((p) => p.id === myMatchId());
  const shade = store.players.find((p) => p.role === 'shade');
  store.certInfo = {
    gameName: APP_CONFIG.GAME_NAME,
    playerName: store.user.name,
    avatarDataUrl: store.user.avatar,
    role: (me?.role || 'runner').toUpperCase(),
    outcome,
    vaulted: me?.vaulted || 0,
    roomCode: store.roomCode,
    shadeName: shade?.name || 'Hidden'
  };
  store.activeModal = 'cert';
  notifyStore();

  saveMatchResult({
    roomCode: store.roomCode, playerId: store.user?.id, playerName: store.user?.name,
    finalRole: me?.role || 'runner', outcome, vaultedCoins: me?.vaulted || 0
  });
}

export async function drawCertToCanvas(canvasEl) {
  if (!canvasEl || !store.certInfo) return;
  await renderCertificateCanvas(canvasEl, store.certInfo);
}

export function leaveCurrentRoom(reason = 'manual') {
  try {
    if (stopCompassFn) { stopCompassFn(); stopCompassFn = null; }
    if (store.tickHandle) { clearInterval(store.tickHandle); store.tickHandle = null; }
    if (store.prepHandle) { clearInterval(store.prepHandle); store.prepHandle = null; }
    if (store.lobbySyncHandle) { clearInterval(store.lobbySyncHandle); store.lobbySyncHandle = null; }
    if (store.botHandle) { clearInterval(store.botHandle); store.botHandle = null; }
    if (store.watchId && navigator.geolocation) { navigator.geolocation.clearWatch(store.watchId); store.watchId = null; }
    if (store.lobbyWatchId && navigator.geolocation) { navigator.geolocation.clearWatch(store.lobbyWatchId); store.lobbyWatchId = null; }
    stopGpsWatchdogLoop();
    releaseWakeLock();
  } catch { /* ignore cleanup error */ }

  try {
    if (store.channel) {
      broadcastGameEvent({ type: 'player_left', id: myMatchId(), name: store.user?.name, wasHost: store.isHost });
      disconnectRoomRealtime();
    }
  } catch { /* ignore network cleanup error */ }

  try { mapEngine.clearAll(); } catch { /* ignore */ }
  clearActiveRoomCookie();
  if (typeof window !== 'undefined' && window.location.search.includes('room=')) {
    try { window.history.replaceState({}, '', window.location.pathname); } catch { /* ignore */ }
  }

  store.isHost = false;
  store.isReady = false;
  store.roomCode = '';
  store.roster = [];
  store.lobbyChat = [];
  store.activeModal = null;
  resetMatchRuntime();
  setScreen('hubScreen');

  if (reason === 'location_off') {
    showInteractivePopup({
      title: 'Removed From Lobby',
      message: 'Location was turned off for 15 seconds. Re-enable GPS to rejoin.',
      icon: '📡', variant: 'crimson', durationMs: 6500, sound: 'alert'
    });
  }
}

export function adminSpawnBonusCoin() {
  if (!store.user?.isAdmin || !store.matchId) return;
  const coin = { id: Date.now(), pos: offsetLatLng(store.center, (Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80) };
  store.coins.push(coin);
  broadcastGameEvent({ type: 'coin_spawn', id: myMatchId(), coin });
  renderMap(); notifyStore();
  showInteractivePopup({ title: 'Admin: Coin Spawned!', icon: '👑', variant: 'volt' });
}

export function adminOpenGateNow() {
  if (!store.user?.isAdmin || !store.matchId) return;
  store.gate = { pos: offsetLatLng(store.center, 40, 40), ttl: 30, lastHope: false };
  broadcastGameEvent({ type: 'gate_open', id: myMatchId(), gate: store.gate });
  renderMap(); notifyStore();
}

export function adminRotateZonesNow() {
  if (!store.user?.isAdmin || !store.matchId) return;
  store.zonePhase = (store.zonePhase + 1) % 4;
  if (store.settings.zoneComplexity) store.zones = buildArenaZones(store.center, store.settings.arenaRadiusM, store.zonePhase);
  store.designatedCellId = pickDesignatedGridCell(store.grid, store.zonePhase)?.id || store.designatedCellId;
  broadcastGameEvent({ type: 'zone_sync', id: myMatchId(), zones: store.zones, zonePhase: store.zonePhase, designatedCellId: store.designatedCellId });
  renderMap(); notifyStore();
}

export function adminSkipPrepNow() {
  if (!store.user?.isAdmin || (store.prepLeft <= 0 && !store.prepHandle)) return;
  broadcastGameEvent({ type: 'countdown_skip', id: myMatchId(), matchId: store.matchId });
  finishCountdownAndStart(true);
  setModal(null);
}

export function bootApplication() {
  const savedPrefs = loadUiPrefsCookie();
  store.uiPrefs = { ...DEFAULT_UI_PREFS, ...(savedPrefs || {}) };
  applyThemeToDocument(store.uiPrefs);

  const restoredUser = loadAuthSession();
  if (restoredUser) {
    store.user = restoredUser;
    enterHubOrRestore();
  } else {
    notifyStore();
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    store.deferredInstallPrompt = e;
    notifyStore();
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  const resyncNow = () => {
    if (!store.roomCode || !store.user) return;
    if (store.channel) {
      store.channel.updatePresence(buildPresencePayload());
      if (!store.isHost) {
        broadcastGameEvent({ type: 'lobby_sync_req', id: myMatchId() });
        if (store.matchId) broadcastGameEvent({ type: 'match_resync_req', id: myMatchId(), matchId: store.matchId });
      }
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') resyncNow();
    });
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', resyncNow);
    window.addEventListener('pagehide', () => {
      if (!store.roomCode || !store.user) return;
      try {
        broadcastGameEvent({ type: 'player_left', id: myMatchId(), name: store.user.name, wasHost: store.isHost });
        if (navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify({ roomCode: store.roomCode, clientId: myMatchId() })], { type: 'application/json' });
          navigator.sendBeacon('/api/room/leave', blob);
        }
      } catch { /* ignore */ }
    });
  }

  initBackendClient().then((mode) => {
    // If we optimistically joined a room before config finished loading, upgrade to Fastify-WS or Supabase channel cleanly
    if (store.roomCode && store.user && store.channel && store.channel.type === 'local' && mode !== 'local') {
      connectLobbyChannel(store.roomCode);
    }
  });
}
