/* eslint-disable no-unused-vars */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const readdirAsync = promisify(fs.readdir);
const readFileAsync = promisify(fs.readFile);
const csv = require('csv-parser');
const fsex = require('fs-extra'); // Use fs-extra
const router = express.Router();
const {
  OUTPUT_DIRS,
  MODEL_PATH,
  TRAINING_PATH,
} = require('../constants');
const {
  readTextFile,
  isFileExist,
} = require('../utils/fileUtils');
const {
  replaceDelimiterInCsv,
} = require('../utils/utils');

/**
 * What the client needs from a model's model.json (written by deep-learning/models.py): its
 * architecture, feature set and input features, and the alert threshold. null for older models.
 */
const readModelMeta = (trainingDir) => {
  for (const file of [path.join(trainingDir, 'results', 'model.json'), path.join(trainingDir, 'model.json')]) {
    try {
      const m = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        architecture: m.architecture,
        featureSet: m.feature_set,
        features: m.features,
        threshold: m.threshold,
        thresholdRule: m.threshold_rule || 'fpr',
        maxFpr: m.max_fpr,
        epochsRun: m.epochs_run,
      };
    } catch (e) { /* next candidate */ }
  }
  return null;
};

/*
 * GET built models with lastBuildAt.
 * Models without model.json were trained by the old (v1) code: they cannot predict with the current
 * feature pipeline, so they are left out; ?legacy=1 lists them too (flagged legacy: true), e.g. to
 * delete them with DELETE /api/models/:modelId. Their files are never removed automatically.
 */
router.get('/', async (req, res, next) => {
  const withLegacy = ['1', 'true'].includes(String(req.query.legacy));
  try {
    // Check if MODEL_PATH exists and create it if it does not
    if (!fs.existsSync(MODEL_PATH)) {
      fs.mkdirSync(MODEL_PATH, { recursive: true });
    }

    // every file (users can rename models), except dotfiles such as .gitkeep
    const allModels = (await readdirAsync(MODEL_PATH)).filter((file) => !file.startsWith('.'));
    const modelList = [];

    for (const modelId of allModels) {
      const trainingDir = path.join(TRAINING_PATH, modelId.replace('.h5', ''));
      try {
        const buildingStatus = JSON.parse(await readFileAsync(path.join(trainingDir, 'buildingStatus.json')));
        const config = JSON.parse(await readFileAsync(path.join(trainingDir, 'build-config.json')));
        const meta = readModelMeta(trainingDir);
        if (meta) modelList.push({ modelId, lastBuildAt: buildingStatus.lastBuildAt, buildConfig: config, meta });
        else if (withLegacy) modelList.push({ modelId, lastBuildAt: buildingStatus.lastBuildAt, buildConfig: config, meta, legacy: true });
      } catch (e) {
        console.warn(`[models] skipping ${modelId}: ${e.message}`);
      }
    }
    res.send({ models: modelList });
  } catch (err) {
    console.error(err.stack);
    res.status(500).send(`Server Error: ${err.message}`);
  }
});

/** Delete all models and everything derived from them (admins only) */
router.delete('/', async (req, res) => {
  try {
    const keep = (name) => name.startsWith('.');   // .gitkeep
    for (const file of await fsex.readdir(MODEL_PATH)) {
      if (!keep(file)) await fsex.remove(`${MODEL_PATH}/${file}`);
    }
    for (const dir of OUTPUT_DIRS) {
      if (!fs.existsSync(dir)) continue;
      for (const folder of await fsex.readdir(dir)) {
        if (!keep(folder)) await fsex.remove(`${dir}/${folder}`);
      }
    }
    res.send({ result: 'Deletion of all models successful' });
  } catch (err) {
    console.error(err);
    res.status(500).send({ error: 'Error deleting all models' });
  }
});

/** Download a model file */
router.get('/:modelId/download', (req, res, next) => {
  const modelId = path.basename(String(req.params.modelId)); // no path traversal
  const modelFilePath = path.join(MODEL_PATH, modelId);
  isFileExist(modelFilePath, (ret) => {
    if (!ret) {
      res.status(404).send(`The model file ${modelId} does not exist`);
    } else {
      res.sendFile(modelFilePath);
    }
  });
});

/**
 * Get the information of a model
 */
