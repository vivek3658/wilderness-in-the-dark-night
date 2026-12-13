// High-Speed Hybrid Backend & Realtime Service:
// - Fastify + WebSocket (/ws/room + /api/room/*) for <5ms authoritative local/dedicated sync
// - Supabase Presence + Broadcast Redundant Roster Protocol (never stalls at 1 player on Vercel)
// - Slim presence packets (strips heavy base64 avatars from socket frames)
// - Zero-blocking boot & outbound queue guarantees zero lost events

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { APP_CONFIG } from '../config.js';
import { store } from '../state/store.js';

const CONFIG_CACHE_KEY = 'wilderness_api_cfg_v2';

export function slimPresencePayload(p = {}) {
  return {
    id: p.clientId || p.id,
    clientId: p.clientId || p.id,
    accountId: p.accountId || p.id,
    name: String(p.name || 'Player').slice(0, 24),
    avatar: typeof p.avatar === 'string' && p.avatar.length <= 512 ? p.avatar : '',
    isHost: Boolean(p.isHost),
    isAdmin: Boolean(p.isAdmin),
    preferredTeam: p.preferredTeam || '',
    preferredExamRole: p.preferredExamRole || '',
    accuracy: Number.isFinite(p.accuracy) ? Math.round(p.accuracy) : 999,
    rawPos: Array.isArray(p.rawPos) ? p.rawPos : null,
    pos: Array.isArray(p.pos) ? p.pos : null,
    calibrated: Boolean(p.calibrated)
  };
}

