/**
 * HTTPS client for an edge agent. The agent's self-signed certificate is pinned at setup:
 * a connection is accepted only if the server presents exactly that certificate, so the
 * token is never sent to anything else. Requests time out and responses are size-capped.
 */
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');

const MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 512 * 1024 * 1024;

const fingerprint = (pem) => new crypto.X509Certificate(pem).fingerprint256;

function options(edge, method, path, extra = {}) {
  if (!edge.agentCert) throw Object.assign(new Error('edge is not set up yet'), { status: 409 });
  const pinned = fingerprint(edge.agentCert);
  return {
    host: edge.host,
    port: edge.agentPort,
    method,
    path,
    ca: edge.agentCert,
    // The certificate is self-signed for "maip-edge-agent": check the pin instead of the host name
    checkServerIdentity: (host, cert) => (cert.fingerprint256 === pinned
      ? undefined
      : new Error('edge agent certificate does not match the pinned one')),
    headers: { Authorization: `Bearer ${edge.token}`, Accept: 'application/json', ...extra.headers },
    timeout: extra.timeoutMs || 15000,
  };
}

function request(edge, method, path, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {};
    const req = https.request(options(edge, method, path, { headers, timeoutMs }), (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_JSON_BYTES) req.destroy(new Error('edge response too large'));
        else chunks.push(c);
      });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* not JSON */ }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(json);
        const err = new Error(`edge agent: ${(json && json.error) || `HTTP ${res.statusCode}`}`);
        err.status = res.statusCode === 400 ? 400 : 502;
        return reject(err);
      });
    });
    req.on('timeout', () => req.destroy(new Error('edge agent did not answer in time')));
    req.on('error', (e) => reject(Object.assign(e, { status: e.status || 502 })));
    if (payload) req.write(payload);
    req.end();
  });
}

/** Stream one file to `dest`, refusing anything larger than MAX_FILE_BYTES. */
function download(edge, path, dest) {
  return new Promise((resolve, reject) => {
    const req = https.request(options(edge, 'GET', path, { timeoutMs: 120000 }), (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(Object.assign(new Error(`edge agent: HTTP ${res.statusCode}`), { status: res.statusCode }));
      }
      if (Number(res.headers['content-length']) > MAX_FILE_BYTES) {
        req.destroy();
        return reject(new Error('edge file too large'));
      }
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_FILE_BYTES) req.destroy(new Error('edge file too large'));
      });
      res.pipe(out);
      out.on('error', (e) => { req.destroy(); fs.rm(tmp, { force: true }, () => reject(e)); });
      out.on('finish', () => fs.rename(tmp, dest, (e) => (e ? reject(e) : resolve(size))));
      res.on('error', (e) => { out.destroy(); fs.rm(tmp, { force: true }, () => reject(e)); });
    });
    req.on('timeout', () => req.destroy(new Error('edge agent did not answer in time')));
    req.on('error', reject);
    req.end();
  });
}

const enc = encodeURIComponent;

module.exports = {
  fingerprint,
  info: (edge) => request(edge, 'GET', '/info'),
  syncRules: (edge, files) => request(edge, 'PUT', '/rules', { files }, 300000),
  syncProbeConfig: (edge, conf) => request(edge, 'PUT', '/probe-config', { conf }),
  sessions: (edge) => request(edge, 'GET', '/sessions'),
  start: (edge, body) => request(edge, 'POST', '/sessions', body),
  stop: (edge, sessionId, purge = false) => request(edge, 'DELETE', `/sessions/${enc(sessionId)}${purge ? '?purge=1' : ''}`),
  listFiles: (edge, sessionId, since) => request(edge, 'GET', `/sessions/${enc(sessionId)}/files?since=${Number(since) || 0}`),
  download: (edge, sessionId, kind, name, dest) => download(edge, `/sessions/${enc(sessionId)}/files/${enc(kind)}/${enc(name)}`, dest),
};
