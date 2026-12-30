/**
 * Who may call what. Mirrors the client: anonymous visitors can browse and run offline
 * analysis on the sample pcaps, signed-in users can also upload pcaps,
 * admins can also build/retrain/edit models, use live network capture and the AI assistant
 * (it spends OpenAI credits).
 * Anything not listed here is open to everyone (subject to rate limits).
 * Paths are relative to /api.
 */
const { requireAuth, requireAdmin } = require('./userAuth');

const ADMIN = [
  // Models
  ['POST', /^\/build\/?$/],
  ['POST', /^\/retrain(\/|$)/],
  ['PUT', /^\/models\/[^/]+$/],
  ['DELETE', /^\/models\//],
  ['DELETE', /^\/attacks\/[^/]+\/datasets$/],
  // Live capture on the server's network interfaces
  ['POST', /^\/online\/(start|stop)$/],
  ['GET', /^\/online\/files$/],
  ['POST', /^\/dpi\/start\/online$/],
  ['POST', /^\/security\/rule-based\/online\/(start|stop)$/],
  ['GET', /^\/(predict|dpi)\/interfaces$/],
  // Operations
  ['GET', /^\/queue\/(stats|health)$/],
  ['POST', /^\/assistant\/(explain\/|tokens\/reset$)/],
];

const SIGNED_IN = [
  ['POST', /^\/pcaps\/?$/],
];

const matches = (rules, method, path) => rules.some(([m, re]) => m === method && re.test(path));

function accessPolicy(req, res, next) {
  const path = req.path;
  if (matches(ADMIN, req.method, path)) return requireAdmin(req, res, next);
  if (matches(SIGNED_IN, req.method, path)) return requireAuth(req, res, next);
  return next();
}

module.exports = { accessPolicy, ADMIN, SIGNED_IN };
