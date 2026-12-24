process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/luxea_test';
process.env.JWT_SECRET ||= 'message-interactions-test-secret';

const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../config/database');
const controller = require('../controllers/messageController');

function response() {
  return {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('une réponse à un message du même fil est persistée avec sa référence', async () => {
  const original = pool.query;
  const appels = [];
  pool.query = async (sql, params) => {
    appels.push({ sql, params });
    if (/FROM conversations/.test(sql)) {
      return { rowCount: 1, rows: [{ id: 12, user1_id: 41, user2_id: 52 }] };
    }
    if (/SELECT id FROM messages/.test(sql)) {
      return { rowCount: 1, rows: [{ id: 91 }] };
    }
    if (/seller_profiles/.test(sql)) return { rowCount: 0, rows: [] };
    if (/INSERT INTO messages/.test(sql)) {
      return { rowCount: 1, rows: [{ id: 101, conversation_id: 12, sender_id: 41 }] };
    }
    return { rowCount: 0, rows: [] };
  };
  try {
    const res = response();
    await controller.envoyerMessage({
      user: { id: 41 },
      params: { conversationId: '12' },
      body: { contenu: 'Oui', reply_to_message_id: 91 },
    }, res, assert.fail);
    assert.equal(res.code, 201);
    const insertion = appels.find((appel) => /INSERT INTO messages/.test(appel.sql));
    assert.equal(insertion.params[4], 91);
  } finally {
    pool.query = original;
  }
});

test('refuse une réponse à un message caché ou hors du fil', async () => {
  const original = pool.query;
  let insertion = false;
  pool.query = async (sql) => {
    if (/FROM conversations/.test(sql)) {
      return { rowCount: 1, rows: [{ id: 12, user1_id: 41, user2_id: 52 }] };
    }
    if (/SELECT id FROM messages/.test(sql)) return { rowCount: 0, rows: [] };
    if (/INSERT INTO messages/.test(sql)) insertion = true;
    return { rowCount: 0, rows: [] };
  };
  try {
    const res = response();
    await controller.envoyerMessage({
      user: { id: 41 },
      params: { conversationId: '12' },
      body: { contenu: 'Oui', reply_to_message_id: 999 },
    }, res, assert.fail);
    assert.equal(res.code, 404);
    assert.equal(insertion, false);
  } finally {
    pool.query = original;
  }
});

test('ne permet pas de masquer un message hors d’une conversation autorisée', async () => {
  const original = pool.query;
  let insertion = false;
  pool.query = async (sql) => {
    if (/SELECT id FROM conversations/.test(sql)) return { rowCount: 0, rows: [] };
    if (/INSERT INTO message_hidden_for/.test(sql)) insertion = true;
    return { rowCount: 0, rows: [] };
  };
  try {
    const res = response();
    await controller.masquerMessage({
      user: { id: 41 },
      params: { conversationId: '12', messageId: '91' },
    }, res, assert.fail);
    assert.equal(res.code, 403);
    assert.equal(insertion, false);
  } finally {
    pool.query = original;
  }
});
