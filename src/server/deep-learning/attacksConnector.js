/**
 * Data-poisoning attacks on a model's training set (attacks.py, run by the Python worker).
 * The callback gets the status at once; the poisoned dataset is written in the background
 * (or, with opts.wait, the callback is called when it is done: used by the attack queue).
 */
const fs = require('fs');
const path = require('path');
const { ATTACKS_PATH, LOG_PATH, MODEL_PATH } = require('../constants');
const python = require('./pythonWorker');

const attacksStatus = {
  isRunning: false, // an attack is being generated
  config: null, // configuration of the last one
  lastRunAt: null,
  lastError: null,
};

const getAttacksStatus = () => attacksStatus;

const poison = (attack, config, targetClass, callback, opts = {}) => {
  const { modelId, poisoningRate } = config || {};
  if (!modelId || !fs.existsSync(path.join(MODEL_PATH, path.basename(String(modelId))))) {
    return callback({ error: `The given model file ${modelId} does not exist` });
  }
  attacksStatus.isRunning = true;
  attacksStatus.config = targetClass === undefined ? config : { poisoningAttacksConfig: config, targetClass };
  attacksStatus.lastRunAt = Date.now();
  attacksStatus.lastError = null;

  const name = [attack, path.basename(String(modelId)), poisoningRate, targetClass].filter((x) => x !== undefined && x !== '').join('_');
  const args = { model: modelId, attack, rate: poisoningRate, target_class: targetClass === undefined ? null : targetClass };
  python.runCallback('poison', args, { logFile: path.join(LOG_PATH, `attacks_${name}.log`) }, (err, result) => {
    attacksStatus.isRunning = false;
    attacksStatus.lastError = err ? err.message : null;
    if (opts.wait) callback(err ? { error: err.message } : { ...attacksStatus, result });
  });
  if (!opts.wait) callback(attacksStatus);
  return null;
};

const performPoisoningCTGAN = ({ poisoningAttacksConfig } = {}, callback, opts) => poison('ctgan', poisoningAttacksConfig, undefined, callback, opts);
const performPoisoningRSL = ({ poisoningAttacksConfig } = {}, callback, opts) => poison('rsl', poisoningAttacksConfig, undefined, callback, opts);
const performPoisoningTLF = ({ poisoningAttacksConfig, targetClass } = {}, callback, opts) => poison('tlf', poisoningAttacksConfig, targetClass, callback, opts);

/**
 * Synthetic flows for the GAN-driven poisoning (attacks/<model>/ctgan_samples.csv): a CTGAN is
 * fitted on one class of the training set and its samples get the other label. Slow (minutes).
 */
const ctganRuns = new Map(); // model name -> { isRunning, startedAt, config, lastError }

const modelName = (modelId) => path.basename(String(modelId || '')).replace(/\.h5$/, '');
const ctganFile = (modelId) => path.join(ATTACKS_PATH, modelName(modelId), 'ctgan_samples.csv');

const countLines = (file) => {
  const buf = fs.readFileSync(file);
  let n = 0;
  for (let i = 0; i < buf.length; i += 1) if (buf[i] === 10) n += 1;
  return Math.max(0, n - 1); // minus the header
};

const getCTGANInfo = (modelId) => {
  const file = ctganFile(modelId);
  const run = ctganRuns.get(modelName(modelId)) || { isRunning: false, lastError: null };
  const info = { modelId, exists: fs.existsSync(file), ...run };
  if (info.exists) {
    info.samples = countLines(file);
    info.createdAt = fs.statSync(file).mtimeMs;
  }
  return info;
};

const generateCTGAN = (modelId, { samples, epochs = 100, sourceClass = 1 } = {}) => {
  const name = modelName(modelId);
  if (!name || !fs.existsSync(path.join(MODEL_PATH, `${name}.h5`))) {
    const err = new Error(`The given model file ${modelId} does not exist`); err.status = 404; throw err;
  }
  if (ctganRuns.get(name)?.isRunning) {
    const err = new Error(`Synthetic flows are already being generated for ${name}`); err.status = 409; throw err;
  }
  const config = { samples: samples ? Number(samples) : null, epochs: Number(epochs), sourceClass: Number(sourceClass) };
  if (!(config.epochs >= 1 && config.epochs <= 1000) || ![0, 1].includes(config.sourceClass)
      || (config.samples !== null && !(config.samples >= 10 && config.samples <= 100000))) {
    const err = new Error('epochs must be 1-1000, samples 10-100000 and sourceClass 0 or 1'); err.status = 400; throw err;
  }
  ctganRuns.set(name, { isRunning: true, startedAt: Date.now(), config, lastError: null });
  const args = { model: name, samples: config.samples, epochs: config.epochs, source_class: config.sourceClass };
  python.runCallback('ctgan_generate', args, { logFile: path.join(LOG_PATH, `ctgan_${name}.log`) }, (err) => {
    ctganRuns.set(name, { ...ctganRuns.get(name), isRunning: false, lastError: err ? err.message : null });
  });
  return getCTGANInfo(name);
};

module.exports = {
  getAttacksStatus,
  getCTGANInfo,
  generateCTGAN,
  performPoisoningCTGAN,
  performPoisoningRSL,
  performPoisoningTLF,
};
