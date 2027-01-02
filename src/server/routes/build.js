const express = require('express');
const { queueBuild } = require('../services/deepLearning');

const router = express.Router();

/**
 * Queues a model build: 202 { buildId, jobId, queueName: 'model-training', position, estimatedWait }.
 * The model is models/<buildId>.h5 once the job has completed; follow it with
 * GET /api/queue/events/model-training/:jobId (or /api/queue/status/...). Builds run one at a time.
 */
router.post('/', async (req, res) => {
  const { buildConfig } = req.body || {};
  if (!buildConfig) {
    return res.status(400).send({ error: 'Missing building configuration. Please read the docs' });
  }
  try {
    return res.status(202).send(await queueBuild(buildConfig, req.userId || null));
  } catch (err) {
    if (!err.status) console.error('[build] failed to queue:', err);
    return res.status(err.status || 500).send({ error: err.message });
  }
});

module.exports = router;
