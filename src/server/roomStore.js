// Authoritative In-Memory Room & Match State Store (Sub-millisecond O(1) operations)
// Used by the Fastify + WebSocket Game Server and testable directly in Node.

const ROOM_TTL_MS = 30 * 60 * 1000;
const PEER_STALE_MS = 18 * 1000;
const MAX_EVENTS_PER_ROOM = 200;

export class RoomStore {
  constructor() {
    this.rooms = new Map();
  }

  get size() {
    return this.rooms.size;
  }

  pruneExpired(now = Date.now()) {
    for (const [code, room] of this.rooms.entries()) {
      if (now - room.updatedAt > ROOM_TTL_MS) {
        this.rooms.delete(code);
        continue;
      }
      let removed = false;
      for (const [cid, p] of room.players.entries()) {
        if (now - (p.lastSeen || room.updatedAt) > PEER_STALE_MS) {
          room.players.delete(cid);
          removed = true;
        }
      }
      if (removed && room.players.size > 0) {
        this.ensureHost(room);
      }
      if (room.players.size === 0 && now - room.updatedAt > 60 * 1000) {
        this.rooms.delete(code);
      }
    }
  }

  getOrCreateRoom(roomCode, now = Date.now()) {
    const code = String(roomCode || '').trim().toUpperCase();
    let room = this.rooms.get(code);
    if (!room) {
      room = {
        code,
        createdAt: now,
        updatedAt: now,
        seq: 0,
        settings: null,
        matchState: null,
        chat: [],
        events: [],
        players: new Map()
      };
      this.rooms.set(code, room);
    }
    return room;
  }

  sanitizePlayer(player = {}, now = Date.now()) {
    const cid = String(player.clientId || player.id || '');
    return {
      id: cid,
      clientId: cid,
      accountId: String(player.accountId || player.id || cid),
      name: String(player.name || 'Player').slice(0, 24),
      avatar: typeof player.avatar === 'string' && player.avatar.length <= 512 ? player.avatar : '',
      isHost: Boolean(player.isHost),
      isAdmin: Boolean(player.isAdmin),
      preferredTeam: player.preferredTeam || '',
      preferredExamRole: player.preferredExamRole || '',
      accuracy: Number.isFinite(player.accuracy) ? Math.round(player.accuracy) : 999,
      pos: Array.isArray(player.pos) ? player.pos : null,
      calibrated: Boolean(player.calibrated),
      lastSeen: now
    };
  }

  ensureHost(room) {
    const list = Array.from(room.players.values());
    if (list.length === 0) return;
    if (!list.some((p) => p.isHost)) {
      list[0].isHost = true;
    }
  }

  snapshotRoster(room) {
    return Array.from(room.players.values())
      .map(({ lastSeen, ...rest }) => rest)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  join({ roomCode, player, isHost = false, settings = null, now = Date.now() }) {
    this.pruneExpired(now);
    const room = this.getOrCreateRoom(roomCode, now);
    room.updatedAt = now;

    if (player && (player.clientId || player.id)) {
      const clean = this.sanitizePlayer({ ...player, isHost: Boolean(isHost || player.isHost) }, now);
      room.players.set(clean.clientId, clean);
    }
    this.ensureHost(room);

    if (settings && (!room.settings || isHost)) {
      room.settings = settings;
    }

    return {
      ok: true,
      roomCode: room.code,
      seq: room.seq,
      settings: room.settings,
      matchState: room.matchState,
      chat: room.chat.slice(-25),
      roster: this.snapshotRoster(room),
      serverTs: now
    };
  }

  recordEvent(room, event, now = Date.now()) {
    if (!event || typeof event !== 'object') return null;
    room.seq += 1;
    room.updatedAt = now;
    const envelope = { ...event, seq: room.seq, serverTs: now };
    room.events.push(envelope);
    if (room.events.length > MAX_EVENTS_PER_ROOM) {
      room.events.splice(0, room.events.length - MAX_EVENTS_PER_ROOM);
    }

    if (event.type === 'lobby_sync' && event.settings) {
      room.settings = event.settings;
    } else if (event.type === 'lobby_chat' && event.msg) {
      if (!room.chat.some((m) => m.id === event.msg.id)) {
        room.chat.push(event.msg);
        if (room.chat.length > 50) room.chat.shift();
      }
    } else if (event.type === 'countdown_start') {
      room.matchState = { ...event };
    } else if (event.type === 'countdown_skip' && room.matchState) {
      room.matchState.prepLeft = 0;
    } else if (event.type === 'state_sync') {
      room.matchState = { ...(room.matchState || {}), ...event };
    }
    return envelope;
  }

  sync({ roomCode, clientId, player = null, settings = null, event = null, sinceSeq = 0, now = Date.now() }) {
    const room = this.getOrCreateRoom(roomCode, now);
    room.updatedAt = now;

    if (player && (player.clientId || player.id || clientId)) {
      const existing = room.players.get(clientId || player.clientId || player.id);
      const clean = this.sanitizePlayer({ ...existing, ...player, clientId: clientId || player.clientId || player.id }, now);
      room.players.set(clean.clientId, clean);
    } else if (clientId && room.players.has(clientId)) {
      room.players.get(clientId).lastSeen = now;
    }

    if (settings && (!room.settings || room.players.get(clientId)?.isHost)) {
      room.settings = settings;
    }

    let emitted = null;
    if (event) {
      emitted = this.recordEvent(room, event, now);
    }

    // Prune stale peers inside this room immediately
    for (const [cid, p] of room.players.entries()) {
      if (now - (p.lastSeen || now) > PEER_STALE_MS) {
        room.players.delete(cid);
      }
    }
    this.ensureHost(room);

    const deltaEvents = room.events.filter((e) => e.seq > (sinceSeq || 0) && e.senderClientId !== clientId);
    return {
      ok: true,
      roomCode: room.code,
      seq: room.seq,
      settings: room.settings,
      matchState: room.matchState,
      chat: room.chat.slice(-25),
      roster: this.snapshotRoster(room),
      events: deltaEvents,
      emitted,
      serverTs: now
    };
  }

  leave({ roomCode, clientId, now = Date.now() }) {
    const code = String(roomCode || '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return { ok: true, roster: [] };
    room.players.delete(clientId);
    room.updatedAt = now;
    this.ensureHost(room);
    const roster = this.snapshotRoster(room);
    if (roster.length === 0) {
      this.rooms.delete(code);
    }
    return { ok: true, roomCode: code, roster };
  }
}

export const sharedRoomStore = new RoomStore();
