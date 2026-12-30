const express = require('express');
const {
  getMMTStatus,
  startMMTOffline,
} = require('../mmt/mmt-connector');
const fs = require('fs');
const path = require('path');
const { PCAP_PATH } = require('../constants');
const { identifyUser } = require('../middleware/userAuth');
const { resolveInside, isSafeName } = require('../utils/safePath');
const { setOwner, canAccess } = require('../utils/ownership');

const router = express.Router();

// Attach user identification to enable user-specific PCAP resolution in mmt-connector
router.use(identifyUser);

/* GET home page. */
router.get('/', (req, res) => {
  res.send({
    mmtStatus: getMMTStatus(),
  });
});

router.post('/offline', (req, res) => {
  const {
    fileName,
    filePath,
    outputSessionId,
  } = req.body;

  // outputSessionId names the report folder: it must be safe and not someone else's report
  if (outputSessionId !== undefined && outputSessionId !== null) {
    if (!isSafeName(String(outputSessionId))) {
      return res.status(400).send({ error: 'Invalid outputSessionId' });
    }
    if (!canAccess(req, 'report', `report-${outputSessionId}`)) {
      return res.status(403).send({ error: 'Report belongs to another user' });
    }
  }
  // Record the requester as owner of the report this run creates
  const done = (mmtStatus) => {
    if (mmtStatus.error) return res.status(401).send({ error: mmtStatus.error });
    if (mmtStatus.sessionId) setOwner('report', `report-${mmtStatus.sessionId}`, req.userId);
    return res.send(mmtStatus);
  };

  // filePath (online capture slices) is admin-only: it can point anywhere under the pcap folder
  if (filePath && !req.isAdmin) {
    return res.status(403).send({ error: 'Admin access required for filePath' });
  }

  // If filePath is provided (e.g., /tmp/ndr_xxx.pcap), copy it into PCAP_PATH and use its basename
  if (filePath && !fileName) {
    try {
      // Only files under the pcap directory (e.g. online capture slices)
      const src = resolveInside(PCAP_PATH, String(filePath));
      if (!src || !fs.existsSync(src)) {
        return res.status(400).send({ error: 'Invalid filePath' });
      }
      const basename = path.basename(filePath);
      const dest = path.join(PCAP_PATH, basename);
      if (!fs.existsSync(dest)) {
        fs.copyFileSync(src, dest);
      }
      return startMMTOffline(basename, done, outputSessionId || null, false, req.userId || null);
    } catch (e) {
      return res.status(401).send({ error: e.message || 'Failed to copy pcap' });
    }
  }

  startMMTOffline(fileName, done, outputSessionId || null, false, req.userId || null);
});

module.exports = router;
