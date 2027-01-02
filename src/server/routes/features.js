const express = require('express');
const { setOwner, canAccess } = require('../utils/ownership');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const { REPORT_PATH } = require('../constants');
const { extractFeatures } = require('../services/deepLearning');
const { startMMTOffline, getMMTStatus } = require('../services/mmt');
const { identifyUser } = require('../middleware/userAuth');
const { resolvePcapPath } = require('../utils/pcapResolver');

// Apply user identification middleware to all routes
router.use(identifyUser);

// Import queue functions
const {
  queueFeatureExtraction,
  getJobStatus,
} = require('../queue/jobQueue');

// POST /api/features/extract
// Body: { pcapFile: string, isMalicious?: boolean, useQueue?: boolean, wait?: boolean }
// wait: false (queue only) answers at once with { queued, jobId, sessionId }: follow the job with
// /api/queue/events|status/feature-extraction/:jobId, its result has { sessionId, csvFile, csvContent }
// NEW: Queue-based approach (non-blocking) - returns job ID immediately
// OLD: Direct processing (blocking) - waits for completion
router.post('/extract', async (req, res) => {
  try {
    const { pcapFile, isMalicious, useQueue, wait } = req.body || {};
    const userId = req.userId; // From identifyUser middleware
    
    if (!pcapFile || typeof pcapFile !== 'string') {
      return res.status(400).send('Missing pcapFile');
    }
    
    // Resolve pcap path from samples or user uploads
    const inputPcap = resolvePcapPath(pcapFile, userId);
    if (!inputPcap || !fs.existsSync(inputPcap)) {
      return res.status(404).send(`PCAP not found: ${pcapFile}`);
    }

    // Queue-based approach is ENABLED BY DEFAULT for better performance with 30+ users
    const shouldUseQueue = useQueue !== undefined ? useQueue : true;
    
    if (shouldUseQueue) {
      console.log('[Features] Using queue-based processing for:', pcapFile);
      
      const sessionId = `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      
      const result = await queueFeatureExtraction({
        pcapFile,
        sessionId,
        isMalicious: isMalicious !== undefined ? isMalicious : null,
        priority: 5,
        userId: userId, // Pass userId for path resolution
        ownerId: userId,
      });
      
      const jobId = result.jobId;
      if (wait === false) {
        console.log('[Features] Job queued:', jobId);
        return res.status(202).json({ ok: true, queued: true, jobId, sessionId });
      }
      console.log('[Features] Job queued:', jobId, 'Waiting for completion...');
      
      // Poll for job completion (non-blocking for other users, but waits for this request)
      const maxWaitTime = 5 * 60 * 1000; // 5 minutes max
      const pollInterval = 2000; // 2 seconds
      const startTime = Date.now();
      
      const pollJob = async () => {
        while (Date.now() - startTime < maxWaitTime) {
          const status = await getJobStatus(jobId, 'feature-extraction');
          
          if (status.status === 'completed') {
            console.log('[Features] Job completed:', jobId);
            // Return result in the format frontend expects
            // Use the MMT sessionId from the worker result (actual directory name)
            const actualSessionId = status.result?.sessionId || sessionId;
            return res.json({
              ok: true,
              sessionId: actualSessionId,
              csvFile: status.result?.csvFile || 'features.csv',
              csvContent: status.result?.csvContent || '',
              queued: true,
              jobId: jobId
            });
          } else if (status.status === 'failed') {
            console.error('[Features] Job failed:', jobId, status.failedReason);
            return res.status(500).send(status.failedReason || 'Feature extraction failed');
          }
          
          // Still processing, wait and check again
          await new Promise(resolve => setTimeout(resolve, pollInterval));
        }
        
        // Timeout
        return res.status(408).json({
          ok: false,
          error: 'Feature extraction timeout',
          jobId: jobId,
          message: 'Job is still processing. Check status with /api/queue/status/feature-extraction/' + jobId
        });
      };
      
      return pollJob();
    }

    // OLD: Direct processing (blocking) - only if useQueue=false
    console.log('[Features] Using direct processing (blocking) for:', pcapFile);
    startMMTOffline(pcapFile, (status) => {
      if (status && status.error) {
        return res.status(400).send(status.error);
      }
      const { sessionId } = status;
      if (!sessionId) {
        return res.status(500).send('Failed to start MMT offline');
      }
      const startedSessionId = sessionId;
      setOwner('report', `report-${startedSessionId}`, userId);
      const outputDir = path.join(REPORT_PATH, `report-${startedSessionId}`);
      const logFile = path.join(outputDir, `features_${startedSessionId}.log`);
      const intervalMs = 2000;
      const maxAttempts = 150;
      let attempts = 0;
      const poll = setInterval(() => {
        const s = getMMTStatus(startedSessionId);
        const done = !s || !s.isRunning;
        attempts += 1;
        if (done || attempts >= maxAttempts) {
          clearInterval(poll);
          if (!fs.existsSync(outputDir)) {
            return res.status(500).send('Output directory not found');
          }
          extractFeatures(outputDir, isMalicious, logFile)
            .then(({ csvFile, csvContent }) => res.send({ ok: true, sessionId: startedSessionId, csvFile, csvContent }))
            .catch((e) => {
              console.error('[features] Feature extraction failed:', e.message || e);
              res.status(500).send('Feature extraction failed');
            });
        }
      }, intervalMs);
    }, null, false, userId);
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
