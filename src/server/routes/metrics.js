const express = require('express');
const fs = require('fs');
const path = require('path');

const router = express.Router();

const {
  safeReadFile,
} = require('../utils/fileUtils');
const {
  TRAINING_PATH,
  XAI_PATH,
} = require('../constants');


router.get('/:modelId/currentness', async (req, res, next) => {
  const { modelId } = req.params;
  const files = [
    // built models keep their results in results/, retrained ones at the root of the training folder
    [`${TRAINING_PATH}${modelId.replace('.h5', '')}/results/time_stats.txt`, `${TRAINING_PATH}${modelId.replace('.h5', '')}/time_stats.txt`]
      .find((f) => fs.existsSync(f)) || path.join(TRAINING_PATH, 'missing'),
    `${XAI_PATH}${modelId.replace('.h5', '')}/time_stats_shap.txt`,
    `${XAI_PATH}${modelId.replace('.h5', '')}/time_stats_lime.txt`  
  ];

  try {
    const data = await Promise.all(files.map(file => safeReadFile(file)));
    const time_predict = data[0];
    const time_shap = data[1];
    const time_lime = data[2];

    console.log('Time taken for predictions in seconds: ', time_predict);
    console.log('Time taken for SHAP in seconds: ', time_shap);
    console.log('Time taken for LIME in seconds: ', time_lime);

    const shap_currentness = time_predict ? time_shap/time_predict : 0;
    const lime_currentness = time_predict ? time_lime/time_predict : 0;

    console.log("SHAP's currentness: " + shap_currentness);
    console.log("LIME's currentness: " + lime_currentness);

    const arr_currentness = [];
    arr_currentness.push(`SHAP: ${shap_currentness}`);
    arr_currentness.push(`LIME: ${lime_currentness}`);

    res.send({ 
      currentness: arr_currentness 
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }  
});

module.exports = router;