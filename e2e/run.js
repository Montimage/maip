#!/usr/bin/env node
/**
 * One command for the e2e tests: npm run e2e [-- [options] [spec ...]]
 *
 *  1. builds the client with authentication off (a Clerk key in src/client/.env would turn it on
 *     and lock the admin pages) and the API on the same origin;
 *  2. starts its own API server (port E2E_API_PORT, Redis E2E_REDIS_URL, no Clerk, no OpenAI,
 *     no retention runs) and its own client server (e2e/serve.js on E2E_CLIENT_PORT);
 *  3. runs Playwright (all specs, or the given ones: `npm run e2e -- rules build`);
 *  4. stops both servers and removes what the tests left: new files in the output folders, the
 *     changes to server/data/*.json, and the test Redis database (FLUSHDB).
 *
 * Options: --no-build (reuse src/client/build), --keep (no cleanup), --headed.
 * Needs Redis, MMT and the Python dependencies like the server itself (PYTHON_CMD is passed on).
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'src/server');
const CLIENT = path.join(ROOT, 'src/client');
const API_PORT = Number(process.env.E2E_API_PORT || 31158);
const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 3100);
// Not the database of a development server: its queue workers would take the test jobs
const REDIS_URL = process.env.E2E_REDIS_URL || 'redis://127.0.0.1:6379/14';
const SERVER_LOG = path.join(__dirname, 'test-results-server.log');

// Folders the server writes to: new files there are test outputs
const OUTPUT_DIRS = [
  'logs', 'mmt/outputs', 'mmt/pcaps/uploads',
  'deep-learning/models', 'deep-learning/trainings', 'deep-learning/predictions',
  'deep-learning/xai', 'deep-learning/attacks',
].map((d) => path.join(SERVER, d));
const DATA_DIR = path.join(SERVER, 'data');

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const specs = args.filter((a) => !a.startsWith('--'))
  .map((s) => (s.endsWith('.js') || s.includes('/') ? s : `tests/${s}.spec.js`));

const log = (...m) => console.log('[e2e]', ...m);
const fail = (msg) => { console.error(`[e2e] ${msg}`); process.exit(1); };

const portFree = (port) => new Promise((resolve) => {
  const srv = net.createServer().once('error', () => resolve(false))
    .once('listening', () => srv.close(() => resolve(true)));
  srv.listen(port, '0.0.0.0');
});

/** Every file and folder under the output folders (to find the new ones afterwards). */
const snapshot = () => {
  const seen = new Set();
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      seen.add(p);
      if (e.isDirectory()) walk(p);
    }
  };
  OUTPUT_DIRS.forEach(walk);
  return seen;
};

const readData = () => {
  const saved = {};
  try {
    for (const f of fs.readdirSync(DATA_DIR)) if (f.endsWith('.json')) saved[f] = fs.readFileSync(path.join(DATA_DIR, f));
  } catch (e) { /* no data folder yet */ }
  return saved;
};

async function buildClient() {
  log('building the client (authentication off) ...');
  const r = spawnSync('npm', ['run', 'build'], {
    cwd: CLIENT,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      REACT_APP_CLERK_PUBLISHABLE_KEY: '', // set but empty: .env cannot fill it in
      REACT_APP_API_URL: '/.',
      CI: 'false',
      GENERATE_SOURCEMAP: 'false',
    },
  });
  if (r.status !== 0) fail('client build failed');
}

/** A Clerk publishable key in the bundle means authentication is on: admin pages would be locked. */
function checkBuildWithoutAuth() {
  const js = path.join(CLIENT, 'build/static/js');
  let files = [];
  try { files = fs.readdirSync(js).filter((f) => f.endsWith('.js')); } catch (e) { fail('no client build: run without --no-build'); }
  const keyed = files.some((f) => /pk_(test|live)_[A-Za-z0-9]{10,}/.test(fs.readFileSync(path.join(js, f), 'utf8')));
  if (keyed) fail('the client build has a Clerk key (sign-in on): build it again without --no-build');
}

