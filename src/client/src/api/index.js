

const {
  SERVER_URL,
  ASSISTANT_URL,
} = require('../constants');

/** Error with the server's message (JSON {error}/{message}, or text) and the HTTP status. */
export const apiError = async (response) => {
  const text = await response.text().catch(() => '');
  let message = text;
  try {
    const body = JSON.parse(text);
    message = body.error || body.message || text;
  } catch (e) { /* plain text */ }
  const err = new Error(message || `${response.status} ${response.statusText}`);
  err.httpStatus = response.status;
  return err;
};

/**
 * Queues an MMT analysis of a PCAP: resolves to { sessionId, jobId } (the report will be
 * report-<sessionId>). Follow it with waitForAnalysis (utils/jobs).
 */
export const requestMMTOffline = async (file) => {
  const response = await fetch(`${SERVER_URL}/api/mmt/offline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: file }),
  });
  if (!response.ok) throw await apiError(response);
  return response.json();
};

export const requestAllReports = async () => {
  const url = `${SERVER_URL}/api/reports`;
  const response = await fetch(url);
  const data = await response.json();
  console.log(`All reports returned from server: ${data.reports}`);
  return data.reports;
};

export const requestCsvReports = async (reportId) => {
  const url = `${SERVER_URL}/api/reports/${reportId}`;
  const response = await fetch(url);
  const data = await response.json();
  if (data.error) {
    throw data.error;
  }
  console.log(data.csvFiles);
  return data.csvFiles;
};

export const requestAllModels = async () => {
  const url = `${SERVER_URL}/api/models`;
  const response = await fetch(url);
  const data = await response.json();
  //console.log(`All models returned from server: ${data.models}`);
  return data.models;
};

/** Queues a model build: resolves to { buildId, jobId } (follow it with watchJob(QUEUES.training, jobId)). */
export const requestBuildModel = async (datasets, ratio, params) => {
  const buildConfig = {
    datasets,
    training_ratio: ratio,
    training_parameters: params,
  };
  const response = await fetch(`${SERVER_URL}/api/build`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ buildConfig }),
  });
  if (!response.ok) throw await apiError(response);
  return response.json();
};

export const requestPredictOfflineQueued = async (modelId, reportId, reportFileName) => {
  const url = `${SERVER_URL}/api/predict/offline`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelId, reportId, reportFileName, useQueue: true })
  });
  if (!response.ok) throw await apiError(response);
  return response.json();
};

export const requestPredictionsModel = async (modelId) => {
  const url = `${SERVER_URL}/api/models/${modelId}/predictions`;
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }
  });
  const data = await response.json();
  if (data.error) {
    throw data.error;
  }
  return data.predictions;
};

// Assistant API: Explain a malicious flow using GPT
export const requestAssistantExplainFlow = async ({ flowRecord, modelId, predictionId, extra }) => {
  const url = `${ASSISTANT_URL}/explain/flow`;
  const body = { flowRecord, modelId, predictionId, extra };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  return response.json();
};

// Rule-based detection (mmt_security)
export const requestRuleStatus = async ({ ownerToken, sessionId } = {}) => {
  let url = `${SERVER_URL}/api/security/rule-based/status`;
  const params = [];
  if (ownerToken) params.push(`ownerToken=${encodeURIComponent(ownerToken)}`);
  if (sessionId) params.push(`sessionId=${encodeURIComponent(sessionId)}`);
  if (params.length > 0) url += `?${params.join('&')}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
};

export const requestRuleAlerts = async (limit = 500, sessionId) => {
  let url = `${SERVER_URL}/api/security/rule-based/alerts?limit=${encodeURIComponent(limit)}`;
  if (sessionId) {
    url += `&sessionId=${encodeURIComponent(sessionId)}`;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(await res.text());
  return res.json(); // { ok, file, count, alerts }
};

// List the available mmt-security rules (catalog for the selection table)
export const requestRuleList = async ({ refresh = false } = {}) => {
  const url = `${SERVER_URL}/api/security/rule-based/rules${refresh ? '?refresh=true' : ''}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(await res.text());
  return res.json(); // { ok, editingEnabled, rules: [{ id, type, description, events, hasXml, userAdded }] }
};

// Fetch the raw XML source of a single rule
export const requestRuleXml = async (id) => {
  const res = await fetch(`${SERVER_URL}/api/security/rule-based/rules/${encodeURIComponent(id)}/xml`);
  if (!res.ok) throw new Error(await res.text());
  return res.text();
};

// Upload a new rule (admin). Server compiles/validates before accepting.
export const requestRuleUpload = async ({ filename, xml, userRole } = {}) => {
  const res = await fetch(`${SERVER_URL}/api/security/rule-based/rules`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, xml }),
  }, userRole);
  if (!res.ok) throw new Error(await res.text());
  return res.json(); // { ok, id, rules }
};

// Edit a user-added rule's XML (admin). Server recompiles and rolls back on failure.
export const requestRuleUpdate = async ({ id, xml, userRole } = {}) => {
  const res = await fetch(`${SERVER_URL}/api/security/rule-based/rules/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ xml }),
  }, userRole);
  if (!res.ok) throw new Error(await res.text());
  return res.json(); // { ok, id, rules }
};

