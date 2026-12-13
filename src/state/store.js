// Centralized reactive application state store.
import { APP_CONFIG } from '../config.js';
import { DEFAULT_SETTINGS } from '../utils/game-rules.js';

export const store = {
  lang: 'en',
  backendMode: 'pending', // 'supabase' | 'local'
  supabase: null,
  channel: null,
  user: null, // { id, name, email, avatar }
  isHost: false,
  roomCode: '',
  matchId: '',

  // Pre-lobby settings locked before room creation (synced via broadcast/presence)
  settings: { ...DEFAULT_SETTINGS },

  // Lobby state
  roster: [],
  lobbyChat: [],
  gameChat: [],
  unreadGameChat: 0,
  chatOpen: false,

  // Match runtime state
  prepLeft: 0,
  totalSec: 3600,
  secLeft: 3600,
  nextCoinSec: APP_CONFIG.COIN_INTERVAL_SEC,
  lightOn: true,
  is3D: true,
  followGps: true,
  tamperFlag: false,
  sonarCd: 0,

  // GPS & Precision state
  center: [23.0225, 72.5714],
  myGps: {
    pos: null,
    rawPos: null,
    accuracy: 999,
    heading: 0,
    speed: 0,
    isCoarse: false,
    calibrated: false,
    offsetLat: 0,
    offsetLng: 0
  },

  // Entities
  players: [],
  coins: [],
  vaults: [],
  gate: null,
  owPing: null,

  // Timers & handles
  watchId: null,
  lobbyWatchId: null,
  tickHandle: null,
  prepHandle: null,
  wakeLock: null,
  deferredInstallPrompt: null
};

export function resetMatchRuntime() {
  store.matchId = '';
  store.prepLeft = 0;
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
}
