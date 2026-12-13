import { sharedRoomStore } from '../src/server/roomStore.js';

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
    return;
  }

  const body = await readJson(req);
  if (!body.roomCode) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Missing roomCode' }));
    return;
  }

  const action = body.action || 'sync';
  let result;
  if (action === 'join') {
    result = sharedRoomStore.join({
      roomCode: body.roomCode,
      player: body.player,
      isHost: Boolean(body.isHost),
      settings: body.settings || null
    });
  } else if (action === 'leave') {
    result = sharedRoomStore.leave({
      roomCode: body.roomCode,
      clientId: body.clientId
    });
  } else {
    result = sharedRoomStore.sync({
      roomCode: body.roomCode,
      clientId: body.clientId,
      player: body.player || null,
      settings: body.settings || null,
      event: body.event || null,
      sinceSeq: Number(body.sinceSeq || 0)
    });
  }

  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(result));
}
