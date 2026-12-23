const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const requetes = [];
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../config/database') {
    return {
      query: async (sql, params) => {
        requetes.push({ sql, params });
        return { rows: [], rowCount: 0 };
      },
    };
  }
  if (request === '../services/securitySessions') {
    return { journaliserEvenementSecurite: async () => {} };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const securite = require('../controllers/securityController');
Module._load = originalLoad;

const creerResponse = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test('une session appartenant à un autre compte ne peut pas être révoquée', async () => {
  requetes.length = 0;
  const req = {
    params: { sessionId: 'a5133ebf-7f93-4f9a-95b0-a4691f5a5c61' },
    user: { id: 24 },
    sessionId: 'c8f3ac1e-bfe5-4c76-9941-a610aa8ee625',
  };
  const res = creerResponse();
  await securite.revoquerSession(req, res);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(requetes[0].params, [req.params.sessionId, req.user.id]);
  assert.match(requetes[0].sql, /id = \$1 AND user_id = \$2/);
});

test('un événement appartenant à un autre compte ne peut pas être signalé', async () => {
  requetes.length = 0;
  const req = {
    params: { eventId: '88' },
    user: { id: 24 },
    sessionId: 'c8f3ac1e-bfe5-4c76-9941-a610aa8ee625',
  };
  const res = creerResponse();
  await securite.signalerEvenement(req, res);
  assert.equal(res.statusCode, 404);
  assert.deepEqual(requetes[0].params, [88, req.user.id]);
  assert.match(requetes[0].sql, /id = \$1 AND user_id = \$2/);
});
