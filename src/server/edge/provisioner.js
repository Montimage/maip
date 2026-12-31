/**
 * Sets up (or removes) the MAIP agent on an edge device over SSH.
 *
 * Setup, over one SSH connection:
 *   1. check the SSH host key (fingerprint given at registration, else recorded now
 *      and checked on every later connection),
 *   2. make sure Docker works for the SSH user (directly, with passwordless sudo, or with
 *      the sudo password given for this call); install docker.io with apt if it is missing,
 *   3. upload the build context (edge-agent/ + MMT packages), build the image on the edge,
 *   4. start the container with a new token (passed in a 600 env file, deleted afterwards),
 *   5. read and pin the agent's TLS certificate.
 *
 * SSH credentials (password or private key, passphrase, sudo password) are used for this
 * call only: they are never stored or logged. Every remote command is built from constants
 * and validated numbers, never from user text.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Client } = require('ssh2');
const registry = require('./registry');
const { fingerprint } = require('./agentClient');

const AGENT_SRC = path.join(__dirname, '..', '..', '..', 'edge-agent');
const PACKAGES_DIR = path.join(__dirname, '..', 'mmt-packages');
const IMAGE = 'maip-edge-agent';
const CONTAINER = 'maip-edge-agent';
const VOLUME = 'maip-edge-agent';
const MAX_OUTPUT = 1024 * 1024;

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const busy = new Set();

/** Validate the per-call credentials; nothing here is ever persisted. */
function checkCredentials(creds = {}) {
  const c = {};
  for (const k of ['password', 'privateKey', 'passphrase', 'sudoPassword']) {
    if (creds[k] === undefined || creds[k] === null || creds[k] === '') continue;
    if (typeof creds[k] !== 'string' || creds[k].length > 16384) throw fail(`${k} must be a string`);
    c[k] = creds[k];
  }
  if (!c.password && !c.privateKey) throw fail('give the SSH password or a private key');
  if (c.privateKey && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(c.privateKey)) {
    throw fail('privateKey must be a PEM/OpenSSH private key');
  }
  if (!c.sudoPassword && c.password) c.sudoPassword = c.password;
  return c;
}

