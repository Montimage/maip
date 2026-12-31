/**
 * Anomaly analysis of an edge capture, on request: merge the mmt-probe CSVs pulled so far and
 * predict on them with a model through the prediction queue (prediction.py extracts the flow
 * features itself).
 * Progress and the result are kept on the session (session.analysis), so the edges list
 * shows them:
 *   { status: 'preparing' | 'predicting' | 'done' | 'failed', modelId, startedAt,
 *     predictionId?, flows?, anomalies?, finishedAt?, error? }
 * The merged CSV goes to REPORT_PATH/<reportId>/analysis/, away from the capture's own CSVs.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const registry = require('./registry');
const { reportDir } = require('./puller');
const { MODEL_PATH, PREDICTION_PATH } = require('../constants');
const { setOwner } = require('../utils/ownership');

const SAFE_ID = /^[\w.-]{1,128}$/;
const RUNNING = ['preparing', 'predicting'];
const POLL_MS = 3000;
const MAX_WAIT_MS = 30 * 60 * 1000;

const httpError = (status, message) => Object.assign(new Error(message), { status });

function setAnalysis(edgeId, sessionId, patch) {
  registry.update(edgeId, (e) => {
    const s = (e.sessions || []).find((x) => x.sessionId === sessionId);
    if (s) s.analysis = { ...(s.analysis || {}), ...patch };
  });
}

/** The capture's mmt-probe CSVs, oldest first (their names start with a timestamp). */
function probeCsvs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.csv') && !f.endsWith('.features.csv'))
    .filter((f) => fs.statSync(path.join(dir, f)).isFile())
    .sort();
}

async function mergeCsvs(dir, files, out) {
  fs.writeFileSync(out, '');
  for (const f of files) {
    // Headerless CSVs: concatenating them gives one valid report
    const data = await fs.promises.readFile(path.join(dir, f));
    await fs.promises.appendFile(out, data);
    if (data.length && data[data.length - 1] !== 0x0a) await fs.promises.appendFile(out, '\n');
  }
}

/**
 * Normal / anomalous / total flow counts written by prediction.py. It writes nothing (and
 * succeeds) when the capture has no IP traffic.
 */
function readStats(predictionId) {
  const file = path.join(PREDICTION_PATH, predictionId, 'stats.csv');
  if (!fs.existsSync(file)) return { normals: 0, anomalies: 0, flows: 0 };
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  const [normals, anomalies, flows] = lines[lines.length - 1].split(',').map(Number);
  return { normals, anomalies, flows };
}

// The queue connects to Redis when loaded: only load it when an analysis runs
const jobQueue = () => require('../queue/jobQueue');

async function waitForJob(jobId) {
  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    const job = await jobQueue().getJobStatus(jobId, 'prediction');
    if (job.status === 'completed') return;
    if (job.status === 'failed' || job.status === 'not-found') {
      throw new Error(job.failedReason || 'prediction failed');
    }
    await new Promise((ok) => setTimeout(ok, POLL_MS));
  }
  throw new Error('prediction did not finish in time');
}

/** Short error text for the UI: the first line, without server paths. */
const shortError = (e) => String((e && e.message) || e).split('\n')[0].replace(/\/\S+\//g, '').slice(0, 200);

async function run(edgeId, session, modelId, userId) {
  const { sessionId, reportId } = session;
  try {
    const dir = reportDir(reportId);
    const files = probeCsvs(dir);
    if (!files.length) throw new Error('no traffic captured yet');
    const work = path.join(dir, 'analysis');
    fs.mkdirSync(work, { recursive: true });
    await mergeCsvs(dir, files, path.join(work, 'capture.csv'));

    const predictionId = `predict-edge-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    setOwner('prediction', predictionId, userId);
    const { jobId } = await jobQueue().queuePrediction({
      ownerId: userId,
      modelId,
      reportId,
      reportFileName: path.join('analysis', 'capture.csv'),
      predictionId,
      priority: 5,
    });
    setAnalysis(edgeId, sessionId, { status: 'predicting', predictionId });
    await waitForJob(jobId);
    setAnalysis(edgeId, sessionId, { status: 'done', ...readStats(predictionId), finishedAt: Date.now() });
  } catch (e) {
    console.error(`[edges] analysis of ${reportId} failed:`, e.message || e);
    setAnalysis(edgeId, sessionId, { status: 'failed', error: shortError(e), finishedAt: Date.now() });
  }
}

/** Starts the analysis in the background; returns the initial state. */
function start(edge, session, modelId, userId) {
  if (typeof modelId !== 'string' || !SAFE_ID.test(modelId) || !fs.existsSync(path.join(MODEL_PATH, modelId))) {
    throw httpError(400, 'unknown model');
  }
  if (session.analysis && RUNNING.includes(session.analysis.status)) {
    throw httpError(409, 'an analysis of this capture is already running');
  }
  const analysis = { status: 'preparing', modelId, startedAt: Date.now() };
  registry.update(edge.id, (e) => {
    const s = (e.sessions || []).find((x) => x.sessionId === session.sessionId);
    if (s) s.analysis = analysis;
  });
  run(edge.id, session, modelId, userId);
  return analysis;
}

/** At startup: analyses cut off by a restart will never finish. */
function failInterrupted() {
  for (const edge of registry.list()) {
    for (const s of edge.sessions || []) {
      if (s.analysis && RUNNING.includes(s.analysis.status)) {
        setAnalysis(edge.id, s.sessionId, { status: 'failed', error: 'interrupted by a server restart', finishedAt: Date.now() });
      }
    }
  }
}

module.exports = { start, failInterrupted, probeCsvs, mergeCsvs };