// Remove a user-added rule (admin). Predefined rules are protected server-side.
export const requestRuleDelete = async ({ id, userRole } = {}) => {
  const res = await fetch(`${SERVER_URL}/api/security/rule-based/rules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }, userRole);
  if (!res.ok) throw new Error(await res.text());
  return res.json(); // { ok, rules }
};

export const requestRuleOnlineStart = async ({ iface, intervalSec = 5, verbose = true, excludeRules, cores } = {}) => {
  const url = `${SERVER_URL}/api/security/rule-based/online/start`;
  const payload = { iface, intervalSec, verbose };
  if (excludeRules) payload.excludeRules = excludeRules;
  if (cores) payload.cores = cores;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errorText = await res.text();
    // Try to parse as JSON for better error handling (especially 409)
    try {
      const errorData = JSON.parse(errorText);
      // For 409, include the error data in the message so frontend can extract sessionId
      if (res.status === 409) {
        const error = new Error(errorData.message || errorData.error || 'Online detection already running');
        error.code = 409;
        error.data = errorData;
        throw error;
      }
      throw new Error(errorData.message || errorData.error || errorText);
    } catch (e) {
      if (e.code === 409) throw e; // Re-throw 409 errors
      throw new Error(errorText);
    }
  }
  return res.json();
};

export const requestRuleOnlineStop = async () => {
  const url = `${SERVER_URL}/api/security/rule-based/online/stop`;
  const res = await fetch(url, { 
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  if (!res.ok) throw await apiError(res);
  return res.json();
};

/**
 * Offline rule-based detection of a PCAP. With wait:false, resolves at once to
 * { sessionId, jobId } (or the alerts when a shared result is cached); otherwise to the alerts.
 */
export const requestRuleOffline = async ({ pcapFile, filePath, verbose = false, excludeRules, cores, wait = true, userRole } = {}) => {
  const url = `${SERVER_URL}/api/security/rule-based/offline`;
  const body = wait ? {} : { wait: false };
  if (filePath) body.filePath = filePath;
  if (pcapFile) body.pcapFile = pcapFile;
  if (verbose) body.verbose = true;
  if (excludeRules) body.excludeRules = excludeRules;
  if (cores) body.cores = cores;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, userRole);
  if (!res.ok) throw await apiError(res);
  return res.json(); // { ok, file, count, alerts } or { queued, sessionId, jobId }
};

/**
 * Queues a feature extraction without waiting: resolves to { jobId, sessionId }. Follow the job
 * with watchJob(QUEUES.features, jobId); its result has { sessionId, csvFile, csvContent }.
 */
export const requestExtractFeaturesQueued = async ({ pcapFile, isMalicious } = {}) => {
  const body = { pcapFile, wait: false };
  if (typeof isMalicious === 'boolean') body.isMalicious = isMalicious;
  const response = await fetch(`${SERVER_URL}/api/features/extract`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await apiError(response);
  return response.json();
};

// Assistant API: Explain XAI output (LIME/SHAP) using GPT
export const requestAssistantExplainXAI = async ({ method, modelId, label, explanation, context }) => {
  const url = `${ASSISTANT_URL}/explain/xai`;
  const body = { method, modelId, label, explanation, context };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(errorText || 'Failed to get assistant explanation');
  }
  return response.json();
};
