const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const Module = require('node:module');

const testSecret = 'lubconnect-test-secret-not-for-production';
process.env.JWT_SECRET = testSecret;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '../services/securitySessions') {
    return {
      verifierSession: async ({ sessionId }) => sessionId === 'active-session' ? { id: sessionId } : null,
      obtenirOuCreerSessionExistante: async () => ({ id: 'legacy-session' }),
      normaliserNomAppareil: (_value, fallback) => fallback,
      normaliserPlateforme: (value) => value,
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const protegerRoute = require('../middleware/authMiddleware');
Module._load = originalLoad;

const creerResponse = () => ({
  statusCode: null,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

const appelerMiddleware = async (authorization) => {
  const req = { headers: {}, get: () => null, ip: '127.0.0.1' };
  if (authorization !== undefined) {
    req.headers.authorization = authorization;
  }

  const res = creerResponse();
  let nextAppele = false;

  await protegerRoute(req, res, () => {
    nextAppele = true;
  });

  return { req, res, nextAppele };
};

test('refuse une requête sans jeton', async () => {
  const { res, nextAppele } = await appelerMiddleware();

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Authentification requise.');
  assert.equal(nextAppele, false);
});

test('refuse un en-tête qui ne suit pas le format Bearer', async () => {
  const { res, nextAppele } = await appelerMiddleware('Basic abc123');

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, "Format d'authentification invalide.");
  assert.equal(nextAppele, false);
});

test('refuse un jeton invalide', async () => {
  const { res, nextAppele } = await appelerMiddleware('Bearer invalide');

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Jeton invalide ou expiré.');
  assert.equal(nextAppele, false);
});

test('refuse un jeton expiré', async () => {
  const token = jwt.sign({ id: 42 }, testSecret, { expiresIn: -1 });
  const { res, nextAppele } = await appelerMiddleware(`Bearer ${token}`);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Jeton invalide ou expiré.');
  assert.equal(nextAppele, false);
});

test('accepte un jeton valide avec une session active et ajoute req.sessionId', async () => {
  const token = jwt.sign({ id: 42, email: 'test@example.com', sid: 'active-session' }, testSecret, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const { req, res, nextAppele } = await appelerMiddleware(`Bearer ${token}`);

  assert.equal(nextAppele, true);
  assert.equal(res.statusCode, null);
  assert.equal(req.user.id, 42);
  assert.equal(req.user.email, 'test@example.com');
  assert.equal(req.sessionId, 'active-session');
  assert.equal(typeof req.user.iat, 'number');
  assert.equal(typeof req.user.exp, 'number');
});

test('refuse un JWT dont la session a été révoquée', async () => {
  const token = jwt.sign({ id: 42, sid: 'revoked-session' }, testSecret, { algorithm: 'HS256', expiresIn: '1h' });
  const { res, nextAppele } = await appelerMiddleware(`Bearer ${token}`);
  assert.equal(res.statusCode, 401);
  assert.equal(nextAppele, false);
});
