const WebSocket = require('faye-websocket');
const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const {
  verifierSession,
  obtenirOuCreerSessionExistante,
  normaliserNomAppareil,
  normaliserPlateforme,
} = require('./securitySessions');

const JWT_SECRET = process.env.JWT_SECRET;
const rooms = new Map();

const diffuser = (conversationId, event, saufUserId = null) => {
  const room = rooms.get(Number(conversationId));
  if (!room) return;
  const donnees = JSON.stringify(event);
  for (const client of room) {
    if (client.userId === saufUserId || client.ws.readyState !== 1) continue;
    client.ws.send(donnees);
  }
};

const authentifier = async (request) => {
  const match = String(request.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
  if (!match || !JWT_SECRET) return null;
  const token = match[1];
  const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  if (!decoded || !/^[1-9]\d*$/.test(String(decoded.id))) return null;
  let session;
  if (typeof decoded.sid === 'string') {
    session = await verifierSession({ sessionId: decoded.sid, userId: decoded.id });
  } else if (Number.isInteger(decoded.exp)) {
    const userAgent = request.headers['user-agent'] || null;
    session = await obtenirOuCreerSessionExistante({
      userId: decoded.id,
      token,
      expiresAt: new Date(decoded.exp * 1000),
      deviceName: normaliserNomAppareil(null, 'Appareil déjà connecté'),
      platform: normaliserPlateforme('inconnue'),
      ipAddress: request.socket.remoteAddress || null,
      userAgent,
    });
  }
  return session ? Number(decoded.id) : null;
};

const attacherMessageRealtime = (server) => {
  server.on('upgrade', async (request, socket, head) => {
    let uri;
    try {
      uri = new URL(request.url, 'http://localhost');
    } catch (_) {
      return socket.destroy();
    }
    if (uri.pathname !== '/api/messages/ws') return socket.destroy();
    if (!WebSocket.isWebSocket(request)) return socket.destroy();

    try {
      const userId = await authentifier(request);
      const conversationId = uri.searchParams.get('conversationId');
      if (
        userId === null ||
        !/^[1-9]\d*$/.test(String(conversationId || '')) ||
        !Number.isSafeInteger(Number(conversationId))
      ) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return socket.destroy();
      }
      const conversation = await pool.query(
        `SELECT c.id FROM conversations c
         WHERE c.id = $1 AND (c.user1_id = $2 OR c.user2_id = $2)
           AND NOT EXISTS (
             SELECT 1 FROM blocked_users b
             WHERE (b.blocker_user_id = $2 AND b.blocked_user_id = CASE WHEN c.user1_id = $2 THEN c.user2_id ELSE c.user1_id END)
                OR (b.blocker_user_id = CASE WHEN c.user1_id = $2 THEN c.user2_id ELSE c.user1_id END AND b.blocked_user_id = $2)
           )`,
        [Number(conversationId), userId]
      );
      if (!conversation.rowCount) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return socket.destroy();
      }

      const ws = new WebSocket(request, socket, head);
      const roomId = Number(conversationId);
      const client = { ws, userId, typing: false, lastTypingAt: 0 };
      if (!rooms.has(roomId)) rooms.set(roomId, new Set());
      rooms.get(roomId).add(client);

      ws.on('message', (frame) => {
        if (typeof frame.data !== 'string' || frame.data.length > 1024) {
          ws.close(1009, 'Message too large');
          return;
        }
        let payload;
        try {
          payload = JSON.parse(frame.data);
        } catch (_) {
          return;
        }
        if (payload?.type !== 'typing' || typeof payload.active !== 'boolean') return;
        const now = Date.now();
        if (payload.active === client.typing || now - client.lastTypingAt < 450) return;
        client.typing = payload.active;
        client.lastTypingAt = now;
        diffuser(roomId, { type: 'typing', userId, active: client.typing }, userId);
      });

      ws.on('close', () => {
        const room = rooms.get(roomId);
        room?.delete(client);
        if (room?.size === 0) rooms.delete(roomId);
        if (client.typing) {
          const anotherTypingClient = [...(room || [])].some(
            (item) => item.userId === userId && item.typing
          );
          if (!anotherTypingClient) {
            diffuser(roomId, { type: 'typing', userId, active: false }, userId);
          }
        }
      });
    } catch (error) {
      console.error('Échec de connexion WebSocket messagerie :', error.message);
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
    }
  });
};

const diffuserConversation = (conversationId, event, saufUserId = null) =>
  diffuser(conversationId, event, saufUserId);

const diffuserMessage = (conversationId, senderId, message) =>
  diffuser(conversationId, { type: 'message', senderId, message }, senderId);

module.exports = { attacherMessageRealtime, diffuserMessage, diffuserConversation };