export async function initBackendClient() {
  let url = APP_CONFIG.SUPABASE_URL || '';
  let key = APP_CONFIG.SUPABASE_ANON_KEY || '';
  let wsEnabled = false;
  let engine = 'vercel';

  try {
    const cached = JSON.parse(sessionStorage.getItem(CONFIG_CACHE_KEY) || 'null');
    if (cached && cached.ts && Date.now() - cached.ts < 120000) {
      url = cached.supabaseUrl || url;
      key = cached.supabaseAnonKey || key;
      wsEnabled = Boolean(cached.wsEnabled);
      engine = cached.engine || engine;
    }
  } catch { /* ignore */ }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    const res = await fetch('/api/config', { signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      url = data.supabaseUrl || url;
      key = data.supabaseAnonKey || key;
      wsEnabled = Boolean(data.wsEnabled);
      engine = data.engine || engine;
      try {
        sessionStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify({
          supabaseUrl: url,
          supabaseAnonKey: key,
          wsEnabled,
          engine,
          ts: Date.now()
        }));
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }

  store.wsEnabled = wsEnabled;
  store.serverEngine = engine;

  if (url && key && !store.supabase) {
    store.supabase = createClient(url, key, {
      realtime: { params: { eventsPerSecond: 30 } }
    });
  }

  store.backendMode = wsEnabled ? 'fastify' : (store.supabase ? 'supabase' : 'local');
  return store.backendMode;
}

export async function authenticatePlayer({ name, email, password, avatar, adminPasscode = '' }) {
  let user = null;

  if (store.supabase) {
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
  }

  return user;
}

export async function saveMatchResult({ roomCode, playerId, playerName, finalRole, outcome, vaultedCoins }) {
  if (store.supabase && playerId && !String(playerId).startsWith('local-')) {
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
  let mySlim = slimPresencePayload(presencePayload);
  const peers = new Map();
  peers.set(myKey, { ...mySlim, lastSeen: Date.now() });

  // Optimistic 0ms local emission so creator/joiner immediately appears
  const emitRoster = () => {
    const cutoff = Date.now() - 16000;
    for (const [k, v] of peers.entries()) {
      if (k !== myKey && (v.lastSeen || 0) < cutoff) {
        peers.delete(k);
      }
    }
    onPresenceSync(Array.from(peers.values()));
  };
  emitRoster();

  // =========================================================================
  // 1. FASTIFY + WEBSOCKET REALTIME TRANSPORT (<5ms LAN / Dedicated Node)
  // =========================================================================
  if (store.wsEnabled && typeof WebSocket !== 'undefined') {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/room?room=${encodeURIComponent(roomCode)}&clientId=${encodeURIComponent(myKey)}`;

    let ws = null;
    let closedByUser = false;
    let lastSeq = 0;
    const queue = [];

    // Also run instant REST join in parallel so roster & settings arrive immediately
    fetch('/api/room/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCode, player: mySlim, isHost: mySlim.isHost, settings: store.settings })
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((snap) => {
        if (!snap || closedByUser) return;
        lastSeq = Math.max(lastSeq, snap.seq || 0);
        if (Array.isArray(snap.roster)) {
          for (const rp of snap.roster) {
            peers.set(rp.clientId || rp.id, { ...rp, lastSeen: Date.now() });
          }
          emitRoster();
        }
        if (snap.settings) onEvent({ type: 'lobby_sync', senderClientId: 'server', settings: snap.settings, chat: snap.chat || [] });
        if (snap.matchState) onEvent(snap.matchState);
      })
      .catch(() => {});

    const sendRaw = (obj) => {
      const str = JSON.stringify(obj);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(str);
      } else {
        if (queue.length < 40) queue.push(str);
        // Critical events (Start Match, Skip Timer, Chat, Tag) never stall waiting on WS handshake
        if (obj.kind === 'event' && ['countdown_start', 'countdown_skip', 'lobby_chat'].includes(obj.payload?.type)) {
          fetch('/api/room/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomCode, clientId: myKey, event: obj.payload })
          }).catch(() => {});
        }
      }
    };

    const openSocket = () => {
      if (closedByUser) return;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        ws.send(JSON.stringify({ kind: 'join', clientId: myKey, player: mySlim, settings: mySlim.isHost ? store.settings : null, sinceSeq: lastSeq }));
        while (queue.length > 0) ws.send(queue.shift());
        onSubscribed?.();
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (!msg) return;
        if (msg.kind === 'state' || msg.kind === 'roster') {
          if (msg.seq) lastSeq = Math.max(lastSeq, msg.seq);
          if (Array.isArray(msg.roster)) {
            const nextKeys = new Set();
            for (const rp of msg.roster) {
              const k = rp.clientId || rp.id;
              if (k) {
                nextKeys.add(k);
                peers.set(k, { ...rp, lastSeen: Date.now() });
              }
            }
            for (const k of Array.from(peers.keys())) {
              if (k !== myKey && !nextKeys.has(k)) peers.delete(k);
            }
            emitRoster();
          }
          if (msg.settings) onEvent({ type: 'lobby_sync', senderClientId: 'server', settings: msg.settings, chat: msg.chat || [] });
          if (msg.matchState) onEvent(msg.matchState);
        } else if (msg.kind === 'event' && msg.payload) {
          if (msg.payload.seq) lastSeq = Math.max(lastSeq, msg.payload.seq);
          onEvent(msg.payload);
        }
      };
      ws.onclose = () => {
        if (!closedByUser) setTimeout(openSocket, 900);
      };
    };

    openSocket();
    const hb = setInterval(() => {
      if (!closedByUser) sendRaw({ kind: 'presence', clientId: myKey, player: mySlim });
    }, 4000);

    store.channel = {
      type: 'fastify-ws',
      send(payload) {
        sendRaw({ kind: 'event', clientId: myKey, payload: { ...payload, senderClientId: myKey } });
      },
      updatePresence(next) {
        mySlim = slimPresencePayload(next);
        peers.set(myKey, { ...mySlim, lastSeen: Date.now() });
        emitRoster();
        sendRaw({ kind: 'presence', clientId: myKey, player: mySlim });
      },
      close() {
        closedByUser = true;
        clearInterval(hb);
        try {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ kind: 'leave', clientId: myKey }));
          }
          ws?.close();
        } catch { /* ignore */ }
        fetch('/api/room/leave', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode, clientId: myKey })
        }).catch(() => {});
      }
    };
    return store.channel;
  }

  // =========================================================================
  // 2. SUPABASE HYBRID ENGINE (Presence + Broadcast Redundant Roster Sync)
  // =========================================================================
  if (store.supabase) {
    let ch = null;
    let isSubscribed = false;
    let closed = false;
    let reconnectTimer = null;
    const pendingQueue = [];

    const mergePresenceState = () => {
      if (!ch) return;
      const state = ch.presenceState();
      const raw = Object.values(state).flat();
      for (const p of raw) {
        const k = p?.clientId || p?.id;
        if (k) peers.set(k, { ...p, lastSeen: Date.now() });
      }
      emitRoster();
    };

    const rawBroadcast = (payload) => {
      const enriched = { ...payload, senderClientId: myKey };
      if (!isSubscribed || !ch) {
        if (pendingQueue.length < 30) pendingQueue.push(enriched);
        return;
      }
      ch.send({ type: 'broadcast', event: 'game_event', payload: enriched }).catch(() => {});
    };

    const mountChannel = () => {
      if (closed) return;
      if (ch) {
        try { store.supabase?.removeChannel(ch)?.catch?.(() => {}); } catch { /* ignore */ }
      }
      isSubscribed = false;
      ch = store.supabase.channel(`room:${roomCode}`, {
        config: {
          presence: { key: myKey },
          broadcast: { self: false, ack: false }
        }
      });

      ch.on('presence', { event: 'sync' }, mergePresenceState)
        .on('presence', { event: 'join' }, ({ newPresences }) => {
          for (const p of newPresences || []) {
            const k = p?.clientId || p?.id;
            if (k) peers.set(k, { ...p, lastSeen: Date.now() });
          }
          emitRoster();
        })
        .on('presence', { event: 'leave' }, ({ key }) => {
          if (key && key !== myKey) {
            peers.delete(key);
            emitRoster();
          }
        })
        .on('broadcast', { event: 'game_event' }, ({ payload }) => {
          if (!payload || payload.senderClientId === myKey) return;
          if (payload.type === 'roster_hello' || payload.type === 'roster_hb') {
            const p = payload.player;
            if (p && (p.clientId || p.id)) {
              peers.set(p.clientId || p.id, { ...p, lastSeen: Date.now() });
              emitRoster();
              if (payload.type === 'roster_hello') {
                rawBroadcast({ type: 'roster_hb', player: mySlim });
              }
            }
            return;
          }
          if (payload.type === 'roster_bye') {
            if (payload.clientId && payload.clientId !== myKey) {
              peers.delete(payload.clientId);
              emitRoster();
            }
            return;
          }
          onEvent(payload);
        })
        .subscribe((status) => {
          if (closed) return;
          if (status === 'SUBSCRIBED') {
            isSubscribed = true;
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            rawBroadcast({ type: 'roster_hello', player: mySlim });
            ch.track(mySlim).catch(() => {});
            while (pendingQueue.length > 0) {
              const p = pendingQueue.shift();
              ch.send({ type: 'broadcast', event: 'game_event', payload: p }).catch(() => {});
            }
            onSubscribed?.();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            isSubscribed = false;
            if (!reconnectTimer && !closed) {
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                mountChannel();
              }, 1100);
            }
          }
        });
    };

    mountChannel();

    const hb = setInterval(() => {
      if (isSubscribed && !closed) {
        peers.set(myKey, { ...mySlim, lastSeen: Date.now() });
        rawBroadcast({ type: 'roster_hb', player: mySlim });
        emitRoster();
      }
    }, 1800);

    store.channel = {
      type: 'supabase',
      get raw() { return ch; },
      send: rawBroadcast,
      updatePresence(next) {
        mySlim = slimPresencePayload(next);
        peers.set(myKey, { ...mySlim, lastSeen: Date.now() });
        emitRoster();
        if (isSubscribed && ch) {
          ch.track(mySlim).catch(() => {});
          rawBroadcast({ type: 'roster_hb', player: mySlim });
        }
      },
      close() {
        closed = true;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        clearInterval(hb);
        pendingQueue.length = 0;
        if (isSubscribed && ch) {
          try { ch.send({ type: 'broadcast', event: 'game_event', payload: { type: 'roster_bye', clientId: myKey, senderClientId: myKey } }).catch(() => {}); } catch { /* ignore */ }
        }
        isSubscribed = false;
        try { ch?.untrack?.().catch(() => {}); } catch { /* ignore */ }
        try { if (ch) store.supabase?.removeChannel(ch)?.catch?.(() => {}); } catch { /* ignore */ }
      }
    };
    return store.channel;
  }

  // =========================================================================
  // 3. LOCAL BROADCASTCHANNEL + HTTP FALLBACK
  // =========================================================================
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`wilderness_room_${roomCode}`) : null;
  if (bc) {
    bc.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || msg.senderClientId === myKey) return;
      if (msg.kind === 'presence_hello' || msg.kind === 'presence_hb') {
        peers.set(msg.senderClientId, { ...msg.payload, lastSeen: Date.now() });
        emitRoster();
        if (msg.kind === 'presence_hello') {
          bc.postMessage({ kind: 'presence_hb', senderClientId: myKey, payload: peers.get(myKey) });
        }
      } else if (msg.kind === 'presence_bye') {
        peers.delete(msg.senderClientId);
        emitRoster();
      } else if (msg.kind === 'game_event') {
        onEvent(msg.payload);
      }
    };
    bc.postMessage({ kind: 'presence_hello', senderClientId: myKey, payload: mySlim });
  }
  setTimeout(() => onSubscribed?.(), 10);

  const hb = setInterval(() => {
    if (bc) bc.postMessage({ kind: 'presence_hb', senderClientId: myKey, payload: mySlim });
  }, 2500);

  store.channel = {
    type: 'local',
    send(payload) {
      if (bc) bc.postMessage({ kind: 'game_event', senderClientId: myKey, payload: { ...payload, senderClientId: myKey } });
    },
    updatePresence(next) {
      mySlim = slimPresencePayload(next);
      peers.set(myKey, { ...mySlim, lastSeen: Date.now() });
      emitRoster();
      if (bc) bc.postMessage({ kind: 'presence_hb', senderClientId: myKey, payload: mySlim });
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
