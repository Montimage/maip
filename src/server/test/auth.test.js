// Access control: verified Clerk tokens, roles and the access policy. Run: node --test src/server/test
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

// Configure before loading the middleware (mode is read at load time)
process.env.AUTH_MODE = 'clerk';
process.env.CLERK_JWT_KEY = publicKey.export({ type: 'spki', format: 'pem' });
process.env.ADMIN_USER_IDS = 'user_admin';
process.env.ADMIN_ORG_ID = 'org_admins';
delete process.env.CLERK_SECRET_KEY;
delete process.env.ADMIN_EMAILS;
delete process.env.REACT_APP_ADMIN_EMAILS;

const express = require('express');
const { authenticate } = require('../middleware/userAuth');
const { accessPolicy } = require('../middleware/accessPolicy');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(sub, { expIn = 300, org, key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub, iat: now - 5, nbf: now - 5, exp: now + expIn, sid: 'sess_test', v: 2 };
  if (org) payload.o = org;
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'ins_test', cat: 'cl_B7d4PD111AAA' });
  const body = b64(payload);
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${sig}`;
}

let base;
let server;
test.before(async () => {
  const app = express();
  app.use('/api', authenticate, accessPolicy);
  app.use('/api', (req, res) => res.json({ userId: req.userId, isAdmin: req.isAdmin }));
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function call(method, path, token, headers = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers: h });
  return { status: res.status, body: await res.json() };
}

test('anonymous visitors can read and run offline analysis, nothing more', async () => {
  assert.strictEqual((await call('GET', '/api/models')).status, 200);
  assert.strictEqual((await call('POST', '/api/security/rule-based/offline')).status, 200);
  assert.strictEqual((await call('POST', '/api/pcaps')).status, 401);
  assert.strictEqual((await call('POST', '/api/build')).status, 401);
  assert.strictEqual((await call('POST', '/api/assistant/explain/flow')).status, 401);
});

test('client-supplied identity headers are ignored', async () => {
  const r = await call('GET', '/api/queue/stats', null, { 'x-user-id': 'user_admin', 'x-is-admin': 'true' });
  assert.strictEqual(r.status, 401);
});

test('signed-in users can upload but not use admin endpoints', async () => {
  const t = sign('user_abc');
  const r = await call('POST', '/api/pcaps', t);
  assert.deepStrictEqual([r.status, r.body.userId, r.body.isAdmin], [200, 'user_abc', false]);
  for (const [m, p] of [['POST', '/api/build'], ['DELETE', '/api/models/m1'], ['PUT', '/api/models/m1'],
    ['POST', '/api/online/start'], ['POST', '/api/dpi/start/online'], ['GET', '/api/predict/interfaces'],
    ['POST', '/api/assistant/explain/xai'], ['GET', '/api/queue/stats'], ['POST', '/api/retrain/offline']]) {
    assert.strictEqual((await call(m, p, t)).status, 403, `${m} ${p}`);
  }
});

test('admins by user id or org role', async () => {
  for (const t of [sign('user_admin'), sign('user_x', { org: { id: 'org_admins', rol: 'admin' } })]) {
    const r = await call('POST', '/api/build', t);
    assert.deepStrictEqual([r.status, r.body.isAdmin], [200, true]);
  }
  const member = sign('user_y', { org: { id: 'org_admins', rol: 'member' } });
  assert.strictEqual((await call('POST', '/api/build', member)).status, 403);
});

test('expired, forged and malformed tokens are rejected', async () => {
  assert.strictEqual((await call('GET', '/api/models', sign('user_admin', { expIn: -60 }))).status, 401);
  assert.strictEqual((await call('GET', '/api/models', sign('user_admin', { key: otherKey }))).status, 401);
  assert.strictEqual((await call('GET', '/api/models', 'not.a.token')).status, 401);
});
