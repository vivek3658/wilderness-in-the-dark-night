// Fast Backend & Realtime Service + Admin Verification + Stateless Resync

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { APP_CONFIG } from '../config.js';
import { store } from '../state/store.js';

const CONFIG_CACHE_KEY = 'wilderness_api_cfg_v1';

export async function initBackendClient() {
  let url = APP_CONFIG.SUPABASE_URL || '';
  let key = APP_CONFIG.SUPABASE_ANON_KEY || '';

  try {
    const cached = JSON.parse(sessionStorage.getItem(CONFIG_CACHE_KEY) || 'null');
    if (cached?.supabaseUrl && cached?.supabaseAnonKey) {
      url = cached.supabaseUrl;
      key = cached.supabaseAnonKey;
    }
  } catch { /* ignore */ }

  if (!url || !key) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch('/api/config', { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        url = data.supabaseUrl || url;
        key = data.supabaseAnonKey || key;
        if (url && key) {
          try { sessionStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify({ supabaseUrl: url, supabaseAnonKey: key })); } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  if (url && key) {
    store.supabase = createClient(url, key, {
      realtime: { params: { eventsPerSecond: 20 } }
    });
    store.backendMode = 'supabase';
  } else {
    store.supabase = null;
    store.backendMode = 'local';
  }
  return store.backendMode;
}

export async function authenticatePlayer({ name, email, password, avatar, adminPasscode = '' }) {
  let user = null;

  if (store.backendMode === 'supabase' && store.supabase) {
    const { data, error } = await store.supabase.rpc('login_player', {
      p_name: name,
      p_email: email,
      p_password: password,
      p_avatar: avatar || ''
    });
    if (error || !data) {
      throw new Error(error?.message || 'Sign-in failed. Try again.');
    }
    user = {
      id: data.id,
      name: data.name,
      email: data.email,
      avatar: data.avatar || avatar || '',
      isAdmin: Boolean(data.isAdmin)
    };
  } else {
    const cleanEmail = email.trim().toLowerCase();
    const deterministicId = 'local-' + Array.from(cleanEmail).reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 7).toString(16);
    user = {
      id: deterministicId,
      name: name.trim(),
      email: cleanEmail,
      avatar: avatar || '',
      isAdmin: false
    };
  }

  // If Admin Passcode was provided, verify via stateless /api/admin endpoint
  if (adminPasscode) {
    const res = await fetch('/api/admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, passcode: adminPasscode })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.ok) {
      throw new Error(out.error || 'Admin verification failed.');
    }
    user.isAdmin = true;
    user.adminToken = out.adminToken || '';
  } else {
    // Check if an existing HttpOnly admin cookie is already valid
    try {
      const chk = await fetch('/api/admin');
      const chkData = await chk.json().catch(() => ({}));
      if (chkData.isAdmin) user.isAdmin = true;
    } catch { /* ignore */ }
  }

  return user;
}

export async function saveMatchResult({ roomCode, playerId, playerName, finalRole, outcome, vaultedCoins }) {
  if (store.backendMode === 'supabase' && store.supabase && playerId) {
    try {
      await store.supabase.from('match_results').insert({
        room_code: roomCode,
        player_id: playerId,
        player_name: playerName,
        final_role: finalRole,
        outcome,
        vaulted_coins: vaultedCoins
      });
    } catch { /* non-blocking */ }
  }
}

export function connectRoomRealtime(roomCode, user, presencePayload, { onPresenceSync, onEvent }) {
  disconnectRoomRealtime();

  if (store.backendMode === 'supabase' && store.supabase) {
    const ch = store.supabase.channel(`room:${roomCode}`, {
      config: {
        presence: { key: user.id },
        broadcast: { self: false, ack: false }
      }
    });

    ch.on('presence', { event: 'sync' }, () => {
      const raw = Object.values(ch.presenceState()).flat();
      onPresenceSync(raw);
    })
      .on('broadcast', { event: 'game_event' }, ({ payload }) => onEvent(payload))
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await ch.track(presencePayload);
        }
      });

    store.channel = {
      type: 'supabase',
      raw: ch,
      send(payload) {
        ch.send({ type: 'broadcast', event: 'game_event', payload });
      },
      updatePresence(next) {
        ch.track(next).catch(() => {});
      },
      close() {
        store.supabase.removeChannel(ch);
      }
    };
    return store.channel;
  }

  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`wilderness_room_${roomCode}`) : null;
  const peers = new Map();
  peers.set(user.id, { ...presencePayload, lastSeen: Date.now() });

  const emitPresence = () => {
    const cutoff = Date.now() - 12000;
    for (const [k, v] of peers.entries()) {
      if (k !== user.id && v.lastSeen < cutoff) peers.delete(k);
    }
    onPresenceSync(Array.from(peers.values()));
  };

  if (bc) {
    bc.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || msg.senderId === user.id) return;
      if (msg.kind === 'presence_hello' || msg.kind === 'presence_hb') {
        peers.set(msg.payload.id, { ...msg.payload, lastSeen: Date.now() });
        emitPresence();
        if (msg.kind === 'presence_hello') {
          bc.postMessage({ kind: 'presence_hb', senderId: user.id, payload: peers.get(user.id) });
        }
      } else if (msg.kind === 'presence_bye') {
        peers.delete(msg.senderId);
        emitPresence();
      } else if (msg.kind === 'game_event') {
        onEvent(msg.payload);
      }
    };
    bc.postMessage({ kind: 'presence_hello', senderId: user.id, payload: peers.get(user.id) });
  }
  emitPresence();

  const hb = setInterval(() => {
    if (bc) bc.postMessage({ kind: 'presence_hb', senderId: user.id, payload: peers.get(user.id) });
  }, 3000);

  store.channel = {
    type: 'local',
    send(payload) {
      if (bc) bc.postMessage({ kind: 'game_event', senderId: user.id, payload });
    },
    updatePresence(next) {
      peers.set(user.id, { ...next, lastSeen: Date.now() });
      emitPresence();
      if (bc) bc.postMessage({ kind: 'presence_hb', senderId: user.id, payload: peers.get(user.id) });
    },
    close() {
      clearInterval(hb);
      if (bc) {
        bc.postMessage({ kind: 'presence_bye', senderId: user.id });
        bc.close();
      }
    }
  };
  return store.channel;
}

export function disconnectRoomRealtime() {
  if (store.channel) {
    store.channel.close();
    store.channel = null;
  }
}

export function broadcastGameEvent(payload) {
  if (store.channel) {
    store.channel.send(payload);
  }
}
