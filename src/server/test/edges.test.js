// Edge monitoring: registry, agent (token, pinning, paths) and SSH credential checks. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maip-edge-test-'));
process.env.EDGES_FILE = path.join(tmp, 'edges.json');
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const registry = require('../edge/registry');
const agentClient = require('../edge/agentClient');
const { hostKeyFingerprint, checkCredentials } = require('../edge/provisioner');

test('registry validates input and never returns secrets', () => {
  assert.throws(() => registry.add({ host: 'bad host;rm -rf /', sshUser: 'ubuntu' }), /host/);
  assert.throws(() => registry.add({ host: '10.0.0.5', sshUser: 'root; id' }), /sshUser/);
  assert.throws(() => registry.add({ host: '10.0.0.5', sshUser: 'ubuntu', sshPort: '22 && id' }), /ports/);
  assert.throws(() => registry.add({ host: '10.0.0.5', sshUser: 'ubuntu', agentPort: 70000 }), /ports/);
  assert.throws(() => registry.add({ host: '10.0.0.5', sshUser: 'ubuntu', hostKey: 'abc' }), /hostKey/);

  const e = registry.add({ name: 'gw-1', host: 'edge.example.org', sshUser: 'ubuntu' });
  assert.strictEqual(e.token, undefined);
  assert.strictEqual(e.agentCert, undefined);
  assert.deepStrictEqual([e.sshPort, e.agentPort, e.agentPinned], [22, 8443, false]);
  assert.strictEqual(JSON.stringify(registry.list()).includes(registry.get(e.id).token), false);
  assert.strictEqual(fs.statSync(registry.FILE).mode & 0o777, 0o600, 'edges.json is readable by the owner only');
  assert.throws(() => registry.add({ name: 'gw-1', host: '10.0.0.6', sshUser: 'ubuntu' }), /already exists/);
  assert.ok(registry.remove(e.id));
});

test('SSH credentials are checked and host keys use the OpenSSH format', () => {
  assert.throws(() => checkCredentials({}), /password or a private key/);
  assert.throws(() => checkCredentials({ privateKey: 'hello' }), /private key/);
  assert.strictEqual(checkCredentials({ password: 'pw' }).sudoPassword, 'pw', 'sudo password defaults to the SSH password');
  const fp = hostKeyFingerprint(Buffer.from('key'));
  assert.match(fp, /^SHA256:[A-Za-z0-9+/]{43}$/);
});

// A real agent process on a free port, with its own certificate
const TOKEN = crypto.randomBytes(32).toString('hex');
let agentProc;
let edge;
function makeCert(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-days', '1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-subj', '/CN=maip-edge-agent'],
  { stdio: 'ignore' });
  return fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
}

test.before(async () => {
  const work = path.join(tmp, 'agent');
  const cert = makeCert(path.join(work, 'tls'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  agentProc = spawn(process.execPath, [path.join(__dirname, '../../edge-agent/server.js')], {
    env: { ...process.env, MAIP_AGENT_TOKEN: TOKEN, AGENT_PORT: String(port), AGENT_WORK_DIR: work },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => agentProc.stdout.once('data', resolve));
  edge = { host: '127.0.0.1', agentPort: port, token: TOKEN, agentCert: cert };
});
test.after(() => agentProc.kill());

test('agent needs the token and a pinned certificate', async () => {
  const info = await agentClient.info(edge);
  assert.ok(Array.isArray(info.interfaces));
  await assert.rejects(agentClient.info({ ...edge, token: 'x'.repeat(64) }), /invalid or missing token/);
  const other = makeCert(path.join(tmp, 'other'));
  await assert.rejects(agentClient.info({ ...edge, agentCert: other }), /certificate|self.signed|verify/i);
  await assert.rejects(agentClient.info({ ...edge, agentCert: null }), /not set up/);
});

test('agent rejects unsafe session ids, interfaces and file paths', async () => {
  await assert.rejects(agentClient.start(edge, { sessionId: '../x', iface: 'eth0' }), /invalid sessionId/);
  await assert.rejects(agentClient.start(edge, { sessionId: 's1', iface: 'eth0; reboot' }), /invalid interface/);
  await assert.rejects(agentClient.start(edge, { sessionId: 's1', iface: 'eth0', engine: 'all' }), /engine/);
  const dest = path.join(tmp, 'out.csv');
  await assert.rejects(agentClient.download(edge, 's1', 'probe', '..%2F..%2Fetc%2Fpasswd', dest), /HTTP 400/);
  await assert.rejects(agentClient.download(edge, 's1', 'tls', 'key.pem', dest), /HTTP 400/);
  assert.deepStrictEqual(await agentClient.listFiles(edge, 'nosuch', 0), { files: [], cursor: 0 });
});

test('capture analysis checks the model, runs once at a time and merges the CSV slices', async () => {
  const analysis = require('../edge/analysis');
  const e = registry.add({ name: 'analysis-test', host: '10.0.0.9', sshUser: 'maip' });
  registry.update(e.id, (x) => {
    x.sessions = [{ sessionId: 'a1', reportId: 'report-edge-analysis-test-a1', analysis: { status: 'predicting' } }];
  });
  const stored = () => registry.get(e.id);
  const session = () => stored().sessions[0];
  assert.throws(() => analysis.start(stored(), session(), '../models', 'u1'), /unknown model/);
  assert.throws(() => analysis.start(stored(), session(), 'no-such-model', 'u1'), /unknown model/);
  assert.throws(() => analysis.start(stored(), session(), 'sae-dense-cicids2017.h5', 'u1'), (err) => err.status === 409);

  // A restart leaves running analyses failed, not stuck
  analysis.failInterrupted();
  assert.strictEqual(session().analysis.status, 'failed');

  // Slices are merged oldest first; feature files and subfolders are left out
  const dir = path.join(tmp, 'report');
  fs.mkdirSync(path.join(dir, 'security'), { recursive: true });
  fs.writeFileSync(path.join(dir, '200_1_x.csv'), 'b1\nb2');
  fs.writeFileSync(path.join(dir, '100_0_x.csv'), 'a1\n');
  fs.writeFileSync(path.join(dir, 'old.features.csv'), 'f');
  assert.deepStrictEqual(analysis.probeCsvs(dir), ['100_0_x.csv', '200_1_x.csv']);
  const out = path.join(tmp, 'merged.csv');
  await analysis.mergeCsvs(dir, analysis.probeCsvs(dir), out);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'a1\nb1\nb2\n');
  registry.remove(e.id);
});
