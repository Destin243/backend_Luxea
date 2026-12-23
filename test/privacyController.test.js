const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const queries = [];
let mode = '';
const fakePool = {
  async query(sql, params) {
    queries.push({ sql, params });
    if (mode === 'blocked_comment' && sql.includes('FROM products p')) {
      return { rows: [{ id: 7, user_id: 31, comments_enabled: true, blocked: true }], rowCount: 1 };
    }
    if (mode === 'preferences_update') {
      return { rows: [{ show_name: false, show_online_status: true }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../config/database') return fakePool;
  if (request === '../config/r2') return {};
  return originalLoad.call(this, request, parent, isMain);
};
const privacy = require('../controllers/privacyController');
const messages = require('../controllers/messageController');
const products = require('../controllers/productController');
Module._load = originalLoad;

const response = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test('une préférence est toujours enregistrée pour le compte authentifié', async () => {
  mode = 'preferences_update';
  queries.length = 0;
  const res = response();
  await privacy.modifierPreferences({ user: { id: 23 }, body: { show_name: false } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(queries[0].params[0], 23);
  assert.equal(queries[0].params[1], false);
  assert.match(queries[0].sql, /ON CONFLICT \(user_id\) DO UPDATE/);
});

test('un champ de préférence non autorisé est rejeté', async () => {
  mode = '';
  queries.length = 0;
  const res = response();
  await privacy.modifierPreferences({ user: { id: 23 }, body: { admin: true } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(queries.length, 0);
});

test('le blocage du destinataire empêche l’envoi de message côté serveur', async () => {
  mode = '';
  queries.length = 0;
  const res = response();
  await messages.envoyerMessage({
    user: { id: 23 },
    params: { conversationId: '9' },
    body: { contenu: 'Bonjour' },
  }, res);
  assert.equal(res.statusCode, 403);
  assert.match(queries[0].sql, /blocked_users/);
  assert.deepEqual(queries[0].params, [9, 23]);
});

test('un compte bloqué par le propriétaire ne peut pas commenter sa publication', async () => {
  mode = 'blocked_comment';
  queries.length = 0;
  const res = response();
  await products.ajouterCommentaire({
    user: { id: 23 },
    params: { id: '7' },
    body: { commentaire: 'Message de test' },
  }, res);
  assert.equal(res.statusCode, 403);
  assert.match(queries[0].sql, /blocked_users/);
  assert.deepEqual(queries[0].params, [7, 23]);
});
