const express = require('express');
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
      reports: files,
    });
  });
});

router.get('/:reportId', (req, res) => {
  const {
    reportId,
  } = req.params;
  listFiles(`${REPORT_PATH}${reportId}`, '.csv', (files) => {
    res.send({
      csvFiles: files,
    });
  });
});

module.exports = router;
