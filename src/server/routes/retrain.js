const express = require('express');
const fs = require('fs');
const path = require('path');
const { publicJobStatus, ownsSession } = require('../utils/ownership');
const { queueRetrain, getJobStatus } = require('../queue/jobQueue');
const { TRAINING_PATH } = require('../constants');

const router = express.Router();

// Retrain folders are trainings/<uuid> (queue/workers.js)
const RETRAIN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** trainings/<retrainId>/ of a retrain the requester may see, or null (unknown, not a retrain, not theirs). */
const retrainDir = (req, retrainId) => {
  if (!RETRAIN_ID.test(String(retrainId))) return null;
  const dir = path.join(TRAINING_PATH, retrainId);
  let config;
  try {
    config = JSON.parse(fs.readFileSync(path.join(dir, 'retrain-config.json'), 'utf8'));
  } catch (e) {
    return null;
  }
  return ownsSession(req, config) ? dir : null;
};

/**
 * POST /api/retrain/offline
 * Queues a retrain of a model on a (possibly poisoned) training set, evaluated on a test set.
 * Body: { modelId, trainingDataset, testingDataset, training_parameters? }
 * Reply: { jobId, queueName: 'model-retraining', position, estimatedWait }; follow the job with
 * GET /api/queue/events/model-retraining/:jobId. Its result has the retrainId.
 */
router.post('/offline', async (req, res) => {
  try {
    const { modelId, trainingDataset, testingDataset, training_parameters } = req.body || {};
    if (!modelId || !trainingDataset || !testingDataset) {
      return res.status(400).json({
        error: 'Missing required parameters',
        message: 'modelId, trainingDataset, and testingDataset are required'
      });
    }
    const jobInfo = await queueRetrain({
      ownerId: req.userId || null,
      modelId,
      trainingDataset,
      testingDataset,
      training_parameters: training_parameters || {},
      priority: 5
    });
    return res.json({
      success: true,
      jobId: jobInfo.jobId,
      queueName: jobInfo.queueName,
      position: jobInfo.position,
      estimatedWait: jobInfo.estimatedWait,
      message: 'Retrain job queued successfully'
    });
  } catch (error) {
    console.error('[Retrain] Error:', error);
    return res.status(500).json({ error: 'Internal server error', message: error.message });
  }
});

/** GET /api/retrain/predictions/:retrainId: predictions.csv of a completed retrain. */
router.get('/predictions/:retrainId', (req, res) => {
  const dir = retrainDir(req, req.params.retrainId);
  const file = dir && path.join(dir, 'predictions.csv');
  if (!file || !fs.existsSync(file)) {
    return res.status(404).json({
      error: 'Predictions file not found',
      message: `No predictions file for retrain ID: ${req.params.retrainId}`
    });
  }
  return res.type('text/plain').send(fs.readFileSync(file, 'utf8'));
});

/** DELETE /api/retrain/:retrainId: removes the folder of a retrain (its owner or an admin). */
router.delete('/:retrainId', async (req, res) => {
  const dir = retrainDir(req, req.params.retrainId);
  if (!dir) return res.status(404).json({ error: `Unknown retrain ${req.params.retrainId}` });
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
    return res.json({ deleted: req.params.retrainId });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

/** GET /api/retrain/job/:jobId: status of a queued retrain job (its owner or an admin). */
router.get('/job/:jobId', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const status = await getJobStatus(req.params.jobId, 'model-retraining');
    if (status.status === 'not-found' || (status.data && !ownsSession(req, status.data))) {
      return res.status(404).json({ status: 'not-found', message: 'Job not found' });
    }
    return res.json(publicJobStatus(req, status));
  } catch (error) {
    return res.status(500).json({ error: 'Failed to get job status', message: error.message });
  }
});

module.exports = router;