router.get('/:modelId/build-config', (req, res, next) => {
  const { modelId } = req.params;
  const basePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}`;
  
  // Check which config file exists first to avoid error logs
  const buildConfigPath = `${basePath}/build-config.json`;
  const retrainConfigPath = `${basePath}/retrain-config.json`;
  
  if (fs.existsSync(buildConfigPath)) {
    // Regular built model
    readTextFile(buildConfigPath, (err, buildConfig) => {
      if (err) {
        res.status(500).send({ error: 'Something went wrong!' });
      } else {
        res.send({ buildConfig });
      }
    });
  } else if (fs.existsSync(retrainConfigPath)) {
    // Retrained model
    readTextFile(retrainConfigPath, (err, retrainConfig) => {
      if (err) {
        res.status(500).send({ error: 'Something went wrong!' });
      } else {
        res.send({ buildConfig: retrainConfig });
      }
    });
  } else {
    res.status(404).send({ error: `No build or retrain configuration for ${modelId}` });
  }
});

router.get('/:modelId/confusion-matrix', (req, res, next) => {
  const { modelId } = req.params;
  const basePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}`;
  
  // Check which file exists first to avoid error logs
  const retrainedPath = `${basePath}/confusion_matrix.csv`;
  const regularPath = `${basePath}/results/confusion_matrix.csv`;
  
  if (fs.existsSync(retrainedPath)) {
    // Retrained model (no results/ subdirectory)
    readTextFile(retrainedPath, (err, matrix) => {
      if (err) {
        res.status(500).send({ error: 'Something went wrong!' });
      } else {
        res.send({ matrix });
      }
    });
  } else if (fs.existsSync(regularPath)) {
    // Regular model (with results/ subdirectory)
    readTextFile(regularPath, (err, matrix) => {
      if (err) {
        res.status(500).send({ error: 'Something went wrong!' });
      } else {
        res.send({ matrix });
      }
    });
  } else {
    res.status(500).send({ error: 'Something went wrong!' });
  }
});

router.get('/:modelId/stats', (req, res, next) => {
  const { modelId } = req.params;
  const basePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}`;
  
  // Try retrained model location first (no results/ subdirectory)
  readTextFile(`${basePath}/stats.csv`, (err, stats) => {
    if (err) {
      // Fall back to regular model location (with results/ subdirectory)
      readTextFile(`${basePath}/results/stats.csv`, (err2, stats2) => {
        if (err2) {
          res.status(500).send({ error: 'Something went wrong!' });
        } else {
          res.send({ stats: stats2 });
        }
      });
    } else {
      res.send({ stats });
    }
  });
});

router.get('/:modelId', (req, res, next) => {
  const { modelId } = req.params;
  const basePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}`;

  // Try retrained model location first (no results/ subdirectory)
  readTextFile(`${basePath}/stats.csv`, (err, stats) => {
    if (!err) {
      // This is a retrained model - return simplified response
      readTextFile(`${basePath}/confusion_matrix.csv`, (err2, matrix) => {
        res.send({
          stats: stats,
          confusionMatrix: matrix || '',
          lastBuildAt: new Date().toISOString(),
          buildConfig: '{}',
          isRetrainedModel: true
        });
      });
      return;
    }
    
    // Fall back to regular model location (with results/ subdirectory)
    readTextFile(`${basePath}/results/stats.csv`, (err, stats) => {
      if (err) {
        res.status(404).send({ error: `The model ${modelId} does not exist` });
        return;
      }

    // Get the last build time for the model
    readTextFile(`${TRAINING_PATH}${modelId.replace('.h5', '')}/buildingStatus.json`, (err, buildingStatus) => {
      if (err) {
        res.status(500).send({ error: 'Something went wrong!' });
        return;
      }

      // Get the build config for the model
      readTextFile(`${TRAINING_PATH}${modelId.replace('.h5', '')}/build-config.json`, (err, buildConfig) => {
        if (err) {
          res.status(500).send({ error: 'Something went wrong!' });
          return;
        }

        // Get the confusion matrix for the model
        readTextFile(`${TRAINING_PATH}${modelId.replace('.h5', '')}/results/confusion_matrix.csv`, (err, matrix) => {
          if (err) {
            res.status(500).send({ error: 'Something went wrong!' });
            return;
          }

          // Get the training samples for the model
          const trainingSamplesFilePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}/datasets/Train_samples.csv`;
          isFileExist(trainingSamplesFilePath, (ret) => {
            if (!ret) {
              res.status(404).send(`The training samples file of model ${modelId} does not exist`);
              return;
            }

            // Get the testing samples for the model
            const testingSamplesFilePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}/datasets/Test_samples.csv`;
            isFileExist(testingSamplesFilePath, (ret) => {
              if (!ret) {
                res.status(404).send(`The testing samples file of model ${modelId} does not exist`);
                return;
              }

              const status = JSON.parse(buildingStatus);
              console.log(status.lastBuildAt);

              // Send the response with all the data for the model
              res.send({
                stats: stats,
                lastBuildAt: status.lastBuildAt,
                buildConfig: buildConfig,
                confusionMatrix: matrix,
                trainingSamples: trainingSamplesFilePath,
                testingSamples: testingSamplesFilePath,
              });
            });
          });
        });
      });
    });
    });
  });
});

