const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const testSecret = 'lubconnect-test-secret-not-for-production';
process.env.JWT_SECRET = testSecret;

const protegerRoute = require('../middleware/authMiddleware');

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

const appelerMiddleware = (authorization) => {
  const req = { headers: {} };
  if (authorization !== undefined) {
    req.headers.authorization = authorization;
  }

  const res = creerResponse();
  let nextAppele = false;

  protegerRoute(req, res, () => {
    nextAppele = true;
  });

  return { req, res, nextAppele };
};

test('refuse une requête sans jeton', () => {
  const { res, nextAppele } = appelerMiddleware();

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Authentification requise.');
  assert.equal(nextAppele, false);
});

test('refuse un en-tête qui ne suit pas le format Bearer', () => {
  const { res, nextAppele } = appelerMiddleware('Basic abc123');

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, "Format d'authentification invalide.");
  assert.equal(nextAppele, false);
});

test('refuse un jeton invalide', () => {
  const { res, nextAppele } = appelerMiddleware('Bearer invalide');

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Jeton invalide ou expiré.');
  assert.equal(nextAppele, false);
});

test('refuse un jeton expiré', () => {
  const token = jwt.sign({ id: 42 }, testSecret, { expiresIn: -1 });
  const { res, nextAppele } = appelerMiddleware(`Bearer ${token}`);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, 'Jeton invalide ou expiré.');
  assert.equal(nextAppele, false);
});

test('accepte un jeton valide et ajoute son identité à req.user', () => {
  const token = jwt.sign({ id: 42, email: 'test@example.com' }, testSecret, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const { req, res, nextAppele } = appelerMiddleware(`Bearer ${token}`);

  assert.equal(nextAppele, true);
  assert.equal(res.statusCode, null);
  assert.equal(req.user.id, 42);
  assert.equal(req.user.email, 'test@example.com');
  assert.equal(typeof req.user.iat, 'number');
  assert.equal(typeof req.user.exp, 'number');
});
