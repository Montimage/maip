/**
 * SHAP and LIME explanations, run by the Python worker (xai.py) through the XAI queue.
 *
 * Jobs write xai/<model>/*.json (latest explanation of the model) and their own copy to
 * xai/<model>/<jobId>/ (served by GET /api/xai/jobs/:jobId/:file), so users do not read each
 * other's results.
 */
const fs = require('fs');
const path = require('path');
const { LOG_PATH, MODEL_PATH, PREDICTION_PATH, XAI_PATH } = require('../constants');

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

// Job folders are removed after a week by services/retention.js (kind 'xai')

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
    jobId: jobInfo.jobId,
    queueName: jobInfo.queueName,
    position: jobInfo.position,
    estimatedWait: jobInfo.estimatedWait,
    message: `${xaiType.toUpperCase()} explanation queued successfully`,
  };
};

module.exports = {
  xaiJob,
  xaiJobDir,
  XAI_JOB_FILES,
  xaiLogFile,
  runSHAPQueued: runQueued('shap'),
  runLIMEQueued: runQueued('lime'),
  runSHAPForFlowQueued: runQueued('shap-flow'),
  runLIMEForFlowQueued: runQueued('lime-flow'),
};