function startServer() {
  const out = fs.openSync(SERVER_LOG, 'w');
  const child = spawn(process.execPath, ['src/server/app.js'], {
    cwd: ROOT,
    detached: true, // own process group: stopped with everything it started
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      SERVER_PORT: String(API_PORT),
      REDIS_URL,
      CLERK_SECRET_KEY: '',
      REACT_APP_CLERK_PUBLISHABLE_KEY: '',
      OPENAI_API_KEY: '',
      RETENTION_ENABLED: 'false', // never remove files during the tests
      NODE_ENV: 'test',
    },
  });
  child.on('exit', (code) => { if (!child.stopping) log(`API server exited (code ${code}), see ${SERVER_LOG}`); });
  return child;
}

async function waitForServer(child, timeoutMs = 180_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (child.exitCode !== null) fail(`the API server did not start, see ${SERVER_LOG}`);
    const ready = fs.readFileSync(SERVER_LOG, 'utf8').includes('rules ready');
    if (ready) {
      try {
        const res = await fetch(`http://127.0.0.1:${API_PORT}/health`);
        if (res.ok) return;
      } catch (e) { /* not listening yet */ }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  fail(`the API server was not ready after ${timeoutMs / 1000} s, see ${SERVER_LOG}`);
}

const stopServer = async (child) => {
  if (!child || child.exitCode !== null) return;
  child.stopping = true;
  const exited = new Promise((r) => child.once('exit', r));
  try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { /* gone */ }
  const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* gone */ } }, 10_000);
  await exited;
  clearTimeout(timer);
};

function cleanup(before, data) {
  // new files first, then the new folders (deepest first)
  const added = [...snapshot()].filter((p) => !before.has(p)).sort((a, b) => b.length - a.length);
  let removed = 0;
  for (const p of added) {
    try { fs.rmSync(p, { recursive: true, force: true }); removed += 1; } catch (e) { /* ignore */ }
  }
  for (const [f, content] of Object.entries(data)) fs.writeFileSync(path.join(DATA_DIR, f), content);
  try {
    for (const f of fs.readdirSync(DATA_DIR)) if (f.endsWith('.json') && !data[f]) fs.rmSync(path.join(DATA_DIR, f));
  } catch (e) { /* no data folder */ }
  log(`removed ${removed} test outputs, restored server/data`);
}

async function flushRedis() {
  let Redis;
  try { Redis = require(require.resolve('ioredis', { paths: [ROOT, SERVER] })); } catch (e) {
    log('ioredis not found: test Redis database not flushed'); return;
  }
  const redis = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    await redis.flushdb();
    log(`flushed ${REDIS_URL}`);
  } catch (e) {
    log(`could not flush ${REDIS_URL}: ${e.message}`);
  } finally {
    redis.disconnect();
  }
}

(async () => {
  if (!(await portFree(API_PORT))) fail(`port ${API_PORT} is in use: set E2E_API_PORT`);
  if (!(await portFree(CLIENT_PORT))) fail(`port ${CLIENT_PORT} is in use: set E2E_CLIENT_PORT`);
  if (!flag('--no-build')) await buildClient();
  checkBuildWithoutAuth();

  const before = snapshot();
  const data = readData();
  let server = null;
  let code = 1;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopServer(server);
    if (!flag('--keep')) {
      cleanup(before, data);
      await flushRedis();
    }
  };
  process.once('SIGINT', async () => { await stop(); process.exit(130); });

  try {
    await flushRedis(); // no jobs left by an earlier run
    log(`starting the API server on port ${API_PORT} (log: ${path.relative(ROOT, SERVER_LOG)}) ...`);
    server = startServer();
    await waitForServer(server);
    log(`running Playwright ${specs.length ? specs.join(' ') : '(all specs)'} ...`);
    const pw = spawnSync('npx', ['playwright', 'test', ...specs, ...(flag('--headed') ? ['--headed'] : [])], {
      cwd: __dirname,
      stdio: 'inherit',
      env: {
        ...process.env,
        E2E_API_URL: `http://127.0.0.1:${API_PORT}`,
        E2E_BASE_URL: '',
        E2E_CLIENT_PORT: String(CLIENT_PORT),
        E2E_STRICT_SERVERS: '1', // never reuse a client server already on the port
      },
    });
    code = pw.status === null ? 1 : pw.status;
  } finally {
    await stop();
  }
  process.exit(code);
})().catch((e) => fail(e.stack || e.message));
