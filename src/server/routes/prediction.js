/* eslint-disable no-unused-vars */
const express = require('express');
const { canAccess, filterAccessible } = require('../utils/ownership');

const router = express.Router();
const {
  PREDICTION_PATH,
} = require('../constants');
const {
  listFiles, readTextFile, isFileExist,
} = require('../utils/fileUtils');

/**
 * Get a prediction result content
 */
router.get('/:predictionId/attack', (req, res, next) => {
  const { predictionId } = req.params;
  if (!canAccess(req, 'prediction', predictionId)) return res.status(404).send('Prediction not found');
  const predictionFilePath = `${PREDICTION_PATH}${predictionId}/attacks.csv`;
  isFileExist(predictionFilePath, (ret) => {
    if (!ret) {
      res.status(404).send(`The prediction file for attack traffic of ${predictionId} does not exist`);
    } else {
      res.sendFile(predictionFilePath);
    }
  });
});

/**
 * Get a prediction result content
 */
router.get('/:predictionId', (req, res, next) => {
  const { predictionId } = req.params;
  if (!canAccess(req, 'prediction', predictionId)) return res.status(404).send({ error: 'Prediction not found' });
  readTextFile(`${PREDICTION_PATH}${predictionId}/stats.csv`, (err, prediction) => {
    if (err) {
      // unknown prediction, or one still running: not a server error
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return res.status(404).send({ error: `Prediction ${predictionId} not found` });
      res.status(500).send({ error: 'Something went wrong!' });
    } else {
      res.send({ prediction });
    }
  });
});

/**
 * Get all prediction result list
 */
router.get('/', (req, res, next) => {
  listFiles(PREDICTION_PATH, '*', (files) => {
    res.send({
      predictions: filterAccessible(req, 'prediction', files),
    });
  });
});

module.exports = router;
