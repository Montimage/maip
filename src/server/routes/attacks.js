const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { promisify } = require('util');
const readdirAsync = promisify(fs.readdir);
const {
  getAttacksStatus,
  getCTGANInfo,
  generateCTGAN,
  performPoisoningCTGAN,
  performPoisoningRSL,
  performPoisoningTLF,
} = require('../services/attacks');
const {
  ATTACKS_PATH,
} = require('../constants');
const {
  isFileExist,
  listFiles,
} = require('../utils/fileUtils');
const {
  replaceDelimiterInCsv,
} = require('../utils/utils');

router.get('/', (_, res) => {
  res.send({
    attacksStatus: getAttacksStatus(),
  });
});

router.get('/:modelId/datasets', async (req, res, next) => {
  const { modelId } = req.params;
  try {
    const datasetsPath = path.join(ATTACKS_PATH, modelId.replace('.h5', ''));
    if (!fs.existsSync(datasetsPath)) {
      return res.send({ datasets: [] });
    }
    const files = await readdirAsync(datasetsPath);
    const allDatasets = files.filter(file => {
      const fileName = path.basename(file, '.csv');
      return path.extname(file) === '.csv' && !fileName.includes('_view') && fileName !== 'ctgan_samples';
    });
    res.send({ datasets: allDatasets });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

router.delete('/:modelId/datasets', async (req, res, next) => {
  const { modelId } = req.params;
  const poisonedDatasetsPath = path.join(ATTACKS_PATH, modelId.replace('.h5', ''));
  try {
    listFiles(poisonedDatasetsPath, '.csv', (files) => {
      files.forEach(file => {
        const filePath = path.join(poisonedDatasetsPath, file);
        fs.unlinkSync(filePath);
      });

      res.send({
        message: 'All poisoned training datasets deleted successfully'
      });
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server Error');
  }
});

// Synthetic flows used by the GAN-driven poisoning: status, and (admin) generation in the background
router.get('/ctgan/:modelId', (req, res) => {
  res.send(getCTGANInfo(req.params.modelId));
});

router.post('/ctgan/:modelId', (req, res) => {
  try {
    res.status(202).send(generateCTGAN(req.params.modelId, req.body || {}));
  } catch (err) {
    res.status(err.status || 500).send({ error: err.message });
  }
});

// Direct poisoning (the Attacks page queues attacks with POST /api/queue/attack)
const poisoning = (configKey, perform, label) => (req, res) => {
  const config = (req.body || {})[configKey];
  if (!config) return res.status(400).send({ error: `Missing ${label} attack configuration. Please read the docs` });
  return perform(config, (status) => res.status(status.error ? 400 : 200).send(status));
};

router.post('/poisoning/ctgan', poisoning('ctganConfig', performPoisoningCTGAN, 'CTGAN poisoning'));
router.post('/poisoning/random-swapping-labels', poisoning('randomSwappingLabelsConfig', performPoisoningRSL, 'RSL poisoning'));
router.post('/poisoning/target-label-flipping', poisoning('targetLabelFlippingConfig', performPoisoningTLF, 'TLF poisoning'));

router.get('/poisoning/:typeAttack/:modelId/download', (req, res, next) => {
  const {
    typeAttack,
    modelId,
  } = req.params;

  const poisonedDatasetPath = path.join(ATTACKS_PATH, path.basename(modelId).replace('.h5', ''), `${path.basename(typeAttack)}_poisoned_dataset.csv`);

  isFileExist(poisonedDatasetPath, (ret) => {
    if (!ret) {
      res.status(404).send(`The poisoned dataset does not exist`);
    } else {
      res.sendFile(poisonedDatasetPath);
    }
  });
});

router.get('/poisoning/:typeAttack/:modelId/view', (req, res, next) => {
  const typeAttack = path.basename(String(req.params.typeAttack));
  const modelId = path.basename(String(req.params.modelId)); // no path traversal
  const dir = path.join(ATTACKS_PATH, modelId.replace(/\.h5$/, ''));
  const poisonedDatasetPath = path.join(dir, `${typeAttack}_poisoned_dataset.csv`);
  const poisonedDatasetToViewPath = path.join(dir, `${typeAttack}_poisoned_dataset_view.csv`);
  
  if (!fs.existsSync(poisonedDatasetPath)) {
    return res.status(404).send(`The poisoned dataset of model ${modelId} does not exist`);
  }
  
  try {
    replaceDelimiterInCsv(poisonedDatasetPath, poisonedDatasetToViewPath);
    
    if (!fs.existsSync(poisonedDatasetToViewPath)) {
      return res.status(500).send('Failed to create view file');
    }
    
    const fileContent = fs.readFileSync(poisonedDatasetToViewPath, 'utf-8');
    res.setHeader('Content-Type', 'text/csv');
    res.send(fileContent);
  } catch (error) {
    console.error(`[Attacks] Error processing poisoned dataset:`, error);
    res.status(500).send(`Error processing dataset: ${error.message}`);
  }
});

module.exports = router;