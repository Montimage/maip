/**
 * Queue Management API Routes
 * 
 * Endpoints for managing job queues for 30+ concurrent users
 */

const express = require('express');
const { ownsSession, publicJobStatus } = require('../utils/ownership');
const router = express.Router();

const {
  queueAttack,
  getJobStatus,
  getQueueStats,
} = require('../queue/jobQueue');

/**
 * @route POST /api/queue/attack
 * @desc Queue an adversarial attack job
 * @body { modelId, selectedAttack, poisoningRate, targetClass, priority }
 */
router.post('/attack', async (req, res) => {
  try {
    const { modelId, selectedAttack, poisoningRate, targetClass, priority } = req.body;
    
    if (!modelId || !selectedAttack || poisoningRate === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Missing required fields: modelId, selectedAttack, poisoningRate'
      });
    }
    
    const result = await queueAttack({
      ownerId: req.userId,
      modelId,
      selectedAttack,
      poisoningRate,
      targetClass,
      priority: priority || 5
    });
    
    res.json({
      success: true,
      message: 'Attack job queued',
      ...result
    });
    
  } catch (error) {
    console.error('[Queue API] Attack queueing error:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * @route GET /api/queue/status/:queueName/:jobId
 * @desc Get status of a specific job
 */
router.get('/status/:queueName/:jobId', async (req, res) => {
  try {
    const { queueName, jobId } = req.params;
    
    const status = await getJobStatus(jobId, queueName);
    if (status.status === 'not-found') return res.status(404).json({ success: false, ...status });
    // Job ids are sequential: only the job's owner (or an admin) may read it
    if (status.data && !ownsSession(req, status.data)) {
      return res.status(404).json({ success: false, message: 'Job not found' });
    }
    const publicStatus = publicJobStatus(req, status);
    res.json({
      success: true,
      ...publicStatus
    });
    
  } catch (error) {
    console.error('[Queue API] Status check error:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * @route GET /api/queue/stats
 * @desc Get statistics for all queues
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = await getQueueStats();
    
    res.json({
      success: true,
      stats,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('[Queue API] Stats error:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * @route GET /api/queue/health
 * @desc Health check for queue system
 */
router.get('/health', async (req, res) => {
  try {
    const stats = await getQueueStats();
    
    const isHealthy = stats.total.failed < 10; // Arbitrary threshold
    
    res.status(isHealthy ? 200 : 503).json({
      success: isHealthy,
      status: isHealthy ? 'healthy' : 'degraded',
      queues: {
        featureExtraction: {
          active: stats.featureExtraction.active,
          waiting: stats.featureExtraction.waiting,
          workers: stats.featureExtraction.workers
        },
        prediction: {
          active: stats.prediction.active,
          waiting: stats.prediction.waiting,
          workers: stats.prediction.workers
        }
      },
      total: stats.total,
      timestamp: new Date().toISOString()
    });
    
  } catch (error) {
    console.error('[Queue API] Health check error:', error);
    res.status(503).json({
      success: false,
      status: 'unhealthy',
      message: error.message
    });
  }
});

module.exports = router;
