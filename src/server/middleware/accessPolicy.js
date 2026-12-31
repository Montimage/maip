/**
 * Who may call what (paths are relative to /api):
 *   Anonymous visitors  read-only: browse models, metrics, rules, demo reports, API docs.
 *                       Also DPI / network analysis and offline rule-based detection on the
 *                       built-in sample pcaps only: shared, cached results (utils/sampleCache.js).
 *   Signed-in users     run offline analyses (DPI, network analysis, feature extraction,
 *                       rule-based detection, prediction, SHAP/LIME) and upload pcaps.
 *                       Their uploads and results are private (see utils/ownership.js).
 *   Admins              everything, including the entries below (edge monitoring: all of /edges).
 * Any request other than GET needs a signed-in user; ADMIN entries need an admin.
 */
const { requireAuth, requireAdmin } = require('./userAuth');
const { isSamplePcap } = require('../utils/sampleCache');

const ADMIN = [
  // Models
  ['POST', /^\/build\/?$/],
  ['POST', /^\/retrain(\/|$)/],
  ['GET', /^\/retrain\/(job|predictions)\//],
  ['PUT', /^\/models\/[^/]+$/],
  ['DELETE', /^\/models(\/|$)/],
  // Adversarial attacks (CPU-heavy, write datasets next to the shared models)
  ['POST', /^\/attacks\//],
  ['POST', /^\/queue\/attack$/],
  ['DELETE', /^\/attacks\/[^/]+\/datasets$/],
  // Live capture on the server's network interfaces
  ['POST', /^\/online\/(start|stop)$/],
  ['GET', /^\/online\/(status|files)$/],
  ['POST', /^\/dpi\/(start\/online|stop)$/],
  ['POST', /^\/security\/rule-based\/online\/(start|stop)$/],
  ['GET', /^\/(predict|dpi)\/interfaces$/],
  // Legacy prediction endpoint with one global predictor (the UI uses POST /predict/offline)
  ['POST', /^\/predict\/?$/],
  // Custom mmt-security rules
  ['POST', /^\/security\/rule-based\/rules\/?$/],
  ['PUT', /^\/security\/rule-based\/rules\/[^/]+$/],
  ['DELETE', /^\/security\/rule-based\/rules\/[^/]+$/],
  // Edge monitoring: SSH setup of edge devices and remote captures, reads included
  ['GET', /^\/edges(\/|$)/],
  ['POST', /^\/edges(\/|$)/],
  ['DELETE', /^\/edges(\/|$)/],
  // AI assistant (spends OpenAI credits) and operations
  ['POST', /^\/assistant\/explain\//],
  ['GET', /^\/queue\/(stats|health)$/],
];

// Analyses anonymous visitors may run, on a sample pcap only (no uploads, no filePath)
const ANONYMOUS_ON_SAMPLES = [
  ['POST', /^\/dpi\/start\/offline$/],
  ['POST', /^\/security\/rule-based\/offline$/],
];

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const onSampleOnly = (req) => {
  const body = req.body || {};
  return !body.filePath && isSamplePcap(body.pcapFile);
};

const matches = (rules, method, path) => rules.some(([m, re]) => m === method && re.test(path));

function accessPolicy(req, res, next) {
  if (matches(ADMIN, req.method, req.path)) return requireAdmin(req, res, next);
  if (!READ_METHODS.has(req.method)) {
    if (req.isAnonymous && matches(ANONYMOUS_ON_SAMPLES, req.method, req.path) && onSampleOnly(req)) return next();
    return requireAuth(req, res, next);
  }
  return next();
}

module.exports = { accessPolicy, ADMIN, ANONYMOUS_ON_SAMPLES };
