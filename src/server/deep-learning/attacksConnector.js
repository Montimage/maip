/**
 * Data-poisoning attacks on a model's training set (attacks.py, run by the Python worker).
 * The callback gets the status at once; the poisoned dataset is written in the background
 * (or, with opts.wait, the callback is called when it is done: used by the attack queue).
 */
const fs = require('fs');
const path = require('path');
const { LOG_PATH, MODEL_PATH } = require('../constants');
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

module.exports = {
  getAttacksStatus,
  performPoisoningCTGAN,
  performPoisoningRSL,
  performPoisoningTLF,
};
