const express = require('express');
const { runRetention, getRetentionInfo } = require('../services/retention');

const router = express.Router();

/** GET /api/retention (admins): retention settings in days per kind of output, and the last run. */
router.get('/', (req, res) => res.send(getRetentionInfo()));

/** POST /api/retention/run[?dryRun=1] (admins): removes the old outputs now (or lists them). */
router.post('/run', async (req, res) => {
  try {
    const dryRun = ['1', 'true'].includes(String(req.query.dryRun || (req.body || {}).dryRun || ''));
    res.send(await runRetention({ dryRun }));
  } catch (e) {
    res.status(500).send({ error: e.message });
  }
});

module.exports = router;
