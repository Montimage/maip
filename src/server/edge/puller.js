/**
 * Pulls the CSV files of running edge sessions into MAIP's report folder, so the usual
 * pages work on them: REPORT_PATH/<reportId>/*.csv (mmt-probe features, for DPI and
 * prediction) and REPORT_PATH/<reportId>/security/*.csv (mmt_security alerts).
 * MAIP always connects to the edge; the edge never connects back.
 */
const fs = require('fs');
const path = require('path');
const { REPORT_PATH } = require('../constants');
const registry = require('./registry');
const agent = require('./agentClient');

const INTERVAL_MS = 5000;
const SAFE_CSV = /^[\w.-]{1,255}\.csv$/;
const pollers = new Map(); // sessionId -> { timer, busy, cursor, lastError, pulled }

const reportDir = (reportId) => path.join(REPORT_PATH, reportId);

async function pollOnce(edgeId, session, state) {
  const edge = registry.get(edgeId);
  if (!edge) return;
  const { files = [], cursor } = await agent.listFiles(edge, session.sessionId, state.cursor);
  let error = null;
  for (const f of files) {
    if (!SAFE_CSV.test(f.name) || !['probe', 'security'].includes(f.kind)) continue;
    const dir = f.kind === 'security' ? path.join(reportDir(session.reportId), 'security') : reportDir(session.reportId);
    fs.mkdirSync(dir, { recursive: true });
    try {
      await agent.download(edge, session.sessionId, f.kind, f.name, path.join(dir, f.name));
      state.pulled.add(`${f.kind}/${f.name}`);
    } catch (e) {
      // The tools rotate and delete old files: one that vanished since the listing is not an error
      if (e.status !== 404) error = e;
    }
  }
  // Files still being written keep their mtime >= cursor and are pulled again next time;
  // after a failed download keep the old cursor so the file is retried
  if (!error && Number.isFinite(cursor)) state.cursor = cursor;
  state.lastError = error ? error.message : null;
}

function tick(edgeId, session, state) {
  if (state.busy) return Promise.resolve();
  state.busy = true;
  return pollOnce(edgeId, session, state)
    .catch((e) => { state.lastError = e.message; })
    .finally(() => { state.busy = false; });
}

function start(edgeId, session) {
  if (pollers.has(session.sessionId)) return;
  fs.mkdirSync(reportDir(session.reportId), { recursive: true });
  const state = { timer: null, busy: false, cursor: 0, lastError: null, pulled: new Set() };
  state.timer = setInterval(() => tick(edgeId, session, state), INTERVAL_MS);
  pollers.set(session.sessionId, state);
  tick(edgeId, session, state);
}

/** Stop polling after a last full pull. */
async function stop(edgeId, session) {
  const state = pollers.get(session.sessionId);
  if (!state) return;
  clearInterval(state.timer);
  pollers.delete(session.sessionId);
  while (state.busy) await new Promise((ok) => setTimeout(ok, 200));
  state.cursor = 0;
  await tick(edgeId, session, state);
}

function status(sessionId) {
  const s = pollers.get(sessionId);
  return s ? { pulling: true, files: s.pulled.size, lastError: s.lastError } : { pulling: false };
}

/** After a server restart, resume pulling for sessions that were still running. */
function resumeAll() {
  for (const edge of registry.list()) {
    for (const s of edge.sessions || []) if (!s.stoppedAt) start(edge.id, s);
  }
}

module.exports = { start, stop, status, resumeAll, reportDir };
