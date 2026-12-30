const express = require('express');
const {
  startMMTOnline,
  getMMTStatus,
  stopMMT,
  startMMTOffline,
  startMMTForDataset,
} = require('../mmt/mmt-connector');
const fs = require('fs');
const path = require('path');
const { PCAP_PATH } = require('../constants');
const { identifyUser } = require('../middleware/userAuth');
const { resolveInside } = require('../utils/safePath');

const router = express.Router();

// Attach user identification to enable user-specific PCAP resolution in mmt-connector
router.use(identifyUser);

/* GET home page. */
router.get('/', (req, res) => {
  res.send({
    mmtStatus: getMMTStatus(),
  });
});

router.post('/online', (req, res) => {
  const {
    netInf,
  } = req.body;
  startMMTOnline(netInf, (mmtStatus) => {
    if (mmtStatus.error) {
      res.status(401).send({
        error: mmtStatus.error,
      });
    } else {
      console.log(mmtStatus);
      res.send(mmtStatus);
    }
  });
});

router.post('/offline', (req, res) => {
  const {
    fileName,
    filePath,
    outputSessionId,
  } = req.body;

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
      return startMMTOffline(basename, (mmtStatus) => {
        if (mmtStatus.error) {
          res.status(401).send({ error: mmtStatus.error });
        } else {
          console.log(mmtStatus);
          res.send(mmtStatus);
        }
      }, outputSessionId || null, false, req.userId || null);
    } catch (e) {
      return res.status(401).send({ error: e.message || 'Failed to copy pcap' });
    }
  }

  startMMTOffline(fileName, (mmtStatus) => {
    if (mmtStatus.error) {
      res.status(401).send({
        error: mmtStatus.error,
      });
    } else {
      console.log(mmtStatus);
      res.send(mmtStatus);
    }
  }, outputSessionId || null, false, req.userId || null);
});

router.get('/stop', (req, res) => {
  stopMMT((mmtStatus) => {
    if (!mmtStatus) {
      res.send({
        error: 'No mmt-probe is running',
      });
    } else {
      res.send(mmtStatus);
    }
  });
});

router.post('/dataset', (req, res) => {
  const {
    datasetName,
  } = req.body;
  startMMTForDataset(datasetName, (mmtStatus) => {
    if (mmtStatus.error) {
      res.status(401).send({
        error: mmtStatus.error,
      });
    } else {
      console.log(mmtStatus);
      res.send(mmtStatus);
    }
  });
});

module.exports = router;
