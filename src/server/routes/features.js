const express = require('express');
const { canAccess } = require('../utils/ownership');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const { REPORT_PATH } = require('../constants');
const { identifyUser } = require('../middleware/userAuth');
const { resolvePcapPath } = require('../utils/pcapResolver');

// Apply user identification middleware to all routes
router.use(identifyUser);

const { queueFeatureExtraction } = require('../queue/jobQueue');
const { waitForJob } = require('../queue/jobEvents');

// POST /api/features/extract
// Body: { pcapFile: string, isMalicious?: boolean, wait?: boolean }
// Queued on feature-extraction. wait: false answers at once 202 { queued, jobId, sessionId }: follow
// the job with /api/queue/events|status/feature-extraction/:jobId, its result has
// { sessionId, csvFile, csvContent }. Otherwise the reply is that result once the job is done.
router.post('/extract', async (req, res) => {
  try {
    const { pcapFile, isMalicious, wait } = req.body || {};
    const userId = req.userId; // From identifyUser middleware
    
    if (!pcapFile || typeof pcapFile !== 'string') {
      return res.status(400).send('Missing pcapFile');
    }
    
    // Resolve pcap path from samples or user uploads
    const inputPcap = resolvePcapPath(pcapFile, userId);
    if (!inputPcap || !fs.existsSync(inputPcap)) {
      return res.status(404).send(`PCAP not found: ${pcapFile}`);
    }

    const sessionId = `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const { jobId } = await queueFeatureExtraction({
      pcapFile,
      sessionId,
      isMalicious: isMalicious !== undefined ? isMalicious : null,
      priority: 5,
      userId, // for path resolution
      ownerId: userId,
    });
    if (wait === false) return res.status(202).json({ ok: true, queued: true, jobId, sessionId });

    const status = await waitForJob('feature-extraction', jobId, { timeoutMs: 5 * 60 * 1000 });
    if (status.status === 'completed') {
      return res.json({
        ok: true,
        sessionId: status.result?.sessionId || sessionId, // the report folder is report-<sessionId>
        csvFile: status.result?.csvFile || 'features.csv',
        csvContent: status.result?.csvContent || '',
        queued: true,
        jobId
      });
    }
    if (status.status === 'failed') {
      console.error('[Features] Job failed:', jobId, status.failedReason);
      return res.status(500).send(status.failedReason || 'Feature extraction failed');
    }
    return res.status(408).json({
      ok: false,
      error: 'Feature extraction timeout',
      jobId,
      message: `Job is still processing. Check status with /api/queue/status/feature-extraction/${jobId}`
    });
  } catch (e) {
    console.error('[features] unexpected error:', e);
    res.status(500).send(e.message || 'Unexpected error');
  }
});

// GET /api/features/retrieve/:reportId
// Retrieves previously extracted features from a report directory
router.get('/retrieve/:reportId', async (req, res) => {
  try {
    const { reportId } = req.params;
    if (!reportId || typeof reportId !== 'string') {
      return res.status(400).json({ error: 'Missing reportId parameter' });
    }
    
    if (!canAccess(req, 'report', reportId)) {
      return res.status(404).json({ error: `Report directory not found: ${reportId}` });
    }
    const reportDir = path.join(REPORT_PATH, reportId);
    if (!fs.existsSync(reportDir)) {
      return res.status(404).json({ error: `Report directory not found: ${reportId}` });
    }
    
    // Find the features CSV file
    const files = fs.readdirSync(reportDir);
    const featuresCsv = files.find(f => f.endsWith('.features.csv'));
    
    if (!featuresCsv) {
      return res.status(404).json({ error: 'No features CSV found in report directory' });
    }
    
    const csvPath = path.join(reportDir, featuresCsv);
    const csvContent = fs.readFileSync(csvPath, 'utf8');
    
    // Extract sessionId from reportId (format: report-{sessionId})
    const sessionId = reportId.replace('report-', '');
    
    res.json({
      ok: true,
      sessionId,
      csvFile: featuresCsv,
      csvContent,
    });
  } catch (e) {
    console.error('[features] Error retrieving features:', e);
    res.status(500).json({ error: e.message || 'Failed to retrieve features' });
  }
});

module.exports = router;
