const express = require('express');
const { canAccess, filterAccessible } = require('../utils/ownership');
const router = express.Router();
const {
  REPORT_PATH,
} = require('../constants');
const {
  listFiles,
} = require('../utils/file-utils');

router.get('/', (req, res) => {
  listFiles(REPORT_PATH, 'report-', (files) => {
    res.send({
      reports: filterAccessible(req, 'report', files),
    });
  });
});

router.get('/:reportId', (req, res) => {
  const {
    reportId,
  } = req.params;
  if (!canAccess(req, 'report', reportId)) {
    return res.status(404).send({ error: 'Report not found' });
  }
  listFiles(`${REPORT_PATH}${reportId}`, '.csv', (files) => {
    res.send({
      csvFiles: files,
    });
  });
});

module.exports = router;
