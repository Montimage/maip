/**
 * SHAP and LIME explanations, run by the Python worker (xai.py). Each kind can run directly
 * (the route answers at once, the client polls GET /api/xai) or through the XAI queue.
 *
 * Direct runs write xai/<model>/*.json, shared by everyone. Queued jobs also write their own copy
 * to xai/<model>/<jobId>/ (served by GET /api/xai/jobs/:jobId/:file), so users do not read each
 * other's results.
 */
const fs = require('fs');
const path = require('path');
const { LOG_PATH, MODEL_PATH, PREDICTION_PATH, XAI_PATH } = require('../constants');
const python = require('./pythonWorker');

const xaiStatus = {
  isRunning: false, // an explanation is being computed
  config: null, // configuration of the last one
  lastRunAt: null,
  lastError: null,
};

const getXAIStatus = () => xaiStatus;

const modelExists = (modelId) => Boolean(modelId) && fs.existsSync(path.join(MODEL_PATH, path.basename(String(modelId))));

/** Files a queued explanation may write to its job folder (whitelist of GET /api/xai/jobs/:jobId/:file). */
const XAI_JOB_FILES = [
  'Malware_importance_values.json', // SHAP
  'Malware_lime_explanations.json', // LIME, conditions
  'Malware_lime_values.json', // LIME, feature names
  'instance_probs.json', // probabilities of the explained flow / sample
];

const modelDirName = (modelId) => path.basename(String(modelId)).replace(/\.h5$/, '');

/** xai/<model>/<jobId>/: results of one queued explanation. */
const xaiJobDir = (modelId, jobId) => path.join(XAI_PATH, modelDirName(modelId), path.basename(String(jobId)));

const JOB_DIR_TTL_MS = Number(process.env.XAI_JOB_DIR_TTL_MS || 7 * 24 * 3600 * 1000);

/** Delete job folders (numeric names) older than JOB_DIR_TTL_MS; their jobs are gone from Redis long before. */
const pruneXaiJobDirs = () => {
  const now = Date.now();
  let models = [];
  try { models = fs.readdirSync(XAI_PATH, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (e) { return; }
  models.forEach((m) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(XAI_PATH, m.name), { withFileTypes: true }); } catch (e) { return; }
    entries.filter((d) => d.isDirectory() && /^\d+$/.test(d.name)).forEach((d) => {
      const dir = path.join(XAI_PATH, m.name, d.name);
      try {
        if (now - fs.statSync(dir).mtimeMs > JOB_DIR_TTL_MS) fs.rmSync(dir, { recursive: true, force: true });
      } catch (e) { /* ignore */ }
    });
  });
};

/**
 * Worker operation and arguments for an explanation request (xaiType as used by the queue).
 * outDir: folder for this job's own copy of the results (queued jobs).
 */
const xaiJob = (xaiType, config, outDir = null) => {
  const [op, args] = xaiJobArgs(xaiType, config);
  return [op, outDir ? { ...args, out_dir: outDir } : args];
};

const xaiJobArgs = (xaiType, config) => {
  const model = config.modelId;
  switch (xaiType) {
    case 'shap':
      return ['shap', {
        model,
        n_background: config.numberBackgroundSamples,
        n_explained: config.numberExplainedSamples,
        max_display: config.maxDisplay,
      }];
    case 'lime':
      return ['lime', { model, sample_id: config.sampleId, n_features: config.numberFeature }];
    case 'shap-flow':
    case 'lime-flow': {
      if (!config.predictionId || config.sessionId === undefined) {
        throw new Error('predictionId and sessionId are required');
      }
      const predictionDir = path.join(PREDICTION_PATH, path.basename(String(config.predictionId)));
      if (!fs.existsSync(predictionDir)) throw new Error(`The prediction ${config.predictionId} does not exist`);
      return [xaiType === 'shap-flow' ? 'shap_flow' : 'lime_flow', {
        model,
        prediction_dir: predictionDir,
        session_id: String(config.sessionId),
        n_features: config.numberFeature,
        ...(config.direction !== undefined ? { direction: config.direction } : {}),
      }];
    }
    default:
      throw new Error(`Unknown XAI type: ${xaiType}`);
  }
};

const xaiLogFile = (xaiType, modelId) => path.join(LOG_PATH, `xai_${xaiType}_${path.basename(String(modelId))}.log`);

/** Direct run: answer with the status at once, the explanation is computed in the background. */
const runDirect = (xaiType) => (config, callback) => {
  if (!modelExists(config.modelId)) {
    return callback({ error: `The given model file ${config.modelId} does not exist` });
  }
  let job;
  try {
    job = xaiJob(xaiType, config);
  } catch (e) {
    return callback({ error: e.message });
  }
  xaiStatus.isRunning = true;
  xaiStatus.config = config;
  xaiStatus.lastRunAt = Date.now();
  xaiStatus.lastError = null;
  python.runCallback(job[0], job[1], { logFile: xaiLogFile(xaiType, config.modelId) }, (err) => {
    xaiStatus.isRunning = false;
    xaiStatus.lastError = err ? err.message : null;
  });
  return callback(xaiStatus);
};

/** Queued run: returns the job information. */
const runQueued = (xaiType) => async (config, ownerId = null) => {
  const { queueXAI } = require('../queue/jobQueue');
  if (!modelExists(config.modelId)) {
    throw new Error(`The given model file ${config.modelId} does not exist`);
  }
  xaiJob(xaiType, config); // validate before queueing
  const jobInfo = await queueXAI({ xaiType, modelId: config.modelId, config, ownerId });
  return {
    success: true,
    useQueue: true,
    jobId: jobInfo.jobId,
    queueName: jobInfo.queueName,
    position: jobInfo.position,
    estimatedWait: jobInfo.estimatedWait,
    message: `${xaiType.toUpperCase()} explanation queued successfully`,
  };
};

module.exports = {
  getXAIStatus,
  xaiJob,
  xaiJobDir,
  pruneXaiJobDirs,
  XAI_JOB_FILES,
  xaiLogFile,
  runSHAP: runDirect('shap'),
  runLIME: runDirect('lime'),
  runSHAPForFlow: runDirect('shap-flow'),
  runLIMEForFlow: runDirect('lime-flow'),
  runSHAPQueued: runQueued('shap'),
  runLIMEQueued: runQueued('lime'),
  runSHAPForFlowQueued: runQueued('shap-flow'),
  runLIMEForFlowQueued: runQueued('lime-flow'),
};