/** results/<name> for built models, <name> at the root of the training folder for retrained ones. */
const resultFile = (modelId, name) => {
  const dir = path.join(TRAINING_PATH, path.basename(String(modelId)).replace(/\.h5$/, ''));
  const inResults = path.join(dir, 'results', name);
  return fs.existsSync(inResults) ? inResults : path.join(dir, name);
};

router.get('/:modelId/probabilities', (req, res, next) => {
  const { modelId } = req.params;
  readTextFile(resultFile(modelId, 'predicted_probabilities.csv'), (err, predictedProbs) => {
    if (err) {
      res.status(404).send(`The predicted probabilities file of model ${modelId} does not exist`);
      return;
    } else {
      res.send({
        probs: predictedProbs,
      });  
    }
  });
});

// TODO: combine 'predictions.csv' and 'predicted_probabilities.csv' into 1 csv file ???
router.get('/:modelId/predictions', (req, res, next) => {
  const { modelId } = req.params;
  const basePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}`;
  
  // Check which file exists first to avoid error logs
  const retrainedPath = `${basePath}/predictions.csv`;
  const regularPath = `${basePath}/results/predictions.csv`;
  
  if (fs.existsSync(retrainedPath)) {
    // Retrained model (no results/ subdirectory)
    readTextFile(retrainedPath, (err, predictions) => {
      if (err) {
        res.status(404).send(`The predictions file of model ${modelId} does not exist`);
      } else {
        res.send({ predictions });
      }
    });
  } else if (fs.existsSync(regularPath)) {
    // Regular model (with results/ subdirectory)
    readTextFile(regularPath, (err, predictions) => {
      if (err) {
        res.status(404).send(`The predictions file of model ${modelId} does not exist`);
      } else {
        res.send({ predictions });
      }
    });
  } else {
    res.status(404).send(`The predictions file of model ${modelId} does not exist`);
  }
});

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Rename a model: models/<name>.h5 and its folders in trainings/, xai/, attacks/, predictions/. */
router.put('/:modelId', async (req, res) => {
  const name = path.basename(String(req.params.modelId)).replace(/\.h5$/, '');
  const newName = String((req.body || {}).newModelId || '').trim().replace(/\.h5$/, '');
  if (!MODEL_NAME.test(newName)) {
    return res.status(400).send({ error: 'New name: letters, digits, dot, dash or underscore (max 100)' });
  }
  const modelFilePath = path.join(MODEL_PATH, `${name}.h5`);
  const newModelFilePath = path.join(MODEL_PATH, `${newName}.h5`);
  if (!fs.existsSync(modelFilePath)) return res.status(404).send({ error: `Model ${name}.h5 does not exist` });
  if (newName === name) return res.send({ result: 'Unchanged', modelId: `${name}.h5` });
  if (fs.existsSync(newModelFilePath) || OUTPUT_DIRS.some((dir) => fs.existsSync(path.join(dir, newName)))) {
    return res.status(409).send({ error: `Model ${newName}.h5 already exists` });
  }
  try {
    await fsex.rename(modelFilePath, newModelFilePath);
    for (const dir of OUTPUT_DIRS) {
      if (fs.existsSync(path.join(dir, name))) await fsex.rename(path.join(dir, name), path.join(dir, newName));
    }
    return res.send({ result: `Model ${name}.h5 has been renamed to ${newName}.h5`, modelId: `${newName}.h5` });
  } catch (err) {
    console.error(err);
    return res.status(500).send({ error: `Error renaming model ${name}.h5 to ${newName}.h5` });
  }
});

router.delete('/:modelId', async (req, res, next) => {
  const modelId = path.basename(req.params.modelId);
  const modelName = modelId.replace(/\.h5$/, '');
  const modelFilePath = `${MODEL_PATH}${modelName}.h5`;
  if (!modelName || !fs.existsSync(modelFilePath)) {
    return res.status(404).send({ error: `The model ${modelId} does not exist` });
  }

  try {
    // Delete the main model file
    await fsex.unlink(modelFilePath);
    console.log(`Model file ${modelId} has been deleted`);

    // Loop through the directories and delete the model folder inside each
    for (let dir of OUTPUT_DIRS) {
      const modelDirPath = path.join(dir, modelName);
      if (await fsex.pathExists(modelDirPath)) {
        await fsex.remove(modelDirPath);
        console.log(`Model directory ${modelDirPath} has been deleted`);
      }
    }

    res.send({
      result: `Model ${modelId} has been deleted successfully`,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send({
      error: `Error deleting model ${modelId}`,
    });
  }
});

router.get('/:modelId/datasets/', async (req, res, next) => {
  const { modelId } = req.params;
  try {
    const datasetsPath = path.join(TRAINING_PATH, path.basename(modelId).replace('.h5', ''), 'datasets');
    if (!fs.existsSync(datasetsPath)) return res.status(404).send({ error: `No datasets for ${modelId}` });
    const files = await readdirAsync(datasetsPath);
    const allDatasets = files.filter(file => {
      const fileName = path.basename(file, '.csv');
      return path.extname(file) === '.csv' && !fileName.includes('_view');
    });
    res.send({ datasets: allDatasets });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.get('/:modelId/datasets/:datasetType/download', (req, res, next) => {
  const { modelId, datasetType } = req.params;
  if (!['train', 'test'].includes(datasetType)) return res.status(400).send('datasetType must be train or test');
  const datasetName = `${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)}_samples.csv`;
  const datasetFilePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}/datasets/${datasetName}`;
  isFileExist(datasetFilePath, (ret) => {
    if (!ret) {
      res.status(404).send(`The ${datasetType} samples of model ${modelId} does not exist`);
    } else {
      res.setHeader('Content-Type', 'text/csv'); 
      res.setHeader('Content-Disposition', `attachment; filename="${datasetName}"`);
      const fileStream = fs.createReadStream(datasetFilePath);
      fileStream.pipe(res);
    }
  });
});

