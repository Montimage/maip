// Access control: verified Clerk tokens, roles and the access policy. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

// Configure before loading the middleware (read at load time)
process.env.CLERK_SECRET_KEY = 'sk_test_local';
process.env.ADMIN_USER_IDS = 'user_admin';
delete process.env.REACT_APP_ADMIN_USER_IDS;
process.env.REACT_APP_API_URL = 'https://maip.example.org';
process.env.OWNERSHIP_FILE = require('path').join(require('os').tmpdir(), `maip-ownership-test-${process.pid}.json`);
delete process.env.REACT_APP_ADMIN_EMAILS;
delete process.env.ADMIN_EMAILS;

// Offline stand-in for @clerk/backend: checks signature, expiry and azp like Clerk does,
// using a local key instead of Clerk's published keys
let lastVerifyOptions = null;
const clerkPath = require.resolve('@clerk/backend');
require.cache[clerkPath] = {
  id: clerkPath, filename: clerkPath, loaded: true,
  exports: {
    verifyToken: async (token, options) => {
      lastVerifyOptions = options;
      const [head, body, sig] = String(token).split('.');
      if (!sig) throw new Error('Invalid JWT form');
      if (!crypto.verify('RSA-SHA256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(sig, 'base64url'))) {
        throw new Error('JWT signature is invalid');
      }
      const payload = JSON.parse(Buffer.from(body, 'base64url'));
      if (payload.exp < Date.now() / 1000) throw new Error('JWT is expired');
      if (payload.azp && !(options.authorizedParties || []).includes(payload.azp)) throw new Error('Invalid azp');
      return payload;
    },
  },
};

const express = require('express');
const { authenticate, whoAmI } = require('../middleware/userAuth');
const { accessPolicy } = require('../middleware/accessPolicy');
const { setOwner, canAccess, filterAccessible, ownsSession, publicJobStatus } = require('../utils/ownership');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(sub, { expIn = 300, azp = 'https://maip.example.org', key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub, azp, iat: now - 5, nbf: now - 5, exp: now + expIn, sid: 'sess_test', v: 2 };
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'ins_test', cat: 'cl_B7d4PD111AAA' });
  const body = b64(payload);
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${sig}`;
}

let base;
let server;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', authenticate, accessPolicy);
  app.get('/api/me', whoAmI);
  app.use('/api', (req, res) => res.json({ userId: req.userId, isAdmin: req.isAdmin }));
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
process.on('exit', () => require('fs').rmSync(process.env.OWNERSHIP_FILE, { force: true }));

async function call(method, path, token, headers = {}, body) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body) h['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers: h, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

test('anonymous visitors are read-only', async () => {
  assert.strictEqual((await call('GET', '/api/models')).status, 200);
  assert.strictEqual((await call('GET', '/api/reports')).status, 200);
  assert.strictEqual((await call('POST', '/api/security/rule-based/offline')).status, 401);
  assert.strictEqual((await call('POST', '/api/features/extract')).status, 401);
  assert.strictEqual((await call('POST', '/api/pcaps')).status, 401);
  assert.strictEqual((await call('POST', '/api/build')).status, 401);
  assert.strictEqual((await call('POST', '/api/assistant/explain/flow')).status, 401);
  assert.strictEqual((await call('GET', '/api/edges')).status, 401, 'edge list is admin-only');
});

test('anonymous visitors run DPI and rule-based detection on sample pcaps only', async () => {
  const sample = { pcapFile: 'botnet_honeypot.pcap' };
  // Sample pcap: allowed (the routes then share and cache the result)
  assert.strictEqual((await call('POST', '/api/dpi/start/offline', null, {}, sample)).status, 200);
  assert.strictEqual((await call('POST', '/api/security/rule-based/offline', null, {}, sample)).status, 200);
  // Not a sample, a path, or a server file: sign-in required
  for (const pcapFile of ['not-a-sample.pcap', '../samples/botnet_honeypot.pcap', 'samples/botnet_honeypot.pcap']) {
    assert.strictEqual((await call('POST', '/api/dpi/start/offline', null, {}, { pcapFile })).status, 401, pcapFile);
  }
  assert.strictEqual((await call('POST', '/api/security/rule-based/offline', null, {}, { ...sample, filePath: 'x.pcap' })).status, 401);
  assert.strictEqual((await call('POST', '/api/dpi/start/offline')).status, 401, 'no pcap given');
  // Everything else stays signed-in or admin, even on a sample
  assert.strictEqual((await call('POST', '/api/features/extract', null, {}, sample)).status, 401);
  assert.strictEqual((await call('POST', '/api/predict/offline', null, {}, sample)).status, 401);
  assert.strictEqual((await call('POST', '/api/xai/shap', null, {}, sample)).status, 401);
  assert.strictEqual((await call('POST', '/api/dpi/start/online', null, {}, sample)).status, 401);
});

test('GET /api/me reports the role the server verified', async () => {
  assert.deepStrictEqual((await call('GET', '/api/me')).body, { authEnabled: true, isSignedIn: false, isAdmin: false });
  assert.deepStrictEqual((await call('GET', '/api/me', sign('user_alice'))).body, { authEnabled: true, isSignedIn: true, isAdmin: false });
  assert.deepStrictEqual((await call('GET', '/api/me', sign('user_admin'))).body, { authEnabled: true, isSignedIn: true, isAdmin: true });
  assert.deepStrictEqual((await call('GET', '/api/me', null, { 'x-is-admin': 'true', 'x-user-id': 'user_admin' })).body.isAdmin, false);
  assert.strictEqual((await call('GET', '/api/me', 'not-a-token')).status, 401);
});

test('client-supplied identity headers are ignored', async () => {
  const r = await call('GET', '/api/queue/stats', null, { 'x-user-id': 'user_admin', 'x-is-admin': 'true' });
  assert.strictEqual(r.status, 401);
});

test('signed-in users run offline analyses but not admin endpoints', async () => {
  const t = sign('user_abc');
  const r = await call('POST', '/api/pcaps', t);
  assert.deepStrictEqual([r.status, r.body.userId, r.body.isAdmin], [200, 'user_abc', false]);
  for (const [m, p] of [['POST', '/api/mmt/offline'], ['POST', '/api/dpi/start/offline'],
    ['POST', '/api/security/rule-based/offline'], ['POST', '/api/features/extract'],
    ['POST', '/api/predict/offline'], ['POST', '/api/xai/shap']]) {
    assert.strictEqual((await call(m, p, t)).status, 200, `${m} ${p}`);
  }
  for (const [m, p] of [['POST', '/api/build'], ['DELETE', '/api/models'], ['DELETE', '/api/models/m1'], ['PUT', '/api/models/m1'],
    ['POST', '/api/online/start'], ['POST', '/api/dpi/start/online'], ['GET', '/api/predict/interfaces'],
    ['POST', '/api/assistant/explain/xai'], ['GET', '/api/queue/stats'], ['POST', '/api/retrain/offline'],
    ['POST', '/api/attacks/ctgan/m1'], ['POST', '/api/queue/attack'], ['POST', '/api/dpi/stop'],
    ['POST', '/api/online/stop'], ['GET', '/api/online/status'], ['DELETE', '/api/retrain/r1'],
    ['GET', '/api/retention'], ['POST', '/api/retention/run'],
    ['POST', '/api/security/rule-based/online/stop'], ['GET', '/api/edges'], ['POST', '/api/edges'],
    ['GET', '/api/edges/e1/status'], ['POST', '/api/edges/e1/provision'], ['POST', '/api/edges/e1/sessions'],
    ['DELETE', '/api/edges/e1'], ['GET', '/api/edges/e1/sessions/s1/alerts']]) {
    assert.strictEqual((await call(m, p, t)).status, 403, `${m} ${p}`);
  }
});

test('admins are listed by user id', async () => {
  const r = await call('POST', '/api/build', sign('user_admin'));
  assert.deepStrictEqual([r.status, r.body.isAdmin], [200, true]);
  assert.strictEqual((await call('GET', '/api/edges', sign('user_admin'))).status, 200);
  assert.strictEqual((await call('POST', '/api/build', sign('user_y'))).status, 403);
});

test('expired, forged and malformed tokens are rejected', async () => {
  assert.strictEqual((await call('GET', '/api/models', sign('user_admin', { expIn: -60 }))).status, 401);
  assert.strictEqual((await call('GET', '/api/models', sign('user_admin', { key: otherKey }))).status, 401);
  assert.strictEqual((await call('GET', '/api/models', 'not.a.token')).status, 401);
});

test('tokens issued for another site are rejected', async () => {
  assert.strictEqual((await call('GET', '/api/models', sign('user_admin', { azp: 'https://evil.example' }))).status, 401);
  assert.ok(lastVerifyOptions.authorizedParties.includes('https://maip.example.org'));
  assert.strictEqual(lastVerifyOptions.secretKey, 'sk_test_local');
});

test('users only see their own reports, predictions and jobs', () => {
  const alice = { userId: 'user_alice', isAdmin: false };
  const bob = { userId: 'user_bob', isAdmin: false };
  const admin = { userId: 'user_admin', isAdmin: true };
  setOwner('report', 'report-a', 'user_alice');
  setOwner('prediction', 'p1', 'user_alice');

  assert.ok(canAccess(alice, 'report', 'report-a'));
  assert.ok(!canAccess(bob, 'report', 'report-a'));
  assert.ok(canAccess(admin, 'report', 'report-a'));
  assert.ok(!canAccess(bob, 'prediction', 'p1'));
  assert.ok(canAccess(bob, 'report', 'demo-report'), 'unowned demo items stay public');
  assert.deepStrictEqual(filterAccessible(bob, 'report', ['report-a', 'demo-report']), ['demo-report']);

  assert.ok(ownsSession(alice, { ownerId: 'user_alice' }));
  assert.ok(!ownsSession(bob, { ownerId: 'user_alice' }));
  assert.ok(ownsSession(admin, { ownerId: 'user_alice' }));
  assert.ok(!ownsSession(bob, null));
});

test('job status hides input data and server paths from non-admins', () => {
  const status = { jobId: '1', data: { ownerId: 'user_alice', pcapFile: 'a.pcap' },
    result: { sessionId: 's1', outputDir: '/srv/maip/outputs/s1', count: 3 } };
  const user = publicJobStatus({ userId: 'user_alice', isAdmin: false }, status);
  assert.deepStrictEqual(user, { jobId: '1', result: { sessionId: 's1', count: 3 } });
  const admin = publicJobStatus({ userId: 'user_admin', isAdmin: true }, status);
  assert.strictEqual(admin.result.outputDir, '/srv/maip/outputs/s1');
  assert.strictEqual(admin.data, undefined);
});
