process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/luxea_test';
const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../config/database');
const controller = require('../controllers/notificationController');

function response() {
  return {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('refuse les préférences hors liste blanche sans requête SQL', async () => {
  const original = pool.query;
  let called = false;
  pool.query = async () => { called = true; throw new Error('unexpected query'); };
  try {
    const res = response();
    await controller.modifierPreferences({ user: { id: 41 }, body: { user_id: 99 } }, res, assert.fail);
    assert.equal(res.code, 400);
    assert.equal(called, false);
  } finally { pool.query = original; }
});

test('ne met à jour que les préférences du compte authentifié', async () => {
  const original = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [{ new_messages: false }], rowCount: 1 };
  };
  try {
    const res = response();
    await controller.modifierPreferences({ user: { id: 41 }, body: { new_messages: false } }, res, assert.fail);
    assert.equal(res.code, 200);
    assert.deepEqual(calls[0].params, [41]);
    assert.deepEqual(calls[1].params, [41, false]);
    assert.match(calls[1].sql, /WHERE user_id = \$1/);
  } finally { pool.query = original; }
});

test('refuse les préférences professionnelles sans boutique', async () => {
  const original = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [], rowCount: 0 };
  };
  try {
    const res = response();
    await controller.modifierPreferences({ user: { id: 41 }, body: { seller_customer_messages: false } }, res, assert.fail);
    assert.equal(res.code, 403);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, [41]);
  } finally { pool.query = original; }
});

test('marque comme lue uniquement une notification du compte courant', async () => {
  const original = pool.query;
  let query;
  pool.query = async (sql, params) => { query = { sql, params }; return { rows: [{ id: params[0] }], rowCount: 1 }; };
  try {
    const res = response();
    await controller.marquerLue({ user: { id: 41 }, params: { id: '550e8400-e29b-41d4-a716-446655440000' } }, res, assert.fail);
    assert.equal(res.code, 200);
    assert.deepEqual(query.params, ['550e8400-e29b-41d4-a716-446655440000', 41]);
    assert.match(query.sql, /recipient_user_id = \$2/);
  } finally { pool.query = original; }
});