router.get('/:modelId/datasets/:datasetType/view', (req, res, next) => {
  const { modelId, datasetType } = req.params;
  if (!['train', 'test'].includes(datasetType)) return res.status(400).send('datasetType must be train or test');
  const datasetName = `${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)}_samples.csv`;
  const datasetFilePath = `${TRAINING_PATH}${modelId.replace('.h5', '')}/datasets/${datasetName}`;
  const datasetToView = `${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)}_samples_view.csv`;
  const datasetToViewPath = `${TRAINING_PATH}${modelId.replace('.h5', '')}/datasets/${datasetToView}`;
  if (!fs.existsSync(datasetFilePath)) {
    return res.status(404).send(`The ${datasetType} samples of model ${modelId} do not exist`);
  }
  try {
    replaceDelimiterInCsv(datasetFilePath, datasetToViewPath);
  } catch (err) {
    return res.status(500).send(`Could not read the ${datasetType} samples of model ${modelId}: ${err.message}`);
  }

  isFileExist(datasetToViewPath, (ret) => {
    if (!ret) {
      res.status(404).send(`The ${datasetType} samples of model ${modelId} does not exist`);
    } else {
      res.setHeader('Content-Type', 'text/csv'); 
      res.setHeader('Content-Disposition', `attachment; filename="${datasetName}"`);
      const fileStream = fs.createReadStream(datasetToViewPath);
      fileStream.pipe(res);
    }
  });
});

module.exports = router;
