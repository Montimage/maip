const { publicJobStatus } = require('../utils/ownership');
const express = require('express');
const {
  getRetrainStatus,
  retrainModel,
} = require('../services/deepLearning');
const { queueRetrain, getJobStatus } = require('../queue/jobQueue');

const router = express.Router();

router.get('/', (req, res) => {
  res.send({
    retrainStatus: getRetrainStatus(),
  });
});

/** Direct (blocking-status) retrain shared by the legacy endpoints; the UI uses POST /offline. */
const retrainDirect = (res, retrainConfig) => {
  if (!retrainConfig) return res.status(400).send({ error: 'Missing retrain configuration. Please read the docs' });
  if (getRetrainStatus().isRunning) {
    return res.status(409).send({ error: 'A retraining process is running. Only one is allowed at a time. Please try again later' });
  }
  return retrainModel(retrainConfig, (status) => (status.error
    ? res.status(400).send({ error: status.error })
    : res.send(status)));
};

router.post('/', (req, res) => retrainDirect(res, (req.body || {}).retrainConfig));

/**
 * POST /api/retrain/offline
 * Queue-based model retraining (non-blocking)
 * Body: { modelId, trainingDataset, testingDataset, training_parameters, useQueue? }
 * IMPORTANT: Must be BEFORE /:modelId route to avoid matching "offline" as modelId
 */
router.post('/offline', async (req, res) => {
  try {
    const { modelId, trainingDataset, testingDataset, training_parameters, useQueue } = req.body || {};
    
    if (!modelId || !trainingDataset || !testingDataset) {
      return res.status(400).json({ 
        error: 'Missing required parameters',
        message: 'modelId, trainingDataset, and testingDataset are required'
      });
    }
    
    // training_parameters is optional
    const params = training_parameters || {};
    
    // Queue-based approach is ENABLED BY DEFAULT
    const shouldUseQueue = useQueue !== undefined ? useQueue : true;
    
    if (shouldUseQueue) {
      // Queue the retrain job
      const jobInfo = await queueRetrain({
        ownerId: req.userId || null,
        modelId,
        trainingDataset,
        testingDataset,
        training_parameters: params,
        priority: 5
      });
      
      return res.json({
        success: true,
        useQueue: true,
        jobId: jobInfo.jobId,
        queueName: jobInfo.queueName,
        position: jobInfo.position,
        estimatedWait: jobInfo.estimatedWait,
        message: 'Retrain job queued successfully'
      });
    }
    
    // Direct processing (blocking) - only if useQueue=false
    
    const retrainConfig = {
      modelId,
      trainingDataset,
      testingDataset,
      training_parameters: params
    };
    
    retrainModel(retrainConfig, (retrainStatus) => {
      if (retrainStatus.error) {
        return res.status(500).json({
          success: false,
          error: retrainStatus.error
        });
      }
      
      res.json({
        success: true,
        useQueue: false,
        retrainId: retrainStatus.retrainId,
        ...retrainStatus,
        message: 'Retrain started (blocking mode)'
      });
    });
    
  } catch (error) {
    console.error('[Retrain] Error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

/**
 * GET /api/retrain/predictions/:retrainId
 * Get predictions from a completed retrain job
 */
router.get('/predictions/:retrainId', async (req, res) => {
  try {
    const { retrainId } = req.params;
    const path = require('path');
    const fs = require('fs');
    const { TRAINING_PATH } = require('../constants');
    
    const predictionsFile = path.join(TRAINING_PATH, retrainId, 'predictions.csv');
    
    if (!fs.existsSync(predictionsFile)) {
      return res.status(404).json({
        error: 'Predictions file not found',
        message: `No predictions file for retrain ID: ${retrainId}`
      });
    }
    
    const predictionsData = fs.readFileSync(predictionsFile, 'utf8');
    res.type('text/plain').send(predictionsData);
  } catch (error) {
    console.error('[Retrain] Error loading predictions:', error);
    res.status(500).json({
      error: 'Failed to load predictions',
      message: error.message
    });
  }
});

/**
 * GET /api/retrain/job/:jobId
 * Get status of a queued retrain job
 * IMPORTANT: Must be BEFORE /:modelId route
 */
router.get('/job/:jobId', async (req, res) => {
  try {
    // Disable caching for job status to get real-time updates
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'Surrogate-Control': 'no-store'
    });
    
    const { jobId } = req.params;
    const status = await getJobStatus(jobId, 'model-retraining');
    if (status.status === 'not-found') return res.status(404).json(status);
    res.json(publicJobStatus(req, status));
  } catch (error) {
    res.status(500).json({
      error: 'Failed to get job status',
      message: error.message
    });
  }
});

/**
 * POST /api/retrain/:modelId
 * Legacy endpoint for backward compatibility
 * Body: { retrainADConfig }
 */
router.post('/:modelId', (req, res) => {
  const { retrainADConfig } = req.body || {};
  retrainDirect(res, retrainADConfig && { modelId: req.params.modelId, ...retrainADConfig });
});

module.exports = router;