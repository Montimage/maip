/**
 * Data-poisoning attacks on a model's training set (attacks.py, run by the Python worker) and the
 * CTGAN synthetic flows they can use. Both are queued: attacks on the adversarial-attacks queue
 * (POST /api/queue/attack), CTGAN on the model-training queue.
 */
const fs = require('fs');
const path = require('path');
const { ATTACKS_PATH, LOG_PATH, MODEL_PATH } = require('../constants');
const python = require('./pythonWorker');
const { trainingQueue, queueTraining, getJobStatus } = require('../queue/jobQueue');

const ATTACKS = ['ctgan', 'rsl', 'tlf'];

/**
 * Writes the poisoned training set of a model (attacks/<model>/<attack>_poisoned_dataset.csv);
 * resolves with the Python result. targetClass is used by tlf only.
 */
const poison = async (attack, { modelId, poisoningRate, targetClass } = {}) => {
  if (!ATTACKS.includes(attack)) throw new Error(`Unknown attack type: ${attack}`);
  if (!modelId || !fs.existsSync(path.join(MODEL_PATH, path.basename(String(modelId))))) {
    throw new Error(`The given model file ${modelId} does not exist`);
  }
  const target = attack === 'tlf' && targetClass !== undefined ? targetClass : undefined;
  const name = [attack, path.basename(String(modelId)), poisoningRate, target].filter((x) => x !== undefined && x !== '').join('_');
  const args = { model: modelId, attack, rate: poisoningRate, target_class: target === undefined ? null : target };
  return python.run('poison', args, { logFile: path.join(LOG_PATH, `attacks_${name}.log`) });
};

/**
 * Synthetic flows for the GAN-driven poisoning (attacks/<model>/ctgan_samples.csv): a CTGAN is
 * fitted on one class of the training set and its samples get the other label. Slow (minutes).
 */
const modelName = (modelId) => path.basename(String(modelId || '')).replace(/\.h5$/, '');
const ctganFile = (modelId) => path.join(ATTACKS_PATH, modelName(modelId), 'ctgan_samples.csv');

const countLines = (file) => {
  const buf = fs.readFileSync(file);
  let n = 0;
  for (let i = 0; i < buf.length; i += 1) if (buf[i] === 10) n += 1;
  return Math.max(0, n - 1); // minus the header
};

// Queued on the model-training queue (queue/workers.js); the last job of each model, for its status
const lastCTGANJob = new Map(); // model name -> jobId

/** The waiting/running CTGAN job of the model, if any (also finds jobs queued before a restart). */
const pendingCTGANJob = async (name) => {
  const jobs = await trainingQueue.getJobs(['active', 'waiting', 'delayed']);
  return jobs.find((j) => j && j.name === 'ctgan' && j.data && j.data.model === name) || null;
};

/**
 * { modelId, exists, samples?, createdAt?, isRunning, jobId?, config?, lastError }: the file of
 * synthetic flows of the model and its generation job.
 */
const getCTGANInfo = async (modelId) => {
  const name = modelName(modelId);
  const file = ctganFile(name);
  const info = { modelId, exists: fs.existsSync(file), isRunning: false, lastError: null };
  if (info.exists) {
    info.samples = countLines(file);
    info.createdAt = fs.statSync(file).mtimeMs;
  }
  const pending = await pendingCTGANJob(name);
  if (pending) return { ...info, isRunning: true, jobId: pending.id, config: pending.data.config };
  const last = lastCTGANJob.get(name);
  if (last) {
    const status = await getJobStatus(last, 'model-training');
    if (status.status === 'failed') info.lastError = status.failedReason || 'CTGAN generation failed';
    if (status.status !== 'not-found') info.jobId = last;
  }
  return info;
};

/** Queues the generation; resolves with getCTGANInfo (jobId to follow). err.status 400/404/409. */
const generateCTGAN = async (modelId, { samples, epochs = 100, sourceClass = 1 } = {}, ownerId = null) => {
  const name = modelName(modelId);
  if (!name || !fs.existsSync(path.join(MODEL_PATH, `${name}.h5`))) {
    const err = new Error(`The given model file ${modelId} does not exist`); err.status = 404; throw err;
  }
  const config = { samples: samples ? Number(samples) : null, epochs: Number(epochs), sourceClass: Number(sourceClass) };
  if (!(config.epochs >= 1 && config.epochs <= 1000) || ![0, 1].includes(config.sourceClass)
      || (config.samples !== null && !(config.samples >= 10 && config.samples <= 100000))) {
    const err = new Error('epochs must be 1-1000, samples 10-100000 and sourceClass 0 or 1'); err.status = 400; throw err;
  }
  if (await pendingCTGANJob(name)) {
    const err = new Error(`Synthetic flows are already being generated for ${name}`); err.status = 409; throw err;
  }
  const args = { model: name, samples: config.samples, epochs: config.epochs, source_class: config.sourceClass };
  const { jobId } = await queueTraining('ctgan', { model: name, args, config, ownerId });
  lastCTGANJob.set(name, jobId);
  return getCTGANInfo(name);
};

module.exports = {
  poison,
  getCTGANInfo,
  generateCTGAN,
};
