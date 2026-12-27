import { WebSocketServer } from 'ws';
import Redis from 'ioredis';
import prisma from '../db.js';

const rooms = new Map(); // matchId -> Set<ws>
let pubClient = null;
let subClient = null;

function getRoom(matchId) {
  if (!rooms.has(matchId)) {
    rooms.set(matchId, new Set());
  }
  return rooms.get(matchId);
}

function deliverToLocalRoom(matchId, payload) {
  const room = rooms.get(matchId);
  if (!room) return;
  const msgStr = JSON.stringify(payload);

  for (const ws of room) {
    if (ws.readyState !== 1) continue;
    if (ws._replayState === 'replaying') {
      if (payload.type === 'ball') {
        ws._liveBuffer.push(payload);
      }
    } else {
      ws.send(msgStr);
    }
  }
}

export function broadcast(matchId, payload) {
  // Always deliver locally immediately for <100ms latency
  deliverToLocalRoom(matchId, payload);

  // If Redis pub/sub is configured, publish for other instances
  if (pubClient) {
    pubClient.publish(`krikbuzz:match:${matchId}`, JSON.stringify(payload)).catch(() => {});
  }
}

export function initWebSocketHub(server) {
  const REDIS_URL = process.env.REDIS_URL;
  if (REDIS_URL) {
    try {
      pubClient = new Redis(REDIS_URL);
      subClient = new Redis(REDIS_URL);
      subClient.psubscribe('krikbuzz:match:*');
      subClient.on('pmessage', (_pattern, channel, message) => {
        const matchId = channel.replace('krikbuzz:match:', '');
        try {
          const payload = JSON.parse(message);
          deliverToLocalRoom(matchId, payload);
        } catch {
          // ignore malformed
        }
      });
    } catch {
      pubClient = null;
      subClient = null;
    }
  }

  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', async (ws, req) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const matchId = url.searchParams.get('matchId') || 'demo';
      const since = Number(url.searchParams.get('since') || 0);

      // 1. Immediately attach in replaying state with liveBuffer
      ws._matchId = matchId;
      ws._replayState = 'replaying';
      ws._liveBuffer = [];
      getRoom(matchId).add(ws);

      ws.on('close', () => {
        const room = rooms.get(matchId);
        if (room) room.delete(ws);
      });

      // 2. Query DB for all historical balls with seq > since
      const missedBalls = await prisma.ball.findMany({
        where: { matchId, seq: { gt: since } },
        orderBy: { seq: 'asc' }
      });

      // 3. Send each historical ball
      let lastSentSeq = since;
      for (const ball of missedBalls) {
        if (ws.readyState !== 1) break;
        ws.send(JSON.stringify({ type: 'ball', seq: ball.seq, ...ball }));
        lastSentSeq = ball.seq;
      }

      // 4. Flush liveBuffer where seq > lastSentSeq in ascending order
      const buffered = ws._liveBuffer
        .filter((b) => b.seq > lastSentSeq)
        .sort((a, b) => a.seq - b.seq);

      for (const b of buffered) {
        if (ws.readyState !== 1) break;
        ws.send(JSON.stringify(b));
        lastSentSeq = b.seq;
      }

      ws._liveBuffer = [];
      ws._replayState = 'live';
    } catch {
      if (ws.readyState === 1) ws.close();
    }
  });

  return wss;
}
