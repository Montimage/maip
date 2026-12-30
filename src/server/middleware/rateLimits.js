/**
 * Rate limits for /api. Admins (and every request when AUTH_MODE=none) are not limited.
 *   RATE_LIMIT_API   requests per 15 min per client, all endpoints (default 3000; the UI polls)
 *   RATE_LIMIT_JOBS  analysis jobs and uploads per 15 min per client (default 60)
 * Signed-in users are counted per account, anonymous visitors per IP.
 */
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const WINDOW_MS = 15 * 60 * 1000;
const num = (v, d) => (parseInt(v, 10) > 0 ? parseInt(v, 10) : d);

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
  limit: num(process.env.RATE_LIMIT_API, 3000),
  skip: (req) => !!req.isAdmin,
});

const jobLimiter = rateLimit({
  ...common,
  limit: num(process.env.RATE_LIMIT_JOBS, 60),
  skip: (req) => !!req.isAdmin || req.method !== 'POST' || !JOB_ROUTES.some((re) => re.test(req.path)),
});

module.exports = { apiLimiter, jobLimiter, JOB_ROUTES };
