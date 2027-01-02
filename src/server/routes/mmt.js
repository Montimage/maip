const express = require('express');
const { getMMTStatus } = require('../services/mmt');
const { queueFeatureExtraction } = require('../queue/jobQueue');
const { resolvePcapPath } = require('../utils/pcapResolver');
const { getUniqueId } = require('../utils/utils');
const fs = require('fs');
const path = require('path');
const { PCAP_PATH } = require('../constants');
const { identifyUser } = require('../middleware/userAuth');
const { resolveInside, isSafeName } = require('../utils/safePath');
const { setOwner, canAccess } = require('../utils/ownership');

const router = express.Router();

// Attach user identification to enable user-specific PCAP resolution in services/mmt.js
router.use(identifyUser);

/* Status of an analysis run (?sessionId=, as returned by POST /offline) */
router.get('/', (req, res) => {
  const { sessionId } = req.query;
  if (!sessionId) return res.status(400).send({ error: 'Missing sessionId' });
  if (!canAccess(req, 'report', `report-${sessionId}`)) return res.status(404).send({ error: 'Unknown session' });
  const run = getMMTStatus(sessionId);
  if (!run) return res.status(404).send({ error: 'Unknown session' });
  return res.send({ mmtStatus: run });
});

/**
 * Queues an mmt-probe analysis of a PCAP into the report folder report-<sessionId>.
 * Body: { fileName } (or { filePath } of an online capture slice, admins), outputSessionId? to
 * name the report. Reply 202: { sessionId, jobId, queueName: 'feature-extraction', position };
 * follow the job with GET /api/queue/events/feature-extraction/:jobId.
 */
router.post('/offline', async (req, res) => {
  const { filePath, outputSessionId } = req.body || {};
  let { fileName } = req.body || {};

  // outputSessionId names the report folder: it must be safe and not someone else's report
  if (outputSessionId !== undefined && outputSessionId !== null) {
    if (!isSafeName(String(outputSessionId))) {
      return res.status(400).send({ error: 'Invalid outputSessionId' });
    }
    if (!canAccess(req, 'report', `report-${outputSessionId}`)) {
      return res.status(403).send({ error: 'Report belongs to another user' });
    }
  }

  try {
    // filePath (online capture slices) is admin-only: it can point anywhere under the pcap folder
    if (filePath && !fileName) {
      if (!req.isAdmin) return res.status(403).send({ error: 'Admin access required for filePath' });
      const src = resolveInside(PCAP_PATH, String(filePath));
      if (!src || !fs.existsSync(src)) return res.status(400).send({ error: 'Invalid filePath' });
      fileName = path.basename(src);
      const dest = path.join(PCAP_PATH, fileName);
      if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
    }
    if (!fileName) return res.status(400).send({ error: 'Missing fileName' });
    if (!resolvePcapPath(String(fileName), req.userId || null)) {
      return res.status(404).send({ error: `The given pcap file ${fileName} does not exist` });
    }
    const sessionId = outputSessionId || `${path.basename(String(fileName))}-${getUniqueId()}`;
    // owner of the report this run creates, at once: GET /api/mmt?sessionId= checks it
    setOwner('report', `report-${sessionId}`, req.userId);
    const job = await queueFeatureExtraction({
      pcapFile: String(fileName),
      sessionId,
      isMalicious: null,
      jobType: 'dpi',
      userId: req.userId || null,
      ownerId: req.userId || null,
      priority: 5,
    });
    return res.status(202).send({ sessionId, ...job });
  } catch (e) {
    return res.status(500).send({ error: e.message || 'Failed to queue the analysis' });
  }
});

module.exports = router;
