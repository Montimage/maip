/**
 * Queue Management API Routes
 * 
 * Endpoints for managing job queues for 30+ concurrent users
 */

const express = require('express');
const { QUEUES, TERMINAL, subscribe } = require('../queue/jobEvents');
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
 * @route GET /api/queue/events/:queueName/:jobId
 * @desc Server-Sent Events: a "status" event (same body as /status) now and on every progress,
 *       completion or failure of the job; the stream ends when the job is completed or failed.
 *       404 for unknown jobs and jobs of other users.
 */
router.get('/events/:queueName/:jobId', async (req, res) => {
  const { queueName, jobId } = req.params;
  if (!QUEUES[queueName]) return res.status(404).json({ success: false, message: `Unknown queue: ${queueName}` });

  let closed = false;
  let unsubscribe = () => {};
  let ping = null;
  const close = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    clearInterval(ping);
    res.end();
  };
  const send = (status) => {
    res.write(`event: status\ndata: ${JSON.stringify(publicJobStatus(req, status))}\n\n`);
    if (res.flush) res.flush(); // compression middleware
    if (TERMINAL.has(status.status)) close();
  };
  // Subscribe before the first read, so that a completion in between is not missed
  let pending = Promise.resolve();
  unsubscribe = subscribe(queueName, jobId, () => {
    pending = pending.then(async () => {
      if (closed) return;
      try { send(await getJobStatus(jobId, queueName)); } catch (e) { close(); }
    });
  });

  let status;
  try {
    status = await getJobStatus(jobId, queueName);
  } catch (e) {
    unsubscribe();
    return res.status(500).json({ success: false, message: e.message });
  }
  if (status.status === 'not-found' || (status.data && !ownsSession(req, status.data))) {
    unsubscribe();
    return res.status(404).json({ success: false, status: 'not-found', message: 'Job not found' });
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx: do not buffer the stream
  });
  ping = setInterval(() => { res.write(': ping\n\n'); if (res.flush) res.flush(); }, 20000);
  req.on('close', close);
  send(status);
  return null;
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
