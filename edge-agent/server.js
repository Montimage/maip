/**
 * MAIP edge agent: runs MMT capture on an edge device under the control of a MAIP server.
 *
 * HTTPS only (self-signed certificate, pinned by MAIP during setup). Every route except
 * GET /health needs `Authorization: Bearer <MAIP_AGENT_TOKEN>`. No dependencies: Node core only.
 *
 *   GET    /health                                  liveness (no token)
 *   GET    /info                                    MMT versions, capture capability, interfaces
 *   PUT    /rules                 { files: [{ name, xml }] }   replace and compile the rules
 *   PUT    /probe-config          { conf }                     mmt-probe config used by new sessions
 *   GET    /sessions                                list capture sessions
 *   POST   /sessions              { sessionId, iface, engine } start a capture
 *   DELETE /sessions/:id[?purge=1]                  stop a capture (purge also deletes its files)
 *   GET    /sessions/:id/files?since=<ms>           CSV files changed since a time
 *   GET    /sessions/:id/files/:kind/:name          download one CSV (kind: probe | security)
 */
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');

const config = require('./lib/config');
const sessions = require('./lib/sessions');
const rules = require('./lib/rules');
const system = require('./lib/system');

if (config.TOKEN.length < 32) {
  console.error('[agent] MAIP_AGENT_TOKEN is missing or too short; refusing to start.');
  process.exit(1);
}
fs.mkdirSync(config.SESSIONS_DIR, { recursive: true });

const tokenHash = crypto.createHash('sha256').update(config.TOKEN).digest();
function authorized(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  // Compare hashes so the check takes the same time whatever the input length
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(m[1]).digest(), tokenHash);
}

function send(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': data.length });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > config.MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (e) {
        reject(Object.assign(new Error('invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'https://agent');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const route = `${req.method} /${parts.map((p, i) => (i % 2 === 1 && parts[0] === 'sessions' ? ':x' : p)).join('/')}`;

  if (route === 'GET /health') return send(res, 200, { ok: true });
  if (!authorized(req)) return send(res, 401, { error: 'invalid or missing token' });

  switch (route) {
    case 'GET /info':
      return send(res, 200, {
        versions: system.versions(),
        captureCapable: system.captureCapable(),
        interfaces: system.interfaces(),
      });
    case 'PUT /rules': {
      const { files } = await readJson(req);
      return send(res, 200, rules.syncRules(files));
    }
    case 'PUT /probe-config': {
      const { conf } = await readJson(req);
      if (typeof conf !== 'string' || !conf.trim()) return send(res, 400, { error: 'conf is required' });
      fs.writeFileSync(config.SYNCED_PROBE_CONF, conf, 'utf8');
      return send(res, 200, { ok: true, bytes: conf.length });
    }
    case 'GET /sessions':
      return send(res, 200, { sessions: sessions.list() });
    case 'POST /sessions':
      return send(res, 200, sessions.start(await readJson(req)));
    case 'DELETE /sessions/:x':
      return send(res, 200, await sessions.stop(parts[1], url.searchParams.get('purge') === '1'));
    case 'GET /sessions/:x/files':
      return send(res, 200, sessions.listFiles(parts[1], url.searchParams.get('since')));
    default:
      break;
  }
  // GET /sessions/:id/files/:kind/:name
  if (req.method === 'GET' && parts.length === 5 && parts[0] === 'sessions' && parts[2] === 'files') {
    const p = sessions.filePath(parts[1], parts[3], parts[4]);
    const { size } = fs.statSync(p);
    res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Length': size });
    // The tools rotate files: one deleted after the stat must not crash the agent
    return fs.createReadStream(p).on('error', () => res.destroy()).pipe(res);
  }
  return send(res, 404, { error: 'not found' });
}

const server = https.createServer({
  cert: fs.readFileSync(config.TLS_CERT),
  key: fs.readFileSync(config.TLS_KEY),
  minVersion: 'TLSv1.2',
}, (req, res) => {
  handle(req, res).catch((e) => {
    const status = e.status >= 400 && e.status < 600 ? e.status : 500;
    if (status === 500) console.error('[agent]', e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'agent error' : e.message });
  });
});
server.requestTimeout = 120000;
server.listen(config.PORT, () => console.log(`[agent] HTTPS listening on :${config.PORT}`));

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close();
    sessions.stopAll().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
