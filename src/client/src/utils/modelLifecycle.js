/**
 * Model lifecycle helpers shared by the Models, Compare, Dataset, Build, Retrain, Accountability,
 * Resilience and Attacks pages. Every request checks the HTTP status and throws the server's
 * message (see apiError), so pages can show real errors instead of empty tables.
 *
 *   parsePredictions(text)                  "prob,label\n..." -> [{ prediction, trueLabel }] (NaN rows dropped)
 *   fetchCsv(url, { signal })               CSV rows (Papa, ';' delimiter: the *_view.csv files)
 *   queueRetrainAndWait(modelId, train, test, params, { signal, onProgress, onQueued })
 *                                           -> the retrain job's result ({ retrainId, ... })
 *   rememberJob / recallJob / forgetJob     sessionStorage records so a page can re-attach to a
 *                                           running job after a navigation or a reload
 */
import Papa from 'papaparse';
import { SERVER_URL } from '../constants';
import { apiError } from '../api';
import { watchJob, QUEUES } from './jobs';

// ---------------------------------------------------------------- parsing and fetching

/** Lines "probability,trueLabel" of predictions.csv; rows that do not parse are dropped. */
export function parsePredictions(text) {
  return String(text || '').split('\n').map((line) => {
    const [p, y] = line.split(',');
    return { prediction: parseFloat(p), trueLabel: parseInt(y, 10) };
  }).filter((d) => Number.isFinite(d.prediction) && Number.isFinite(d.trueLabel));
}

async function request(url, { signal, ...init } = {}) {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) throw await apiError(res);
  return res;
}

const getJson = async (url, opts) => (await request(url, opts)).json();
const getText = async (url, opts) => (await request(url, opts)).text();

/** Rows of a CSV file served by the API (the "view" files use ';' as delimiter). */
export async function fetchCsv(url, { signal, delimiter = ';' } = {}) {
  const text = await getText(url, { signal });
  return new Promise((resolve, reject) => {
    Papa.parse(text, {
      header: true,
      skipEmptyLines: true,
      delimiter,
      complete: (results) => resolve(results.data || []),
      error: (err) => reject(new Error(`Could not parse the CSV file: ${err && err.message}`)),
    });
  });
}

const enc = encodeURIComponent;
const modelUrl = (modelId) => `${SERVER_URL}/api/models/${enc(modelId)}`;

/** The training or testing samples of a model (train | test). */
export const fetchModelDataset = (modelId, datasetType, opts) => fetchCsv(`${modelUrl(modelId)}/datasets/${enc(datasetType)}/view`, opts);

/** The poisoned training set written by an attack (rsl | tlf | ctgan). */
export const fetchPoisonedDataset = (modelId, attack, opts) => fetchCsv(`${SERVER_URL}/api/attacks/poisoning/${enc(attack)}/${enc(modelId)}/view`, opts);

/** Test-set predictions of a model or of a retrain folder, parsed. */
export async function fetchPredictions(modelId, opts) {
  const data = await getJson(`${modelUrl(modelId)}/predictions`, opts);
  return parsePredictions(data && data.predictions);
}

/**
 * build-config.json of a built model, or retrain-config.json of a retrained one, as an object
 * (null when the server has none or it does not parse).
 */
export async function fetchBuildConfig(modelId, opts) {
  const data = await getJson(`${modelUrl(modelId)}/build-config`, opts);
  const raw = data && data.buildConfig;
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/** The .csv datasets of a model, and the poisoned ones of its attacks. */
export async function fetchRetrainDatasets(modelId, opts) {
  const [model, attacks] = await Promise.all([
    getJson(`${modelUrl(modelId)}/datasets`, opts).catch(() => ({})),
    getJson(`${SERVER_URL}/api/attacks/${enc(modelId)}/datasets`, opts).catch(() => ({})),
  ]);
  const list = (x) => (Array.isArray(x && x.datasets) ? x.datasets : []);
  return { modelDatasets: list(model), attacksDatasets: list(attacks) };
}

/** Poisoned training sets written by the attacks on a model (e.g. rsl_poisoned_dataset.csv). */
export async function fetchAttacksDatasets(modelId, opts) {
  const data = await getJson(`${SERVER_URL}/api/attacks/${enc(modelId)}/datasets`, opts);
  return Array.isArray(data && data.datasets) ? data.datasets : [];
}

/** currentness ["SHAP: 0.12", "LIME: 3.4"] -> [{ method, ratio }] (ratio 0: that XAI method has not run yet). */
export async function fetchCurrentness(modelId, opts) {
  const data = await getJson(`${SERVER_URL}/api/metrics/${enc(modelId)}/currentness`, opts);
  return (Array.isArray(data && data.currentness) ? data.currentness : []).map((item) => {
    const [method, value] = String(item).split(': ');
    const ratio = parseFloat(value);
    return { method, ratio: Number.isFinite(ratio) ? ratio : 0 };
  });
}

// ---------------------------------------------------------------- models

/** Model names accepted by PUT /api/models/:id (without .h5). */
export const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const stripH5 = (modelId) => String(modelId || '').trim().replace(/\.h5$/, '');

/** Renames a model; resolves with its new id (e.g. "new-name.h5"). */
export async function renameModel(modelId, newName) {
  const data = await getJson(modelUrl(modelId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newModelId: stripH5(newName) }),
  });
  return (data && data.modelId) || `${stripH5(newName)}.h5`;
}

