/**
 * Queued SHAP / LIME explanations and their per-job results (SHAP and LIME pages).
 *
 *   const { jobId } = await runXaiJob('lime-flow', config, { signal });   // queues, then waits
 *   const values = await fetchXaiJobFile(jobId, XAI_FILES.limeConditions, { signal });
 *
 * Each queued job writes its own copy of the results (xai/<model>/<jobId>/ on the server, read
 * with GET /api/xai/jobs/:jobId/:file), so users explaining the same model do not overwrite
 * each other's results.
 */
import { SERVER_URL } from '../constants';
import { apiError } from '../api';
import { QUEUES, watchJob } from './jobs';

// POST endpoint and body key of each kind of explanation (src/server/routes/xai.js)
const KINDS = {
  shap: ['/api/xai/shap', 'shapConfig'],
  lime: ['/api/xai/lime', 'limeConfig'],
  'shap-flow': ['/api/xai/shap/flow', 'shapFlowConfig'],
  'lime-flow': ['/api/xai/lime/flow', 'limeFlowConfig'],
};

/** Files of a job (whitelist of the server). */
export const XAI_FILES = {
  shapValues: (label = 'Malware') => `${label}_importance_values.json`,
  limeConditions: (label = 'Malware') => `${label}_lime_explanations.json`,
  limeValues: (label = 'Malware') => `${label}_lime_values.json`,
  instanceProbs: 'instance_probs.json',
};

/** Features computed for a flow explanation: the slider maximum, sliced client-side. */
export const XAI_MAX_FEATURES = 30;

/** Queue an explanation; resolves with { jobId } once it is queued (rejects with the server's message). */
export async function queueXaiJob(kind, config, { signal } = {}) {
  const [endpoint, key] = KINDS[kind] || [];
  if (!endpoint) throw new Error(`Unknown explanation kind ${kind}`);
  const res = await fetch(`${SERVER_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ [key]: config, useQueue: true }),
    signal,
  });
  if (!res.ok) throw await apiError(res);
  const body = await res.json().catch(() => ({}));
  if (!body || body.jobId === undefined || body.jobId === null) throw new Error('The server did not queue the explanation');
  return { jobId: String(body.jobId) };
}

/**
 * Queue an explanation and wait for it. onQueued(jobId) is called as soon as the job exists.
 * Resolves with { jobId, status }; rejects with the job's failure reason.
 */
export async function runXaiJob(kind, config, { signal, onProgress, onQueued } = {}) {
  const { jobId } = await queueXaiJob(kind, config, { signal });
  if (onQueued) onQueued(jobId);
  const status = await watchJob(QUEUES.xai, jobId, { signal, onProgress });
  return { jobId, status };
}

/** JSON file of a job's results, or null when the job did not write it. */
export async function fetchXaiJobFile(jobId, file, { signal } = {}) {
  if (!jobId) return null;
  const res = await fetch(`${SERVER_URL}/api/xai/jobs/${encodeURIComponent(jobId)}/${encodeURIComponent(file)}`, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw await apiError(res);
  return res.json();
}

/** [{type, value(%)}] and [{key, label, probability}] from {normal, malware} probabilities. */
export function probsToDisplay(probs) {
  if (!probs || typeof probs !== 'object') return { pieData: [], dataTableProbs: [] };
  const malware = Number(probs.malware || 0);
  const normal = probs.normal !== undefined ? Number(probs.normal) : Math.max(0, 1 - malware);
  return {
    dataTableProbs: [
      { key: 0, label: 'Normal traffic', probability: normal.toFixed(6) },
      { key: 1, label: 'Malware traffic', probability: malware.toFixed(6) },
    ],
    pieData: [
      { type: 'Normal traffic', value: parseFloat((normal * 100).toFixed(2)) },
      { type: 'Malware traffic', value: parseFloat((malware * 100).toFixed(2)) },
    ],
  };
}

/**
 * Values to chart: positive / negative filter, masked features removed, top `max`.
 * valueKey: 'importance_value' (SHAP) or 'value' (LIME).
 */
export function filterContributions(values, { valueKey, positive = true, negative = true, masked = [], max }) {
  const list = Array.isArray(values) ? values : [];
  return list
    .filter((d) => (d[valueKey] > 0 && positive) || (d[valueKey] < 0 && negative))
    .filter((d) => !masked.some((f) => String(d.feature).includes(f)))
    .slice(0, max);
}
