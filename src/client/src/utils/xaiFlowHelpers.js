// Flow-based XAI (LIME/SHAP): the Predict page links to /xai/{lime,shap}/<model>?sampleId=<session>&predictionId=...
// Running and reading explanations: utils/xaiJobs.js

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
