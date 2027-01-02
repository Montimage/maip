const express = require('express');
const fs = require('fs');
const path = require('path');
const { canAccess, ownsSession } = require('../utils/ownership');

const router = express.Router();

const {
  getXAIStatus,
  runSHAP,
  runLIME,
  runLIMEForFlow,
  runSHAPForFlow,
  runSHAPQueued,
  runLIMEQueued,
  runSHAPForFlowQueued,
  runLIMEForFlowQueued,
  xaiJobDir,
  XAI_JOB_FILES,
} = require('../services/xai');
const {
  XAI_PATH,
  AD_OUTPUT_LABELS_SHORT,
} = require('../constants');

const getLabelsListXAI = (modelId) => AD_OUTPUT_LABELS_SHORT;

router.get('/', (_, res) => {
  res.send({
    xaiStatus: getXAIStatus(),
  });
});

/**
 * Run an explanation: queued by default, or directly with useQueue:false (the reply is the status
 * at once; poll GET /api/xai). Bad configurations get 400, an unknown model or prediction 404.
 */
const explain = (configKey, runQueued, runDirect, label) => async (req, res) => {
  const config = req.body && req.body[configKey];
  if (!config) return res.status(400).send({ error: `Missing ${label} configuration. Please read the docs` });
  if (config.predictionId && !canAccess(req, 'prediction', config.predictionId)) {
    return res.status(404).send({ error: 'Prediction not found' });
  }
  const statusOf = (msg) => (/does not exist/.test(msg) ? 404 : 400);
  if (req.body.useQueue !== false) {
    try {
      return res.json(await runQueued(config, req.userId || null));
    } catch (error) {
      // validation errors (unknown model, missing fields) are plain Errors; Redis/queue failures are not
      console.error(`[XAI] ${label}:`, error.message);
      return res.status(/does not exist|[Mm]issing|[Uu]nknown|required/.test(error.message) ? statusOf(error.message) : 500)
        .send({ error: error.message });
    }
  }
  return runDirect(config, (status) => (status.error
    ? res.status(statusOf(status.error)).send(status)
    : res.send(status)));
};

router.post('/shap', explain('shapConfig', runSHAPQueued, runSHAP, 'SHAP'));
router.post('/lime', explain('limeConfig', runLIMEQueued, runLIME, 'LIME'));
router.post('/shap/flow', explain('shapFlowConfig', runSHAPForFlowQueued, runSHAPForFlow, 'SHAP flow'));
router.post('/lime/flow', explain('limeFlowConfig', runLIMEForFlowQueued, runLIMEForFlow, 'LIME flow'));

/** Send xai/<model>/<file>, or 404. */
const sendXaiFile = (res, modelId, file, what) => {
  const filePath = path.join(XAI_PATH, path.basename(String(modelId)).replace(/\.h5$/, ''), file);
  if (!fs.existsSync(filePath)) return res.status(404).send(`No ${what} for model ${modelId} yet`);
  return res.sendFile(filePath);
};

/** Per-label explanation file: <label>_<suffix>, with labelId an index in the output labels. */
const labelFile = (suffix, what) => (req, res) => {
  const { modelId, labelId } = req.params;
  const labels = getLabelsListXAI(modelId);
  const label = labels[Number(labelId)];
  if (!label) return res.status(400).send(`Invalid labelId ${labelId}. It should be between 0 and ${labels.length - 1}`);
  return sendXaiFile(res, modelId, `${label}_${suffix}`, what);
};

// Predicted probabilities of the last explained instance (flow-based LIME)
router.get('/lime/instance-probs/:modelId', (req, res) => sendXaiFile(res, req.params.modelId, 'instance_probs.json', 'instance probabilities'));
router.get('/shap/explanations/:modelId/:labelId', labelFile('importance_values.json', 'SHAP values'));
router.get('/lime/explanations/:modelId/:labelId', labelFile('lime_explanations.json', 'LIME explanations'));
router.get('/lime/importance-values/:modelId/:labelId', labelFile('lime_values.json', 'LIME values'));

/**
 * Results of one queued explanation: GET /api/xai/jobs/:jobId/:file, file one of XAI_JOB_FILES
 * (the job result lists those it wrote). 404 for unknown jobs, jobs of other users, and files the
 * job did not write (yet).
 */
router.get('/jobs/:jobId/:file', async (req, res) => {
  const { jobId, file } = req.params;
  if (!XAI_JOB_FILES.includes(file)) {
    return res.status(400).send({ error: `Unknown file ${file}. Expected one of ${XAI_JOB_FILES.join(', ')}` });
  }
  if (!/^\d+$/.test(String(jobId))) return res.status(404).send({ error: 'Job not found' });
  let status;
  try {
    const { getJobStatus } = require('../queue/jobQueue');
    status = await getJobStatus(jobId, 'xai-explanations');
  } catch (error) {
    console.error('[XAI] job files:', error.message);
    return res.status(503).send({ error: 'The job queue is not available' });
  }
  // Job ids are sequential: only the job's owner (or an admin) may read its results
  if (!status || status.status === 'not-found' || !status.data || !ownsSession(req, status.data)) {
    return res.status(404).send({ error: 'Job not found' });
  }
  const filePath = path.join(xaiJobDir(status.data.modelId, jobId), file);
  if (!fs.existsSync(filePath)) {
    return res.status(404).send({ error: `No ${file} for job ${jobId}${status.status === 'completed' ? '' : ` (job ${status.status})`}` });
  }
  res.set('Cache-Control', 'no-store');
  return res.sendFile(filePath);
});

module.exports = router;