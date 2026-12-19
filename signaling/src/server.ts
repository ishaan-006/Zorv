import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

interface ClientSocket extends WebSocket {
  isAlive: boolean;
  roomId?: string;
  peerId?: string;
  msgTimestamps?: number[];
}

interface JoinRoomMessage {
  type: 'join-room';
  roomId: string;
  peerId: string;
}

interface SignalMessage {
  type: 'signal';
  to: string;
  from: string;
  data: unknown;
}

type InboundMessage = JoinRoomMessage | SignalMessage;

const PORT = Number.parseInt(process.env.PORT ?? '8080', 10) || 8080;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MSGS = 60;
const MAX_ID_LENGTH = 128;
const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const MAX_ROOMS = parsePositiveInt(process.env.MAX_ROOMS, 500);
const MAX_PEERS_PER_ROOM = parsePositiveInt(process.env.MAX_PEERS_PER_ROOM, 16);

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}
const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0),
);

function checkRateLimit(ws: ClientSocket): boolean {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const timestamps = (ws.msgTimestamps ?? []).filter((t) => t > cutoff);
  timestamps.push(now);
  ws.msgTimestamps = timestamps;
  return timestamps.length <= RATE_LIMIT_MAX_MSGS;
}

const rooms = new Map<string, Map<string, ClientSocket>>();

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function leaveCurrentRoom(ws: ClientSocket): void {
  const { roomId, peerId } = ws;
  if (!roomId || !peerId) {
    return;
  }
  const room = rooms.get(roomId);
  if (!room) {
    ws.roomId = undefined;
    ws.peerId = undefined;
    return;
  }
  if (room.get(peerId) === ws) {
    room.delete(peerId);
    for (const peer of room.values()) {
      sendJson(peer, { type: 'peer-left', roomId, peerId });
    }
    if (room.size === 0) {
      rooms.delete(roomId);
    }
  }
  ws.roomId = undefined;
  ws.peerId = undefined;
}

function handleJoinRoom(ws: ClientSocket, msg: JoinRoomMessage): void {
  if (!isValidId(msg.roomId) || !isValidId(msg.peerId)) {
    return;
  }
  leaveCurrentRoom(ws);

  let room = rooms.get(msg.roomId);
  if (!room) {
    if (rooms.size >= MAX_ROOMS) {
      console.warn(
        JSON.stringify({ event: 'room_limit_reached', maxRooms: MAX_ROOMS, roomId: msg.roomId.slice(0, 64) }),
      );
      ws.close(1013, 'Server room capacity reached');
      return;
    }
    room = new Map<string, ClientSocket>();
    rooms.set(msg.roomId, room);
  }

  const existingPeers = Array.from(room.keys()).filter((id) => id !== msg.peerId);
  const previous = room.get(msg.peerId);
  if (previous && previous !== ws) {
    ws.close(1008, 'Peer ID already in use');
    return;
  }
  if (!previous && room.size >= MAX_PEERS_PER_ROOM) {
    console.warn(
      JSON.stringify({
        event: 'peer_limit_reached',
        maxPeers: MAX_PEERS_PER_ROOM,
        roomId: msg.roomId.slice(0, 64),
      }),
    );
    ws.close(1013, 'Room peer capacity reached');
    return;
  }

  ws.roomId = msg.roomId;
  ws.peerId = msg.peerId;
  room.set(msg.peerId, ws);

  sendJson(ws, {
    type: 'room-peers',
    roomId: msg.roomId,
    peers: existingPeers,
  });

  for (const [id, peer] of room.entries()) {
    if (id !== msg.peerId) {
      sendJson(peer, {
        type: 'peer-joined',
        roomId: msg.roomId,
        peerId: msg.peerId,
      });
    }
  }
}

function handleSignal(ws: ClientSocket, msg: SignalMessage): void {
  if (!ws.roomId || !ws.peerId || !isValidId(msg.to)) {
    return;
  }
  if (!msg.data || typeof msg.data !== 'object') {
    return;
  }
  const room = rooms.get(ws.roomId);
  if (!room) {
    return;
  }
  const target = room.get(msg.to);
  if (!target) {
    return;
  }
  sendJson(target, {
    type: 'signal',
    from: ws.peerId,
    data: msg.data,
  });
}

const server = createServer((req, res) => {
  const pathname = (req.url ?? '').split('?')[0];
  if (req.method === 'GET' && pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }
  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD_BYTES });

wss.on('connection', (rawWs, req) => {
  if (ALLOWED_ORIGINS.size > 0) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (!ALLOWED_ORIGINS.has(origin)) {
      console.warn(JSON.stringify({ event: 'origin_rejected', origin: origin.slice(0, 128) }));
      rawWs.close(1008, 'Origin not allowed');
      return;
    }
  }
  const ws = rawWs as ClientSocket;
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    if (!checkRateLimit(ws)) {
      leaveCurrentRoom(ws);
      ws.close(1008, 'Rate limit exceeded');
      return;
    }
    let parsed: InboundMessage;
    try {
      parsed = JSON.parse(raw.toString()) as InboundMessage;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
      return;
    }
    if (parsed.type === 'join-room') {
      handleJoinRoom(ws, parsed);
    } else if (parsed.type === 'signal') {
      handleSignal(ws, parsed);
    }
  });

  ws.on('close', () => {
    leaveCurrentRoom(ws);
  });

  ws.on('error', () => {
    leaveCurrentRoom(ws);
  });
});

const heartbeat = setInterval(() => {
  for (const rawWs of wss.clients) {
    const ws = rawWs as ClientSocket;
    if (!ws.isAlive) {
      leaveCurrentRoom(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_INTERVAL_MS);

wss.on('close', () => {
  clearInterval(heartbeat);
});

server.listen(PORT, () => {
  console.log(`Signaling server listening on port ${PORT}`);
});

let shuttingDown = false;

function gracefulShutdown(): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  clearInterval(heartbeat);

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
      client.close(1001, 'Server shutting down');
    }
  }

  wss.close(() => {
    server.close(() => {
      process.exit(0);
    });
  });

  setTimeout(() => {
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
