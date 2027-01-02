// Common helpers for flow-based XAI (LIME/SHAP)
// NOTE: These utilities are designed to work with existing class components.

export function getFlowParams() {
  const params = new URLSearchParams(window.location.search);
  const sampleId = params.get('sampleId');
  const predictionId = params.get('predictionId');
  const fromPrediction = params.get('fromPrediction');
  const direction = params.get('direction');
  return {
    isFlowBased: !!(predictionId || fromPrediction),
    predictionId,
    sampleId,          // in flow mode: the flow's ip.session_id (not a test-set row)
    direction,         // the flow's meta.direction, if known
    fromPrediction,
  };
}

// Post a flow-based XAI request and start polling until finished.
// Runs directly (not through the XAI queue): the page follows GET /api/xai, which only direct runs update.
// setStatus stores the reply (isRunning: true) at once, so that a page waiting for isRunning to go
// true -> false sees the end even when the job finishes before the first poll.
// Returns the polling intervalId so callers can clear it on completion.
export async function runFlowAndPoll({ endpointUrl, payload, fetchXAIStatus, setStatus, onDone, pollMs = 1000 }) {
  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, useQueue: false }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `${res.status} ${res.statusText}`);
  }
  const status = await res.json().catch(() => null);
  if (setStatus && status) setStatus({ ...status, isRunning: true });
  const intervalId = setInterval(() => { fetchXAIStatus(); }, pollMs);
  if (onDone) onDone(intervalId);
  return intervalId;
}

export async function fetchInstanceProbs({ serverUrl, modelId }) {
  const res = await fetch(`${serverUrl}/api/xai/lime/instance-probs/${modelId}`);
  if (!res.ok) return null;
  return res.json();
}

/** Flow configuration for POST /api/xai/{lime,shap}/flow from the page URL. */
export function flowConfig(modelId, numberFeature) {
  const { predictionId, sampleId, direction } = getFlowParams();
  return {
    modelId,
    predictionId,
    sessionId: String(sampleId),
    numberFeature,
    ...(direction !== null ? { direction: Number(direction) } : {}),
  };
}
