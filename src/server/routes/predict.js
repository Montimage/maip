const express = require('express');
const { setOwner, canAccess, ownsSession, publicJobStatus } = require('../utils/ownership');
const { listNetworkInterfaces } = require('../utils/utils');
const { queuePrediction, getJobStatus } = require('../queue/jobQueue');
const { v4: uuidv4 } = require('uuid');

const router = express.Router();

router.get('/interfaces', (req, res) => {
  const networkInterfaces = listNetworkInterfaces();
  const ipv4Addresses = Object.keys(networkInterfaces).reduce((addresses, interfaceName) => {
    const ipv4Interface = networkInterfaces[interfaceName].find((interface) => interface.family === 'IPv4');

    if (ipv4Interface) {
      addresses.push(`${interfaceName} - ${ipv4Interface.address}`);
    }

    return addresses;
  }, []);

  console.log(ipv4Addresses);

  res.send({
    interfaces: ipv4Addresses,
  });
});

/**
 * POST /api/predict/offline
 * Queues a prediction of an MMT report: { predictionId, jobId, queueName: 'prediction', ... }
 * Body: { modelId: string, reportId: string, reportFileName: string }
 */
router.post('/offline', async (req, res) => {
  try {
    const { modelId, reportId, reportFileName } = req.body || {};
    
    if (reportId && !canAccess(req, 'report', reportId)) {
      return res.status(404).json({ error: 'Report not found' });
    }
    if (!modelId || !reportId || !reportFileName) {
      return res.status(400).json({ 
        error: 'Missing required parameters',
        message: 'modelId, reportId, and reportFileName are required'
      });
    }
    
    
    // Generate unique prediction ID
    const predictionId = `predict-${Date.now()}-${uuidv4().substring(0, 8)}`;
    
    // Queue the prediction job
    setOwner('prediction', predictionId, req.userId);
    const jobInfo = await queuePrediction({
      ownerId: req.userId,
      modelId,
      reportId,
      reportFileName,
      predictionId,
      priority: 5
    });
    
    return res.json({
      success: true,
      predictionId,
      jobId: jobInfo.jobId,
      queueName: jobInfo.queueName,
      position: jobInfo.position,
      estimatedWait: jobInfo.estimatedWait,
      message: 'Prediction job queued successfully'
    });
    
  } catch (error) {
    console.error('[Prediction] Error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

/**
 * GET /api/predict/job/:jobId
 * Get status of a queued prediction job
 */
router.get('/job/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    const status = await getJobStatus(jobId, 'prediction');
    if (status.status === 'not-found') return res.status(404).json(status);
    if (!ownsSession(req, status.data)) return res.status(404).json({ error: 'Job not found' });
    const publicStatus = publicJobStatus(req, status);
    res.json(publicStatus);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to get job status',
      message: error.message
    });
  }
});

module.exports = router;