/** OpenSSH-style fingerprint of a raw host key: SHA256:<base64 without padding>. */
const hostKeyFingerprint = (key) => `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;

function connect(edge, creds) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let seen = null;
    conn.on('ready', () => resolve({ conn, hostKey: seen }));
    conn.on('error', (e) => reject(fail(
      seen && edge.hostKey && seen !== edge.hostKey
        ? `SSH host key mismatch: expected ${edge.hostKey}, got ${seen}`
        : `SSH connection failed: ${e.message}`,
      502,
    )));
    conn.connect({
      host: edge.host,
      port: edge.sshPort,
      username: edge.sshUser,
      password: creds.password,
      privateKey: creds.privateKey,
      passphrase: creds.passphrase,
      readyTimeout: 20000,
      hostVerifier: (key) => {
        seen = hostKeyFingerprint(key);
        return !edge.hostKey || seen === edge.hostKey;
      },
    });
  });
}

/** Run a command; `stdin` feeds sudo -S. Never rejects on a non-zero exit. */
function exec(conn, cmd, { stdin, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(fail(`SSH command failed: ${err.message}`, 502));
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { stream.close(); reject(fail(`timed out: ${cmd.split(' ').slice(0, 3).join(' ')}`, 504)); }, timeoutMs);
      stream.on('data', (d) => { if (stdout.length < MAX_OUTPUT) stdout += d; });
      stream.stderr.on('data', (d) => { if (stderr.length < MAX_OUTPUT) stderr += d; });
      stream.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
      if (stdin !== undefined) stream.end(`${stdin}\n`);
    });
  });
}

/** Decide how to call Docker (and sudo) as this SSH user. */
async function privileges(conn, creds) {
  if ((await exec(conn, 'docker info >/dev/null 2>&1')).code === 0) return { docker: 'docker', sudo: null };
  if ((await exec(conn, 'sudo -n true 2>/dev/null')).code === 0) return { docker: 'sudo -n docker', sudo: { prefix: 'sudo -n ' } };
  if (creds.sudoPassword) {
    const s = { prefix: "sudo -S -p '' ", stdin: creds.sudoPassword };
    if ((await exec(conn, `${s.prefix}true`, { stdin: s.stdin })).code === 0) return { docker: `${s.prefix}docker`, sudo: s };
  }
  throw fail('the SSH user cannot run Docker: add it to the docker group, allow passwordless sudo, or give the sudo password');
}

function makeRunner(conn) {
  return async (cmd, what, opts = {}) => {
    const r = await exec(conn, cmd, opts);
    if (r.code !== 0) {
      const detail = (r.stderr || r.stdout).trim().split('\n').slice(-15).join('\n');
      throw fail(`${what} failed on the edge (exit ${r.code}): ${detail}`, 502);
    }
    return r.stdout;
  };
}

function sftpPut(conn, data, remote, mode) {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => {
      if (err) return reject(fail(`SFTP failed: ${err.message}`, 502));
      sftp.writeFile(remote, data, { mode }, (e) => {
        sftp.end();
        return e ? reject(fail(`upload failed: ${e.message}`, 502)) : resolve();
      });
    });
  });
}

/** Build context as a .tgz buffer: Dockerfile, entrypoint.sh, server.js, lib/, packages/*.deb. */
function buildContext() {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'maip-agent-ctx-'));
  try {
    for (const f of ['Dockerfile', 'entrypoint.sh', 'server.js']) fs.copyFileSync(path.join(AGENT_SRC, f), path.join(stage, f));
    fs.cpSync(path.join(AGENT_SRC, 'lib'), path.join(stage, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(stage, 'packages'));
    for (const deb of fs.readdirSync(PACKAGES_DIR).filter((f) => f.endsWith('.deb'))) {
      fs.copyFileSync(path.join(PACKAGES_DIR, deb), path.join(stage, 'packages', deb));
    }
    return execFileSync('tar', ['czf', '-', '-C', stage, '.'], { maxBuffer: 256 * 1024 * 1024 });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function withEdge(id, creds, fn) {
  const edge = registry.get(id);
  if (!edge) throw fail('edge not found', 404);
  if (busy.has(id)) throw fail('a setup is already running for this edge', 409);
  const c = checkCredentials(creds);
  busy.add(id);
  let conn;
  try {
    const session = await connect(edge, c);
    conn = session.conn;
    if (!edge.hostKey) registry.update(id, (e) => { e.hostKey = session.hostKey; });
    return await fn({ edge: registry.get(id), conn, creds: c, run: makeRunner(conn) });
  } finally {
    busy.delete(id);
    if (conn) conn.end();
  }
}

async function provision(id, creds) {
  return withEdge(id, creds, async ({ edge, conn, creds: c, run }) => {
    const steps = [];
    let priv;
    try {
      priv = await privileges(conn, c);
    } catch (e) {
      // Docker missing: install it with apt when the user may use sudo
      if ((await exec(conn, 'command -v docker >/dev/null 2>&1')).code === 0) throw e;
      if ((await exec(conn, 'command -v apt-get >/dev/null 2>&1')).code !== 0) throw fail('Docker is not installed on the edge (and apt-get is not available): install Docker first');
      const sudo = (await exec(conn, 'sudo -n true 2>/dev/null')).code === 0
        ? { prefix: 'sudo -n ' }
        : { prefix: "sudo -S -p '' ", stdin: c.sudoPassword };
      if (!sudo.stdin && sudo.prefix.includes('-S')) throw fail('installing Docker needs sudo: give the sudo password');
      await run(`${sudo.prefix}apt-get update -qq`, 'apt-get update', { stdin: sudo.stdin, timeoutMs: 600000 });
      await run(`${sudo.prefix}env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io`, 'installing docker.io', { stdin: sudo.stdin, timeoutMs: 900000 });
      await exec(conn, `${sudo.prefix}systemctl enable --now docker`, { stdin: sudo.stdin });
      steps.push('installed docker.io');
      priv = { docker: `${sudo.prefix}docker`, sudo };
    }
    const opts = { stdin: priv.sudo && priv.sudo.stdin };
    const docker = priv.docker;

    const dir = (await run('mktemp -d /tmp/maip-agent.XXXXXXXX', 'mktemp')).trim();
    if (!/^\/tmp\/maip-agent\.[A-Za-z0-9]{8}$/.test(dir)) throw fail('unexpected temporary directory on the edge', 502);
    try {
      await sftpPut(conn, buildContext(), `${dir}/context.tgz`, 0o600);
      await run(`tar xzf ${dir}/context.tgz -C ${dir}`, 'extracting the build context');
      await run(`${docker} build -q -t ${IMAGE} ${dir}`, 'docker build', { ...opts, timeoutMs: 1800000 });
      steps.push('built the agent image');

      // New token on every setup; it reaches the edge only inside the 600 env file
      const token = crypto.randomBytes(32).toString('hex');
      await sftpPut(conn, `MAIP_AGENT_TOKEN=${token}\nAGENT_PORT=${edge.agentPort}\n`, `${dir}/agent.env`, 0o600);
      await exec(conn, `${docker} rm -f ${CONTAINER}`, opts);
      await run(`${docker} run -d --name ${CONTAINER} --init --restart unless-stopped --network host `
        + `--cap-add NET_RAW --cap-add NET_ADMIN --env-file ${dir}/agent.env -v ${VOLUME}:/var/lib/maip-agent ${IMAGE}`, 'docker run', opts);
      registry.update(edge.id, (e) => { e.token = token; });
      steps.push('started the agent');
    } finally {
      await exec(conn, `rm -rf ${dir}`);
    }

    // Pin the certificate the agent generated in its volume
    let cert = null;
    for (let i = 0; i < 20 && !cert; i++) {
      const r = await exec(conn, `${docker} exec ${CONTAINER} cat /var/lib/maip-agent/tls/cert.pem`, opts);
      if (r.code === 0 && r.stdout.includes('BEGIN CERTIFICATE')) cert = r.stdout.trim();
      else await new Promise((ok) => setTimeout(ok, 1500));
    }
    if (!cert) {
      const logs = await exec(conn, `${docker} logs --tail 20 ${CONTAINER}`, opts);
      throw fail(`the agent did not start: ${(logs.stdout + logs.stderr).trim().slice(-800)}`, 502);
    }
    const updated = registry.update(edge.id, (e) => {
      e.agentCert = cert;
      e.provisionedAt = Date.now();
    });
    return { steps, hostKey: updated.hostKey, agentFingerprint: fingerprint(cert) };
  });
}

async function uninstall(id, creds) {
  return withEdge(id, creds, async ({ edge, conn, creds: c }) => {
    const { docker, sudo } = await privileges(conn, c);
    const opts = { stdin: sudo && sudo.stdin };
    await exec(conn, `${docker} rm -f ${CONTAINER}`, opts);
    await exec(conn, `${docker} volume rm ${VOLUME}`, opts);
    await exec(conn, `${docker} image rm ${IMAGE}`, opts);
    registry.update(edge.id, (e) => {
      e.agentCert = null;
      e.provisionedAt = null;
      e.versions = null;
    });
    return { removed: true };
  });
}

module.exports = { provision, uninstall, hostKeyFingerprint, checkCredentials };
