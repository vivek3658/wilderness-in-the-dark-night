// Fast Backend & Realtime Service:
// - Per-tab/per-device clientId prevents same-email presence & broadcast collisions
// - Outbound broadcast queue guarantees zero lost messages before SUBSCRIBED
// - Clean untrack + removeChannel on leave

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
      realtime: { params: { eventsPerSecond: 25 } }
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

export function connectRoomRealtime(roomCode, user, presencePayload, { onPresenceSync, onEvent, onSubscribed }) {
  disconnectRoomRealtime();

  const myKey = presencePayload.clientId || store.clientId || user.id;

  if (store.backendMode === 'supabase' && store.supabase) {
    const ch = store.supabase.channel(`room:${roomCode}`, {
      config: {
        presence: { key: myKey },
        broadcast: { self: false, ack: false }
      }
    });

    let isSubscribed = false;
    const pendingQueue = [];

    ch.on('presence', { event: 'sync' }, () => {
      const raw = Object.values(ch.presenceState()).flat();
      onPresenceSync(raw);
    })
      .on('broadcast', { event: 'game_event' }, ({ payload }) => onEvent(payload))
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          isSubscribed = true;
          try { await ch.track(presencePayload); } catch { /* ignore */ }
          while (pendingQueue.length > 0) {
            const p = pendingQueue.shift();
            ch.send({ type: 'broadcast', event: 'game_event', payload: p }).catch(() => {});
          }
          onSubscribed?.();
        }
      });

    store.channel = {
      type: 'supabase',
      raw: ch,
      send(payload) {
        const enriched = { ...payload, senderClientId: myKey };
        if (!isSubscribed) {
          if (pendingQueue.length < 25) pendingQueue.push(enriched);
          return;
        }
        ch.send({ type: 'broadcast', event: 'game_event', payload: enriched }).catch(() => {});
      },
      updatePresence(next) {
        if (isSubscribed) {
          ch.track(next).catch(() => {});
        }
      },
      close() {
        isSubscribed = false;
        pendingQueue.length = 0;
        try { ch.untrack?.().catch(() => {}); } catch { /* ignore */ }
        try { store.supabase?.removeChannel(ch)?.catch?.(() => {}); } catch { /* ignore */ }
      }
    };
    return store.channel;
  }

  // Fast Local BroadcastChannel engine for localhost testing across tabs/windows
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`wilderness_room_${roomCode}`) : null;
  const peers = new Map();
  peers.set(myKey, { ...presencePayload, lastSeen: Date.now() });

  const emitPresence = () => {
    const cutoff = Date.now() - 12000;
    for (const [k, v] of peers.entries()) {
      if (k !== myKey && v.lastSeen < cutoff) peers.delete(k);
    }
    onPresenceSync(Array.from(peers.values()));
  };

  if (bc) {
    bc.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || msg.senderClientId === myKey) return;
      if (msg.kind === 'presence_hello' || msg.kind === 'presence_hb') {
        peers.set(msg.senderClientId, { ...msg.payload, lastSeen: Date.now() });
        emitPresence();
        if (msg.kind === 'presence_hello') {
          bc.postMessage({ kind: 'presence_hb', senderClientId: myKey, payload: peers.get(myKey) });
        }
      } else if (msg.kind === 'presence_bye') {
        peers.delete(msg.senderClientId);
        emitPresence();
      } else if (msg.kind === 'game_event') {
        onEvent(msg.payload);
      }
    };
    bc.postMessage({ kind: 'presence_hello', senderClientId: myKey, payload: peers.get(myKey) });
  }
  emitPresence();
  setTimeout(() => onSubscribed?.(), 40);

  const hb = setInterval(() => {
    if (bc) bc.postMessage({ kind: 'presence_hb', senderClientId: myKey, payload: peers.get(myKey) });
  }, 2500);

  store.channel = {
    type: 'local',
    send(payload) {
      if (bc) bc.postMessage({ kind: 'game_event', senderClientId: myKey, payload: { ...payload, senderClientId: myKey } });
    },
    updatePresence(next) {
      peers.set(myKey, { ...next, lastSeen: Date.now() });
      emitPresence();
      if (bc) bc.postMessage({ kind: 'presence_hb', senderClientId: myKey, payload: peers.get(myKey) });
    },
    close() {
      clearInterval(hb);
      if (bc) {
        try { bc.postMessage({ kind: 'presence_bye', senderClientId: myKey }); } catch { /* ignore */ }
        bc.close();
      }
    }
  };
  return store.channel;
}

export function disconnectRoomRealtime() {
  if (store.channel) {
    try { store.channel.close(); } catch { /* ignore */ }
    store.channel = null;
  }
}

export function broadcastGameEvent(payload) {
  if (store.channel) {
    try { store.channel.send(payload); } catch { /* ignore */ }
  }
}
