process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/luxea_test';
const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../config/database');
const controller = require('../controllers/navigationBadgeController');

function response() {
  return {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('refuse un curseur invalide sans requête SQL', async () => {
  const original = pool.query;
  let called = false;
  pool.query = async () => { called = true; throw new Error('unexpected query'); };
  try {
    const res = response();
    await controller.lireBadgesNavigation({ user: { id: 41 }, query: { after: 'invalid', after_id: '2' } }, res, assert.fail);
    assert.equal(res.code, 400);
    assert.equal(called, false);
  } finally { pool.query = original; }
});

test('compte les messages et publications du compte authentifié', async () => {
  const original = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (/unread_messages/.test(sql)) return { rows: [{ unread_messages: 4 }] };
    if (/new_publications/.test(sql)) return { rows: [{ new_publications: 3 }] };
    return { rows: [{ id: 72, created_at: '2026-12-22T10:00:00.000Z' }] };
  };
  try {
    const res = response();
    await controller.lireBadgesNavigation({
      user: { id: 41 },
      query: { after: '2026-12-21T10:00:00.000Z', after_id: '60' },
    }, res, assert.fail);
    assert.equal(res.code, 200);
    assert.equal(res.body.unread_messages, 4);
    assert.equal(res.body.new_publications, 3);
    assert.equal(res.body.latest_publication.id, 72);
    assert.deepEqual(calls.find((call) => /new_publications/.test(call.sql)).params, [41, '2026-12-21T10:00:00.000Z', 60]);
    assert.match(calls.find((call) => /unread_messages/.test(call.sql)).sql, /m\.sender_id <> \$1/);
  } finally { pool.query = original; }
});

test('initialise le curseur sans compter les anciennes publications', async () => {
  const original = pool.query;
  pool.query = async (sql) => {
    if (/unread_messages/.test(sql)) return { rows: [{ unread_messages: 0 }] };
    return { rows: [{ id: 72, created_at: '2026-12-22T10:00:00.000Z' }] };
  };
  try {
    const res = response();
    await controller.lireBadgesNavigation({ user: { id: 41 }, query: {} }, res, assert.fail);
    assert.equal(res.code, 200);
    assert.equal(res.body.new_publications, 0);
    assert.equal(res.body.latest_publication.id, 72);
  } finally { pool.query = original; }
});
