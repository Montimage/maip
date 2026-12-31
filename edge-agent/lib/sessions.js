// Live capture sessions. Each runs mmt-probe (features for the AI models) and/or
// mmt_security (rule-based alerts) on one interface, writing CSV files that MAIP pulls:
//   sessions/<id>/probe/*.csv     sessions/<id>/security/*.csv
// Processes are spawned without a shell and stopped by PID.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  SESSIONS_DIR, RULES_DIR, SYNCED_PROBE_CONF, DEFAULT_PROBE_CONF, SECURITY_BIN, MAX_SESSIONS,
} = require('./config');

const VALID_IFACE = /^[A-Za-z0-9_.:-]{1,32}$/;
const VALID_SESSION = /^[A-Za-z0-9_-]{1,64}$/;
const ENGINES = { probe: ['probe'], security: ['security'], both: ['probe', 'security'] };
const KINDS = ['probe', 'security'];

const sessions = new Map();

const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });
const isValidSession = (id) => VALID_SESSION.test(String(id || ''));
const sessionDir = (id) => path.join(SESSIONS_DIR, id);

function startEngine(kind, cmd, args, dir, opts = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const log = fs.openSync(path.join(dir, '..', `${kind}.log`), 'a');
  // Own process group: mmt-probe forks a worker that must be stopped with it
  const child = spawn(cmd, args, { stdio: ['ignore', log, log], detached: true, ...opts });
  fs.closeSync(log);
  const engine = { kind, child, running: true, code: null, error: null };
  child.on('exit', (code) => { engine.running = false; engine.code = code; });
  child.on('error', (err) => { engine.running = false; engine.error = err.message; });
  return engine;
}

function start({ sessionId, iface, engine = 'both' }) {
  if (!isValidSession(sessionId)) throw badRequest('invalid sessionId');
  if (!VALID_IFACE.test(String(iface || ''))) throw badRequest('invalid interface name');
  if (!ENGINES[engine]) throw badRequest('engine must be probe, security or both');
  if (sessions.has(sessionId)) throw badRequest('session already exists');
  if ([...sessions.values()].filter((s) => s.engines.some((e) => e.running)).length >= MAX_SESSIONS) {
    throw badRequest(`at most ${MAX_SESSIONS} sessions can run at once`);
  }

  const dir = sessionDir(sessionId);
  const engines = [];
  if (ENGINES[engine].includes('probe')) {
    const conf = fs.existsSync(SYNCED_PROBE_CONF) ? SYNCED_PROBE_CONF : DEFAULT_PROBE_CONF;
    const out = path.join(dir, 'probe');
    // Rule checking is mmt_security's job here: mmt-probe's embedded copy would also stop a
    // concurrent mmt_security from receiving anything
    engines.push(startEngine('probe', 'mmt-probe', ['-c', conf, '-i', iface, '-X', 'input.mode=ONLINE',
      '-X', 'security.enable=false', '-X', `file-output.output-dir=${out}/`, '-X', 'file-output.sample-file=true'], out));
  }
  if (ENGINES[engine].includes('security')) {
    const out = path.join(dir, 'security');
    // cwd=RULES_DIR so mmt_security loads the rules synced from MAIP (./rules)
    fs.mkdirSync(RULES_DIR, { recursive: true });
    engines.push(startEngine('security', SECURITY_BIN, ['-i', iface, '-f', `${out}/:5`], out, { cwd: RULES_DIR }));
  }
  const session = { sessionId, iface, engine, startedAt: Date.now(), engines };
  sessions.set(sessionId, session);
  return view(session);
}

function view(s) {
  return {
    sessionId: s.sessionId,
    iface: s.iface,
    engine: s.engine,
    startedAt: s.startedAt,
    running: s.engines.some((e) => e.running),
    engines: s.engines.map((e) => ({ kind: e.kind, running: e.running, code: e.code, error: e.error })),
  };
}

const list = () => [...sessions.values()].map(view);

const signalGroup = (pid, sig) => { try { process.kill(-pid, sig); return true; } catch (e) { return false; } };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Stop a tool and its workers: SIGTERM to the group so they write their last files, SIGKILL after 5 s. */
async function terminate(e) {
  const { pid } = e.child;
  if (!pid || !signalGroup(pid, 'SIGTERM')) return;
  for (let i = 0; i < 50 && signalGroup(pid, 0); i++) await sleep(100);
  signalGroup(pid, 'SIGKILL');
}

/** Stop the session's processes once they have written their last files; with purge, also delete the files. */
async function stop(sessionId, purge = false) {
  if (!isValidSession(sessionId)) throw badRequest('invalid sessionId');
  const s = sessions.get(sessionId);
  if (s) await Promise.all(s.engines.map(terminate));
  if (purge) {
    sessions.delete(sessionId);
    fs.rmSync(sessionDir(sessionId), { recursive: true, force: true });
  }
  return { stopped: Boolean(s), purged: purge };
}

/** CSV files modified at or after `since` (epoch ms), for incremental pulls. */
function listFiles(sessionId, since = 0) {
  if (!isValidSession(sessionId)) throw badRequest('invalid sessionId');
  const from = Number(since) || 0;
  const files = [];
  let cursor = from;
  for (const kind of KINDS) {
    const dir = path.join(sessionDir(sessionId), kind);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.csv')) continue;
      const st = fs.statSync(path.join(dir, name));
      if (!st.isFile()) continue;
      const mtime = Math.floor(st.mtimeMs);
      if (mtime >= from) {
        files.push({ kind, name, size: st.size, mtime });
        if (mtime > cursor) cursor = mtime;
      }
    }
  }
  return { files, cursor };
}

/** Absolute path of one output file, or an error for anything outside the session. */
function filePath(sessionId, kind, name) {
  if (!isValidSession(sessionId) || !KINDS.includes(kind) || !/^[\w.-]{1,255}\.csv$/.test(String(name))) {
    throw badRequest('invalid file');
  }
  const p = path.join(sessionDir(sessionId), kind, name);
  if (!fs.existsSync(p)) throw Object.assign(new Error('not found'), { status: 404 });
  return p;
}

function stopAll() {
  return Promise.all([...sessions.values()].map((s) => stop(s.sessionId)));
}

module.exports = { start, list, stop, listFiles, filePath, stopAll };
