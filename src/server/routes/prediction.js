/* eslint-disable no-unused-vars */
const express = require('express');

const router = express.Router();
const {
  PREDICTION_PATH,
} = require('../constants');
const {
  listFiles, readTextFile, isFileExist,
} = require('../utils/file-utils');

/**
 * Get a prediction result content
 */
router.get('/:predictionId/attack', (req, res, next) => {
  const { predictionId } = req.params;
  const predictionFilePath = `${PREDICTION_PATH}${predictionId}/attacks.csv`;
  isFileExist(predictionFilePath, (ret) => {
    if (!ret) {
      res.status(401).send(`The prediction file for attack traffic of ${predictionId} does not exist`);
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
  readTextFile(`${PREDICTION_PATH}${predictionId}/stats.csv`, (err, prediction) => {
    if (err) {
      res.status(401).send({ error: 'Something went wrong!' });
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
      predictions: files,
    });
  });
});

module.exports = router;
