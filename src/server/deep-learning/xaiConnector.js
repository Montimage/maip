/**
 * SHAP and LIME explanations, run by the Python worker (xai.py). Each kind can run directly
 * (the route answers at once, the client polls GET /api/xai) or through the XAI queue.
 */
const fs = require('fs');
const path = require('path');
const { LOG_PATH, MODEL_PATH, PREDICTION_PATH } = require('../constants');
const python = require('./pythonWorker');

const xaiStatus = {
  isRunning: false, // an explanation is being computed
  config: null, // configuration of the last one
  lastRunAt: null,
  lastError: null,
};

const getXAIStatus = () => xaiStatus;

const modelExists = (modelId) => Boolean(modelId) && fs.existsSync(path.join(MODEL_PATH, path.basename(String(modelId))));

/** Worker operation and arguments for an explanation request (xaiType as used by the queue). */
const xaiJob = (xaiType, config) => {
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
    case 'lime-flow':
      if (!config.predictionId || config.sessionId === undefined) {
        throw new Error('predictionId and sessionId are required');
      }
      return [xaiType === 'shap-flow' ? 'shap_flow' : 'lime_flow', {
        model,
        prediction_dir: path.join(PREDICTION_PATH, path.basename(String(config.predictionId))),
        session_id: String(config.sessionId),
        n_features: config.numberFeature,
        ...(config.direction !== undefined ? { direction: config.direction } : {}),
      }];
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
const runQueued = (xaiType) => async (config) => {
  const { queueXAI } = require('../queue/jobQueue');
  if (!modelExists(config.modelId)) {
    throw new Error(`The given model file ${config.modelId} does not exist`);
  }
  xaiJob(xaiType, config); // validate before queueing
  const jobInfo = await queueXAI({ xaiType, modelId: config.modelId, config });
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
