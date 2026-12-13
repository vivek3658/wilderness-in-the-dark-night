// Reactive application state store with subscription support for inbuilt React UI.
import { APP_CONFIG } from '../config.js';
import { DEFAULT_SETTINGS } from '../utils/game-rules.js';
import { DEFAULT_UI_PREFS } from '../utils/themes.js';

const listeners = new Set();

function getOrCreateClientId() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      let cid = sessionStorage.getItem('wdn_client_id_v1');
      if (!cid) {
        cid = `cli-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        sessionStorage.setItem('wdn_client_id_v1', cid);
      }
      return cid;
    }
  } catch { /* ignore */ }
  return `cli-${Math.random().toString(36).slice(2, 10)}`;
}

export const store = {
  clientId: getOrCreateClientId(),
  lang: 'en',
  screen: 'authScreen',
  backendMode: 'pending',
  wsEnabled: false,
  serverEngine: '',
  supabase: null,
  channel: null,
  user: null,
  uiPrefs: { ...DEFAULT_UI_PREFS },
  selectedGameMode: 'classic',
  isHost: false,
  roomCode: '',
  matchId: '',

  settings: { ...DEFAULT_SETTINGS },

  roster: [],
  isReady: false,
  preferredTeam: 'AUTO',       // 'AUTO' | 'A' | 'B' for COTE Y3V3
  preferredExamRole: 'AUTO',   // 'AUTO' | 'vip' | 'guard' | 'commander' | 'agent'
  lobbyChat: [],
  gameChat: [],
  unreadGameChat: 0,
  chatOpen: false,

  // Match runtime state
  prepLeft: 0,
  countdownDismissed: false,
  navTargetOverride: null,
  totalSec: 3600,
  secLeft: 3600,
  nextCoinSec: APP_CONFIG.COIN_INTERVAL_SEC,
  nextLootSec: 900,
  zonePhase: 0,
  nextZoneShiftSec: 90,
  zones: [],
  grid: null,
  designatedCellId: null,
  spotHoldSec: 0,
  teamScores: { A: 0, B: 0 },
  safeZoneRadiusM: 350,
  safeZoneStep: 0,
  nextShrinkSec: 90,
  aimHeadingDeg: 0,
  useDeviceCompass: true,
  lastShotAt: 0,
  decoys: [],
  lootCrates: [], // { id, pos, kind, label }
  globalShutdownUntilTs: 0,
  globalShutdownBy: '',
  radarRevealUntilTs: 0,
  stealBoostUntilTs: 0,
  jamUntilTs: 0,
  mastermindDeckOpen: false,
  mastermindScanUntilTs: 0,
  decoyCd: 0,
  scanCd: 0,
  jamCd: 0,
  stormExposureSec: 0,
  lightOn: true,
  is3D: true,
  followGps: true,
  showGridOverlay: true,
  tamperFlag: false,
  sonarCd: 0,
  toastText: 'Walk toward Coins, then deposit at Vault A or B.',

  activeModal: null,
  certInfo: null,
  popups: [],
  gpsWatchdogState: { status: 'ok', elapsedSec: 0, remainingSec: 15, shouldAlert: false, shouldKick: false, reason: '' },

  center: [23.0225, 72.5714],
  myGps: {
    pos: null,
    rawPos: null,
    accuracy: 999,
    heading: 0,
    speed: 0,
    isCoarse: false,
    calibrated: false
  },

  players: [],
  coins: [],
  vaults: [],
  gate: null,
  owPing: null,

  watchId: null,
  lobbyWatchId: null,
  lobbySyncHandle: null,
  tickHandle: null,
  prepHandle: null,
  gpsWatchdogHandle: null,
  botHandle: null,
  wakeLock: null,
  deferredInstallPrompt: null,
  version: 0
};

export function notifyStore() {
  store.version++;
  for (const fn of listeners) {
    try { fn(store.version); } catch { /* ignore */ }
  }
}

export function subscribeStore(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function resetMatchRuntime() {
  store.matchId = '';
  store.prepLeft = 0;
  store.countdownDismissed = false;
  store.navTargetOverride = null;
  store.nextLootSec = (store.settings.lootIntervalMins || 15) * 60;
  store.zonePhase = 0;
  store.nextZoneShiftSec = store.settings.zoneShiftSec || 90;
  store.zones = [];
  store.grid = null;
  store.designatedCellId = null;
  store.spotHoldSec = 0;
  store.teamScores = { A: 0, B: 0 };
  store.safeZoneRadiusM = store.settings.arenaRadiusM || 350;
  store.safeZoneStep = 0;
  store.nextShrinkSec = 90;
  store.aimHeadingDeg = 0;
  store.lastShotAt = 0;
  store.decoys = [];
  store.lootCrates = [];
  store.globalShutdownUntilTs = 0;
  store.globalShutdownBy = '';
  store.radarRevealUntilTs = 0;
  store.stealBoostUntilTs = 0;
  store.jamUntilTs = 0;
  store.mastermindDeckOpen = false;
  store.mastermindScanUntilTs = 0;
  store.decoyCd = 0;
  store.scanCd = 0;
  store.jamCd = 0;
  store.stormExposureSec = 0;
  store.lightOn = true;
  store.tamperFlag = false;
  store.sonarCd = 0;
  store.gate = null;
  store.owPing = null;
  store.players = [];
  store.coins = [];
  store.vaults = [];
  store.gameChat = [];
  store.unreadGameChat = 0;
  store.chatOpen = false;
  store.certInfo = null;
}
