/**
 * Registered edge devices, stored in src/server/data/edges.json (file mode 600, on the
 * data volume). SSH credentials are never stored: they are sent with each setup or
 * uninstall request and kept only for that call. What is stored per edge:
 *   - address: host, SSH user and port, agent port (fixed at registration; changing
 *     them means registering the edge again, so the token can't be redirected elsewhere)
 *   - hostKey: SSH host key fingerprint, given at registration or recorded at first setup
 *   - agentCert: the agent's TLS certificate, pinned at setup
 *   - token: the agent's bearer token (never returned by the API)
 *   - sessions: capture sessions and the report each one feeds
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');

const FILE = process.env.EDGES_FILE || path.join(__dirname, '..', 'data', 'edges.json');

const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const USER = /^[a-z_][a-z0-9_.-]{0,31}$/i;
const NAME = /^[\w .-]{1,64}$/;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

const invalid = (msg) => Object.assign(new Error(msg), { status: 400 });

function load() {
  try {
    const list = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  fs.chmodSync(FILE, 0o600);
}

function port(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw invalid('ports must be integers between 1 and 65535');
  return n;
}

/** The edge as the API returns it: no token, no certificate body. */
function publicView(e) {
  if (!e) return null;
  const { token, agentCert, ...rest } = e;
  return { ...rest, agentPinned: Boolean(agentCert) };
}

const list = () => load().map(publicView);
const get = (id) => load().find((e) => e.id === id) || null;

function add({ name, host, sshUser, sshPort, agentPort, hostKey }) {
  host = String(host || '').trim();
  if (!net.isIP(host) && !HOSTNAME.test(host)) throw invalid('host must be an IP address or a host name');
  if (!USER.test(String(sshUser || ''))) throw invalid('sshUser is not a valid user name');
  name = String(name || host).trim();
  if (!NAME.test(name)) throw invalid('name may only contain letters, digits, spaces, dots, dashes and underscores (max 64)');
  if (hostKey && !FINGERPRINT.test(String(hostKey).trim())) {
    throw invalid('hostKey must look like SHA256:... (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub)');
  }
  const edges = load();
  if (edges.some((e) => e.name === name)) throw invalid('an edge with this name already exists');
  const edge = {
    id: crypto.randomUUID(),
    name,
    host,
    sshUser: String(sshUser),
    sshPort: port(sshPort, 22),
    agentPort: port(agentPort, 8443),
    hostKey: hostKey ? String(hostKey).trim() : null,
    token: crypto.randomBytes(32).toString('hex'),
    agentCert: null,
    createdAt: Date.now(),
    provisionedAt: null,
    versions: null,
    sessions: [],
  };
  edges.push(edge);
  save(edges);
  return publicView(edge);
}

/** Apply `fn` to the stored edge and save it. Returns the updated edge (with secrets). */
function update(id, fn) {
  const edges = load();
  const edge = edges.find((e) => e.id === id);
  if (!edge) return null;
  fn(edge);
  save(edges);
  return edge;
}

function remove(id) {
  const edges = load();
  const next = edges.filter((e) => e.id !== id);
  if (next.length === edges.length) return false;
  save(next);
  return true;
}

module.exports = { FILE, list, get, add, update, remove, publicView };
