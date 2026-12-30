/**
 * Rate limits for /api, per 15 minutes. Admins (everyone on a local install without login)
 * are not limited.
 *   API_LIMIT   requests to any endpoint (high because the UI polls job status)
 *   JOB_LIMIT   analysis jobs and uploads
 * Signed-in users are counted per account, anonymous visitors per IP.
 */
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const WINDOW_MS = 15 * 60 * 1000;
const API_LIMIT = 3000;
const JOB_LIMIT = 30;

// POST endpoints that start CPU-heavy work or store files
const JOB_ROUTES = [
  /^\/pcaps\/?$/,
  /^\/mmt\/offline$/,
  /^\/dpi\/start\/offline$/,
  /^\/security\/rule-based\/offline$/,
  /^\/features\/extract$/,
  /^\/predict(\/offline)?\/?$/,
  /^\/xai\//,
  /^\/attacks\/poisoning\//,
  /^\/queue\/attack$/,
];

const key = (req) => (req.isAnonymous === false ? `user:${req.userId}` : `ip:${ipKeyGenerator(req.ip || '')}`);

const common = {
  windowMs: WINDOW_MS,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: key,
  handler: (req, res, next, options) => res.status(options.statusCode).json({
    error: 'Too many requests',
    message: 'Rate limit exceeded, please try again later',
  }),
};

const apiLimiter = rateLimit({
  ...common,
  limit: API_LIMIT,
  skip: (req) => !!req.isAdmin,
});

const jobLimiter = rateLimit({
  ...common,
  limit: JOB_LIMIT,
  skip: (req) => !!req.isAdmin || req.method !== 'POST' || !JOB_ROUTES.some((re) => re.test(req.path)),
});

module.exports = { apiLimiter, jobLimiter, JOB_ROUTES };
