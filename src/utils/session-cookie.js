// Stateless Cookie + Local Snapshot Session Persistence
// Ensures browser refresh NEVER kicks players out of Auth, Lobby, or Live Match.

const COOKIE_MAX_AGE_AUTH = 60 * 60 * 24 * 14; // 14 days
const COOKIE_MAX_AGE_ROOM = 60 * 60 * 3;      // 3 hours

export const COOKIE_KEYS = {
  AUTH: 'wdn_auth_v2',
  ROOM: 'wdn_room_v2',
  PREFS: 'wdn_prefs_v2'
};

const SNAP_STORAGE_KEY = 'wdn_match_snap_v2';

export function setCookie(name, value, maxAgeSec = COOKIE_MAX_AGE_ROOM) {
  if (typeof document === 'undefined') return;
  const encoded = encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value));
  const secureFlag = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encoded}; Max-Age=${maxAgeSec}; Path=/; SameSite=Lax${secureFlag}`;
}

export function getCookie(name, cookieHeader = null) {
  const source = cookieHeader !== null
    ? cookieHeader
    : (typeof document !== 'undefined' ? document.cookie : '');
  if (!source) return null;
  const prefix = `${name}=`;
  for (const part of source.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const raw = trimmed.slice(prefix.length);
      try {
        return JSON.parse(decodeURIComponent(raw));
      } catch {
        try { return decodeURIComponent(raw); } catch { return raw; }
      }
    }
  }
  return null;
}

export function deleteCookie(name) {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
}

export function saveAuthCookie(user) {
  if (!user) return;
  // Store lightweight identity in cookie (no huge base64 avatar inside cookie header!)
  const lite = {
    id: user.id,
    name: user.name,
    email: user.email,
    isAdmin: Boolean(user.isAdmin),
    adminToken: user.adminToken || ''
  };
  setCookie(COOKIE_KEYS.AUTH, lite, COOKIE_MAX_AGE_AUTH);
  try {
    localStorage.setItem('wdn_user_full_v2', JSON.stringify(user));
  } catch { /* ignore */ }
}

export function loadAuthSession() {
  const cookieUser = getCookie(COOKIE_KEYS.AUTH);
  let fullUser = null;
  try {
    fullUser = JSON.parse(localStorage.getItem('wdn_user_full_v2') || 'null');
  } catch { /* ignore */ }

  if (cookieUser?.id) {
    return {
      ...cookieUser,
      avatar: fullUser?.id === cookieUser.id ? (fullUser.avatar || '') : ''
    };
  }
  if (fullUser?.id && fullUser?.email) {
    saveAuthCookie(fullUser);
    return fullUser;
  }
  return null;
}

export function clearAuthSession() {
  deleteCookie(COOKIE_KEYS.AUTH);
  try { localStorage.removeItem('wdn_user_full_v2'); } catch { /* ignore */ }
}

export function saveActiveRoomCookie(roomState) {
  if (!roomState?.roomCode) return;
  const compact = {
    roomCode: roomState.roomCode,
    isHost: Boolean(roomState.isHost),
    screen: roomState.screen || 'lobbyScreen',
    gameMode: roomState.gameMode || 'classic',
    matchId: roomState.matchId || '',
    settings: roomState.settings || null,
    ts: Date.now()
  };
  setCookie(COOKIE_KEYS.ROOM, compact, COOKIE_MAX_AGE_ROOM);
}

export function loadActiveRoomCookie(maxAgeMs = 2 * 60 * 60 * 1000) {
  const data = getCookie(COOKIE_KEYS.ROOM);
  if (!data?.roomCode) return null;
  if (data.ts && Date.now() - data.ts > maxAgeMs) {
    clearActiveRoomCookie();
    return null;
  }
  return data;
}

export function saveMatchSnapshot(snapshot) {
  if (!snapshot?.roomCode) return;
  try {
    localStorage.setItem(SNAP_STORAGE_KEY, JSON.stringify({ ...snapshot, savedAt: Date.now() }));
  } catch { /* ignore */ }
}

export function loadMatchSnapshot(roomCode) {
  try {
    const snap = JSON.parse(localStorage.getItem(SNAP_STORAGE_KEY) || 'null');
    if (snap && snap.roomCode === roomCode && Date.now() - (snap.savedAt || 0) < 2 * 60 * 60 * 1000) {
      return snap;
    }
  } catch { /* ignore */ }
  return null;
}

export function clearActiveRoomCookie() {
  deleteCookie(COOKIE_KEYS.ROOM);
  try { localStorage.removeItem(SNAP_STORAGE_KEY); } catch { /* ignore */ }
}

export function saveUiPrefsCookie(prefs) {
  setCookie(COOKIE_KEYS.PREFS, prefs, COOKIE_MAX_AGE_AUTH);
  try { localStorage.setItem('wdn_ui_prefs_v2', JSON.stringify(prefs)); } catch { /* ignore */ }
}

export function loadUiPrefsCookie() {
  const fromCookie = getCookie(COOKIE_KEYS.PREFS);
  if (fromCookie && typeof fromCookie === 'object') return fromCookie;
  try {
    return JSON.parse(localStorage.getItem('wdn_ui_prefs_v2') || 'null');
  } catch {
    return null;
  }
}
