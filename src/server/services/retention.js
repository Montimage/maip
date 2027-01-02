/**
 * Retention of generated outputs: removes what jobs leave on disk once it is older than the
 * retention of its kind, so the disk does not fill up. Runs at startup and every
 * RETENTION_INTERVAL_HOURS (GET /api/retention shows the settings and the last run, POST
 * /api/retention/run runs it now, ?dryRun=1 lists without deleting).
 *
 * Only generated items are touched, recognised by their names (and, for MMT reports, by their
 * owner or a marker file): never the models, their training folders, the committed demo reports,
 * uploaded pcaps, nor the shared results of the sample pcaps (bounded by the number of samples).
 *
 * Retention in days per kind, from RETENTION_<KIND>_DAYS (else RETENTION_DAYS, else the default
 * below); 0 keeps that kind forever. RETENTION_ENABLED=false turns the periodic runs off.
 */
const fs = require('fs');
const path = require('path');
const {
  LOG_PATH, REPORT_PATH, PREDICTION_PATH, TRAINING_PATH, XAI_PATH, ATTACKS_PATH, MODEL_PATH,
} = require('../constants');
const { getOwner } = require('../utils/ownership');
const { sharedItems } = require('../utils/sampleCache');

const DAY_MS = 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SUFFIX = /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marker written in the MMT reports made by the queue workers (see queue/workers.js). */
const GENERATED_MARKER = '.maip-generated';

const listDir = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return [];
  }
};
const exists = (p) => fs.existsSync(p);
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
};

/**
 * Kinds of generated items: each lists its candidates as { path, name } (files or folders);
 * days is the default retention.
 */
const KINDS = {
  // deep-learning/predictions/predict-<ts>-<id>/
  predictions: {
    days: 14,
    list: () => listDir(PREDICTION_PATH)
      .filter((e) => e.isDirectory() && e.name.startsWith('predict-'))
      .map((e) => path.join(PREDICTION_PATH, e.name)),
  },
  // mmt/outputs/report-*/: DPI and feature runs, and the reports of POST /api/mmt/offline
  reports: {
    days: 30,
    list: (ctx) => listDir(REPORT_PATH)
      .filter((e) => e.isDirectory() && e.name.startsWith('report-'))
      .filter((e) => {
        const id = e.name.slice('report-'.length);
        if (ctx.shared.has(id)) return false;
        if (/^(dpi|session)_\d+_/.test(id)) return true;
        // report-<pcap>-<uuid>: also the naming of the committed demo reports, so only those
        // known to be generated (marker or owner)
        return UUID_SUFFIX.test(id)
          && (exists(path.join(REPORT_PATH, e.name, GENERATED_MARKER)) || !!getOwner('report', e.name));
      })
      .map((e) => path.join(REPORT_PATH, e.name)),
  },
  // mmt/outputs/offline-security_offline_<ts>_<id>/: offline rule-based detection
  security: {
    days: 14,
    list: (ctx) => listDir(REPORT_PATH)
      .filter((e) => e.isDirectory() && /^offline-security_offline_\d+_/.test(e.name))
      .map((e) => path.join(REPORT_PATH, e.name))
      .filter((p) => !ctx.sharedFiles.some((f) => f.startsWith(`${p}${path.sep}`))),
  },
  // deep-learning/trainings/<uuid>/ without a model: retrains, failed builds
  trainings: {
    days: 14,
    list: () => listDir(TRAINING_PATH)
      .filter((e) => e.isDirectory() && UUID.test(e.name) && !exists(path.join(MODEL_PATH, `${e.name}.h5`)))
      .filter((e) => {
        const dir = path.join(TRAINING_PATH, e.name);
        if (exists(path.join(dir, 'retrain-config.json'))) return true;
        const status = readJson(path.join(dir, 'buildingStatus.json'));
        return !!status && status.isRunning === false; // a failed build (not one waiting in the queue)
      })
      .map((e) => path.join(TRAINING_PATH, e.name)),
  },
  // deep-learning/xai/<model>/<jobId>/: results of the queued explanations
  xai: {
    days: process.env.XAI_JOB_DIR_TTL_MS ? Number(process.env.XAI_JOB_DIR_TTL_MS) / DAY_MS : 7,
    list: () => listDir(XAI_PATH).filter((m) => m.isDirectory()).flatMap((m) => listDir(path.join(XAI_PATH, m.name))
      .filter((e) => e.isDirectory() && /^\d+$/.test(e.name))
      .map((e) => path.join(XAI_PATH, m.name, e.name))),
  },
  // deep-learning/attacks/<model>/*_poisoned_dataset*.csv (quick to generate again; the CTGAN
  // samples, slow to generate, are kept)
  attacks: {
    days: 30,
    list: () => listDir(ATTACKS_PATH).filter((m) => m.isDirectory()).flatMap((m) => listDir(path.join(ATTACKS_PATH, m.name))
      .filter((e) => e.isFile() && /_poisoned_dataset.*\.csv$/.test(e.name))
      .map((e) => path.join(ATTACKS_PATH, m.name, e.name))),
  },
  // logs/*.log of the jobs (not the server log)
  logs: {
    days: 14,
    list: () => listDir(LOG_PATH)
      .filter((e) => e.isFile() && e.name.endsWith('.log') && e.name !== 'all-logs.log')
      .map((e) => path.join(LOG_PATH, e.name)),
  },
};

