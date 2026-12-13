// Fastify + WebSocket Authoritative Game Server (Sub-millisecond APIs & Real-Time Pub/Sub)

import Fastify from 'fastify';
import { WebSocketServer } from 'ws';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import adminHandler from './api/admin.js';
import { RoomStore, sharedRoomStore } from './src/server/roomStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

function loadEnvOnce() {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.webmanifest']);

export function buildFastifyApp({ roomStore = new RoomStore(), attachWs = true } = {}) {
  loadEnvOnce();

  const app = Fastify({
    logger: false,
    disableRequestLogging: true,
    bodyLimit: 262144
  });

  // In-memory gzip + raw asset cache for <1ms static responses
  const staticCache = new Map();
  // Room socket registry: roomCode -> Set<WebSocket>
  const roomSockets = new Map();

  const broadcastToRoomSockets = (roomCode, payloadObj, excludeWs = null) => {
    const code = String(roomCode || '').toUpperCase();
    const set = roomSockets.get(code);
    if (!set || set.size === 0) return;
    const raw = JSON.stringify(payloadObj);
    for (const sock of set) {
      if (sock !== excludeWs && sock.readyState === 1) {
        sock.send(raw);
      }
    }
  };

  app.get('/api/health', async () => ({
    ok: true,
    engine: 'fastify',
    ws: attachWs,
    rooms: roomStore.size,
    ts: Date.now()
  }));

  app.get('/api/config', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      supabaseUrl: process.env.SUPABASE_URL || '',
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
      engine: 'fastify',
      wsEnabled: attachWs
    };
  });

  app.all('/api/admin', async (req, reply) => {
    reply.hijack();
    req.raw.body = req.body;
    await adminHandler(req.raw, reply.raw);
  });

  app.post('/api/room/join', async (req, reply) => {
    const body = req.body || {};
    if (!body.roomCode) {
      reply.code(400);
      return { ok: false, error: 'Missing roomCode' };
    }
    const snap = roomStore.join({
      roomCode: body.roomCode,
      player: body.player,
      isHost: Boolean(body.isHost),
      settings: body.settings || null
    });
    if (attachWs) {
      broadcastToRoomSockets(snap.roomCode, { kind: 'roster', ...snap });
    }
    reply.header('Cache-Control', 'no-store');
    return snap;
  });

  app.post('/api/room/sync', async (req, reply) => {
    const body = req.body || {};
    if (!body.roomCode) {
      reply.code(400);
      return { ok: false, error: 'Missing roomCode' };
    }
    const snap = roomStore.sync({
      roomCode: body.roomCode,
      clientId: body.clientId,
      player: body.player || null,
      settings: body.settings || null,
      event: body.event || null,
      sinceSeq: Number(body.sinceSeq || 0)
    });
    if (attachWs && snap.emitted) {
      broadcastToRoomSockets(snap.roomCode, { kind: 'event', payload: snap.emitted });
    }
    reply.header('Cache-Control', 'no-store');
    return snap;
  });

  app.post('/api/room/leave', async (req, reply) => {
    const body = req.body || {};
    if (!body.roomCode) {
      reply.code(400);
      return { ok: false, error: 'Missing roomCode' };
    }
    const out = roomStore.leave({ roomCode: body.roomCode, clientId: body.clientId });
    if (attachWs) {
      broadcastToRoomSockets(body.roomCode, { kind: 'roster', ...out });
    }
    reply.header('Cache-Control', 'no-store');
    return out;
  });

  // Fallback unified handler for /api/room
  app.post('/api/room', async (req, reply) => {
    const body = req.body || {};
    const action = body.action || 'sync';
    if (action === 'join') return app.inject({ method: 'POST', url: '/api/room/join', payload: body }).then((r) => JSON.parse(r.body));
    if (action === 'leave') return app.inject({ method: 'POST', url: '/api/room/leave', payload: body }).then((r) => JSON.parse(r.body));
    return app.inject({ method: 'POST', url: '/api/room/sync', payload: body }).then((r) => JSON.parse(r.body));
  });

  // Ultra-fast cached static file serving with automatic gzip compression
  app.get('/*', async (req, reply) => {
    const urlPath = (req.url || '/').split('?')[0];
    const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const fullPath = path.resolve(ROOT, relPath);

    if (!fullPath.startsWith(ROOT) || relPath.startsWith('node_modules') || relPath.startsWith('.env')) {
      reply.code(403);
      return 'Forbidden';
    }

    let entry = staticCache.get(fullPath);
    if (!entry) {
      try {
        const stat = await fs.promises.stat(fullPath);
        if (!stat.isFile()) {
          reply.code(404);
          return 'Not Found';
        }
        const raw = await fs.promises.readFile(fullPath);
        const ext = path.extname(fullPath).toLowerCase();
        const gzipped = COMPRESSIBLE.has(ext) && raw.length > 512 ? zlib.gzipSync(raw, { level: 6 }) : null;
        entry = { raw, gzipped, mime: MIME[ext] || 'application/octet-stream', mtimeMs: stat.mtimeMs };
        // Cache static assets in production; avoid caching volatile sw/html mtime stale reads
        if (process.env.NODE_ENV === 'production') {
          staticCache.set(fullPath, entry);
        }
      } catch {
        reply.code(404);
        return 'Not Found';
      }
    }

    reply.header('Content-Type', entry.mime);
    reply.header('Vary', 'Accept-Encoding');
    if (relPath === 'sw.js' || relPath === 'index.html' || relPath.startsWith('src/')) {
      reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
      if (relPath === 'sw.js') reply.header('Service-Worker-Allowed', '/');
    } else {
      reply.header('Cache-Control', 'public, max-age=60');
    }

    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (entry.gzipped && acceptEnc.includes('gzip')) {
      reply.header('Content-Encoding', 'gzip');
      return reply.send(entry.gzipped);
    }
    return reply.send(entry.raw);
  });

  if (attachWs) {
    const wss = new WebSocketServer({ noServer: true });
    app.server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url || '/', 'http://localhost');
      if (url.pathname !== '/ws/room') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request, url);
      });
    });

    wss.on('connection', (ws, _req, url) => {
      const roomCode = String(url.searchParams.get('room') || '').trim().toUpperCase();
      let clientId = String(url.searchParams.get('clientId') || '').trim();
      if (!roomCode) {
        ws.close();
        return;
      }

      if (!roomSockets.has(roomCode)) roomSockets.set(roomCode, new Set());
      const peers = roomSockets.get(roomCode);
      peers.add(ws);

      ws.on('message', (buf) => {
        let msg;
        try { msg = JSON.parse(buf.toString('utf8')); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg.clientId) clientId = String(msg.clientId);

        if (msg.kind === 'join' || msg.kind === 'presence') {
          const snap = roomStore.sync({
            roomCode,
            clientId,
            player: msg.player,
            settings: msg.settings || null,
            sinceSeq: Number(msg.sinceSeq || 0)
          });
          // Acknowledge full state back to sender & fan out roster immediately to everyone
          ws.send(JSON.stringify({ kind: 'state', ...snap }));
          broadcastToRoomSockets(roomCode, { kind: 'roster', roster: snap.roster, settings: snap.settings, seq: snap.seq }, ws);
        } else if (msg.kind === 'event' && msg.payload) {
          const envelope = roomStore.recordEvent(roomStore.getOrCreateRoom(roomCode), {
            ...msg.payload,
            senderClientId: msg.payload.senderClientId || clientId
          });
          broadcastToRoomSockets(roomCode, { kind: 'event', payload: envelope }, ws);
        } else if (msg.kind === 'leave') {
          const out = roomStore.leave({ roomCode, clientId });
          broadcastToRoomSockets(roomCode, { kind: 'roster', roster: out.roster, seq: Date.now() }, ws);
        } else if (msg.kind === 'ping') {
          ws.send(JSON.stringify({ kind: 'pong', ts: Date.now() }));
        }
      });

      ws.on('close', () => {
        peers.delete(ws);
        if (peers.size === 0) roomSockets.delete(roomCode);
      });
    });
  }

  return { app, roomStore };
}

export async function startGameServer(port = Number(process.env.PORT || 3000), host = '0.0.0.0') {
  const { app } = buildFastifyApp({ roomStore: sharedRoomStore, attachWs: true });
  await app.listen({ port, host });
  console.log(`WILDERNESS Fastify+WS Game Server running at http://localhost:${port}`);
  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startGameServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