export const deleteModel = (modelId) => getJson(modelUrl(modelId), { method: 'DELETE' });

export const deleteAllModels = () => getJson(`${SERVER_URL}/api/models`, { method: 'DELETE' });

/** Downloads a file of the API (checks the status) under the given name. */
export async function downloadFile(url, fileName) {
  const res = await request(url);
  const blob = await res.blob();
  const href = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.setAttribute('download', fileName);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => window.URL.revokeObjectURL(href), 1000);
}

export const downloadModelFile = (modelId) => downloadFile(`${modelUrl(modelId)}/download`, `${stripH5(modelId)}.h5`);

export const downloadModelDataset = (modelId, datasetType) => downloadFile(
  `${modelUrl(modelId)}/datasets/${enc(datasetType)}/download`,
  `${stripH5(modelId)}_${datasetType.charAt(0).toUpperCase() + datasetType.slice(1)}_samples.csv`,
);

// ---------------------------------------------------------------- build

/** GET /api/build -> { isRunning, lastBuildId, lastError, ... } ({} when the answer is odd). */
export async function fetchBuildStatus(opts) {
  const data = await getJson(`${SERVER_URL}/api/build`, opts);
  return (data && data.buildStatus) || {};
}

export async function fetchModelIds(opts) {
  const data = await getJson(`${SERVER_URL}/api/models`, opts);
  return (Array.isArray(data && data.models) ? data.models : []).map((m) => m.modelId);
}

// ---------------------------------------------------------------- retrain

/** Queues a retrain (POST /api/retrain/offline); resolves with { jobId, position, ... }. */
export async function queueRetrain(modelId, trainingDataset, testingDataset, params, { signal } = {}) {
  const data = await getJson(`${SERVER_URL}/api/retrain/offline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelId, trainingDataset, testingDataset, training_parameters: params || {}, useQueue: true }),
    signal,
  });
  if (!data || !data.jobId) throw new Error('The server did not return a retrain job');
  return data;
}

/** Waits for a retrain job; resolves with its result ({ retrainId, ... }). onProgress(percent). */
export async function waitForRetrain(jobId, { signal, onProgress } = {}) {
  const status = await watchJob(QUEUES.retrain, jobId, {
    signal,
    onProgress: (s) => { if (onProgress && s && Number.isFinite(Number(s.progress))) onProgress(Math.round(Number(s.progress))); },
  });
  const result = status.result || {};
  if (!result.retrainId) throw new Error('The retrain finished without a result');
  return result;
}

/**
 * Queues a retrain of `modelId` and waits for it. onQueued({ jobId, position }) is called once the
 * job is queued (e.g. to remember it); resolves with the job's result ({ retrainId, ... }).
 */
export async function queueRetrainAndWait(modelId, trainingDataset, testingDataset, params, { signal, onProgress, onQueued } = {}) {
  const queued = await queueRetrain(modelId, trainingDataset, testingDataset, params, { signal });
  if (onQueued) onQueued(queued);
  return waitForRetrain(queued.jobId, { signal, onProgress });
}

// ---------------------------------------------------------------- attacks

/** Queues a poisoning attack (POST /api/queue/attack); resolves with { jobId, position, ... }. */
export async function queueAttack(modelId, selectedAttack, poisoningRate, targetClass) {
  const data = await getJson(`${SERVER_URL}/api/queue/attack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelId, selectedAttack, poisoningRate, targetClass, priority: 5 }),
  });
  if (!data || !data.jobId) throw new Error('The server did not return an attack job');
  return data;
}

/** GET /api/attacks/ctgan/:modelId -> { exists, isRunning, samples?, createdAt?, config?, lastError } */
export const fetchCTGANInfo = (modelId, opts) => getJson(`${SERVER_URL}/api/attacks/ctgan/${enc(modelId)}`, opts);

export const generateCTGAN = (modelId, { epochs, samples, sourceClass } = {}) => getJson(`${SERVER_URL}/api/attacks/ctgan/${enc(modelId)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ epochs, samples, sourceClass }),
});

// ---------------------------------------------------------------- resumable jobs

const jobKey = (key) => `maip.job.${key}`;

/** Remembers a job record (JSON) in sessionStorage; errors (private mode, quota) are ignored. */
export const rememberJob = (key, record) => {
  try { sessionStorage.setItem(jobKey(key), JSON.stringify({ ...record, savedAt: Date.now() })); } catch (e) { /* ignore */ }
};

export const recallJob = (key) => {
  try {
    const record = JSON.parse(sessionStorage.getItem(jobKey(key)) || 'null');
    return record && typeof record === 'object' ? record : null;
  } catch (e) {
    return null;
  }
};

export const forgetJob = (key) => {
  try { sessionStorage.removeItem(jobKey(key)); } catch (e) { /* ignore */ }
};

/** Key of the Resilience page's retrain for a model and a poisoned dataset. */
export const resilienceJobKey = (modelId, dataset) => `resilience.${modelId}.${dataset}`;