const envDays = (name) => {
  const v = process.env[name];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** Retention in days of each kind (0 = forever). */
const settings = () => Object.fromEntries(Object.entries(KINDS).map(([kind, k]) => [
  kind,
  envDays(`RETENTION_${kind.toUpperCase()}_DAYS`) ?? envDays('RETENTION_DAYS') ?? k.days,
]));

/** Last change of a file, or of a folder and the files right inside it. */
const lastChange = (p) => {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return { mtime: st.mtimeMs, bytes: st.size };
  let mtime = st.mtimeMs;
  let bytes = 0;
  const walk = (dir, depth) => {
    for (const e of listDir(dir)) {
      const child = path.join(dir, e.name);
      try {
        const s = fs.statSync(child);
        if (depth === 0) mtime = Math.max(mtime, s.mtimeMs);
        if (e.isDirectory()) walk(child, depth + 1);
        else bytes += s.size;
      } catch (err) { /* removed meanwhile */ }
    }
  };
  walk(p, 0);
  return { mtime, bytes };
};

let lastRun = null;
let running = null;

/**
 * Removes the generated items older than their retention. Resolves with
 * { startedAt, finishedAt, dryRun, days, deleted: { kind: count }, freedBytes, items? (dryRun), errors }.
 */
const runRetention = async ({ dryRun = false, now = Date.now() } = {}) => {
  if (running && !dryRun) return running;
  const task = (async () => {
    const days = settings();
    const shared = sharedItems();
    const ctx = { shared: new Set(shared.sessionIds), sharedFiles: shared.files };
    const result = { startedAt: now, dryRun, days, deleted: {}, freedBytes: 0, errors: [] };
    if (dryRun) result.items = {};
    for (const [kind, k] of Object.entries(KINDS)) {
      result.deleted[kind] = 0;
      if (!days[kind]) continue; // kept forever
      const cutoff = now - days[kind] * DAY_MS;
      let candidates = [];
      try {
        candidates = k.list(ctx);
      } catch (e) {
        result.errors.push(`${kind}: ${e.message}`);
      }
      for (const p of candidates) {
        try {
          const { mtime, bytes } = lastChange(p);
          if (mtime >= cutoff) continue;
          if (dryRun) {
            (result.items[kind] = result.items[kind] || []).push(path.basename(p));
          } else {
            await fs.promises.rm(p, { recursive: true, force: true });
          }
          result.deleted[kind] += 1;
          result.freedBytes += bytes;
        } catch (e) {
          if (e.code !== 'ENOENT') result.errors.push(`${path.basename(p)}: ${e.message}`);
        }
      }
    }
    result.finishedAt = Date.now();
    const total = Object.values(result.deleted).reduce((a, b) => a + b, 0);
    if (total && !dryRun) {
      console.log(`[retention] removed ${total} old outputs (${Math.round(result.freedBytes / 1048576)} MB):`, result.deleted);
    }
    if (!dryRun) lastRun = result;
    return result;
  })();
  if (!dryRun) {
    running = task;
    task.finally(() => { running = null; });
  }
  return task;
};

const INTERVAL_MS = Math.max(1, Number(process.env.RETENTION_INTERVAL_HOURS || 6)) * 3600 * 1000;
let timer = null;

/** Periodic runs: a first one shortly after startup, then every RETENTION_INTERVAL_HOURS. */
const startRetention = () => {
  if (timer || process.env.RETENTION_ENABLED === 'false') return;
  const run = () => runRetention().catch((e) => console.error('[retention] run failed:', e.message));
  setTimeout(run, 60 * 1000).unref();
  timer = setInterval(run, INTERVAL_MS);
  timer.unref();
};

const getRetentionInfo = () => ({
  enabled: process.env.RETENTION_ENABLED !== 'false',
  intervalHours: INTERVAL_MS / 3600000,
  days: settings(),
  lastRun,
});

module.exports = {
  runRetention, startRetention, getRetentionInfo, GENERATED_MARKER, KINDS,
};
