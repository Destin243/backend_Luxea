const test = require("node:test");
const assert = require("node:assert/strict");

process.env.SELLER_MODERATOR_USER_IDS = "42, 77";
const protegerModerateur = require("../middleware/sellerModeratorMiddleware");

const reponse = () => ({
  statusCode: null,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test("laisse passer un compte explicitement autorisé", () => {
  const res = reponse();
  let next = false;
  protegerModerateur({ user: { id: 42 } }, res, () => { next = true; });
  assert.equal(next, true);
  assert.equal(res.statusCode, null);
});

test("refuse un compte absent de l’allowlist", () => {
  const res = reponse();
  let next = false;
  protegerModerateur({ user: { id: 99 } }, res, () => { next = true; });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
  assert.equal(next, false);
});
