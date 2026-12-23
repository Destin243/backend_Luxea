process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:5432/luxea_test';
const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../config/database');
const { modifierLanguePreferee } = require('../controllers/authController');

function response() {
  return {
    code: 200,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('rejette un code de langue non pris en charge sans modifier le compte', async () => {
  const original = pool.query;
  let called = false;
  pool.query = async () => { called = true; throw new Error('unexpected query'); };
  try {
    const res = response();
    await modifierLanguePreferee({ user: { id: 53 }, body: { language: 'ln' } }, res);
    assert.equal(res.code, 400);
    assert.equal(res.body.code, 'UNSUPPORTED_LANGUAGE');
    assert.equal(called, false);
  } finally { pool.query = original; }
});

test('enregistre la langue validée sur le compte du jeton', async () => {
  const original = pool.query;
  let query;
  pool.query = async (sql, params) => { query = { sql, params }; return { rows: [{ preferred_language: 'en' }], rowCount: 1 }; };
  try {
    const res = response();
    await modifierLanguePreferee({ user: { id: 53 }, body: { language: 'en' } }, res);
    assert.equal(res.code, 200);
    assert.deepEqual(query.params, ['en', 53]);
    assert.match(query.sql, /WHERE id = \$2/);
  } finally { pool.query = original; }
});
