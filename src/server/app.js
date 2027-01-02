const { expressCspHeader } = require('express-csp-header');
var express = require('express');
var cookieParser = require('cookie-parser');
const logger = require('morgan');
const fileUpload = require('express-fileupload');
const swaggerUi = require('swagger-ui-express');
const swaggerDocument = require('./swagger/swagger.json');
const dotenv = require('dotenv');
const cors = require('cors');

// Load environment variables from .env (if present)
dotenv.config();
const SERVER_HOST = '0.0.0.0';
const SERVER_PORT = parseInt(process.env.SERVER_PORT, 10) || 31057;

const mmtRouter = require('./routes/mmt');
const pcapRouter = require('./routes/pcap');
const reportRouter = require('./routes/report');
const modelRouter = require('./routes/model');
const buildRouter = require('./routes/build');
const retrainRouter = require('./routes/retrain');
const predictionRouter = require('./routes/prediction');
const predictRouter = require('./routes/predict');
const xaiRouter = require('./routes/xai');
const attacksRouter = require('./routes/attacks');
const metricsRouter = require('./routes/metrics');
const securityRouter = require('./routes/security');
const onlineRouter = require('./routes/online');
const assistantRouter = require('./routes/assistant');
const featuresRouter = require('./routes/features');
const queueRouter = require('./routes/queue');
const dpiRouter = require('./routes/dpi');
const networkRouter = require('./routes/network');
const edgesRouter = require('./routes/edges');

// Initialize queue workers (this starts all background workers)
require('./queue/workers');
// Removal of old generated outputs (services/retention.js)
require('./services/retention').startRetention();

const app = express();
var compression = require('compression');
var helmet = require('helmet');
const { rejectUnsafePaths } = require('./utils/safePath');
const { authenticate, whoAmI, AUTH_ENABLED } = require('./middleware/userAuth');
const { accessPolicy } = require('./middleware/accessPolicy');
const { apiLimiter, jobLimiter } = require('./middleware/rateLimits');
const { allowedOrigins } = require('./utils/origins');

// Trust X-Forwarded-For only from proxies on private networks (Docker, nginx/Caddy on
// the same host), so clients cannot fake their IP for rate limiting
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.disable('x-powered-by');
// Compress responses, except event streams (GET /api/queue/events), which must not be buffered
app.use(compression({
  filter: (req, res) => !String(res.getHeader('Content-Type') || '').startsWith('text/event-stream')
    && compression.filter(req, res),
}));
app.use(helmet());
app.set("port", SERVER_PORT);
app.use(logger('dev'));
// Request bodies are small JSON configs; pcaps go through fileUpload below
const BODY_LIMIT = '10mb';
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));
app.use(cookieParser());
// Set up CORS
const uniqueOrigins = allowedOrigins();
console.log('[CORS] Allowed origins:', uniqueOrigins);

// Without Clerk (local runs) the client may also be opened on another local port, e.g. a forwarded one
const LOOPBACK = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
app.use(cors({
  origin: (origin, done) => done(null, uniqueOrigins.includes(origin) || (!AUTH_ENABLED && LOOPBACK.test(origin || ''))),
  methods: ['GET', 'POST', 'DELETE', 'PUT'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Session-Id', 'X-Requested-With'],
}));

app.use(expressCspHeader({
  policies: {
      'default-src': [expressCspHeader.NONE],
      'img-src': [expressCspHeader.SELF],
  }
}));

// Liveness probe used by the Docker healthchecks
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

app.use('/api', rejectUnsafePaths);
// Identity (verified Clerk token or anonymous), then rate limits, then who-can-call-what
app.use('/api', authenticate);
app.use('/api', apiLimiter, jobLimiter);
app.use('/api', accessPolicy);
app.get('/api/me', whoAmI);
// Parse uploads only after the caller is allowed to make the request
// Stop oversized uploads while streaming instead of buffering them (MAX_PCAP_SIZE_MB, default 50 MB)
const { MAX_FILE_SIZE } = require('./utils/fileSecurityValidator');
app.use(fileUpload({
  limits: { fileSize: MAX_FILE_SIZE },
  abortOnLimit: true,
  responseOnLimit: JSON.stringify({
    error: 'File too large',
    message: `File size exceeds maximum limit of ${Math.round(MAX_FILE_SIZE / (1024 * 1024))} MB`,
  }),
}));

app.use('/api/mmt', mmtRouter);
app.use('/api/pcaps', pcapRouter);
app.use('/api/reports', reportRouter);
app.use('/api/models', modelRouter);
app.use('/api/build', buildRouter);
app.use('/api/retrain', retrainRouter);
app.use('/api/predictions', predictionRouter);
app.use('/api/predict', predictRouter);
app.use('/api/xai', xaiRouter);
app.use('/api/attacks', attacksRouter);
app.use('/api/metrics', metricsRouter);
app.use('/api/security', securityRouter);
app.use('/api/online', onlineRouter);
app.use('/api/assistant', assistantRouter);
app.use('/api/features', featuresRouter);
app.use('/api/queue', queueRouter);
app.use('/api/dpi', dpiRouter);
app.use('/api/network', networkRouter);
app.use('/api/edges', edgesRouter);
app.use('/api/retention', require('./routes/retention'));

// Swagger UI documentation
// Swagger UI. "Try it out" is on for local installs; public deployments set
// SWAGGER_TRY_IT_OUT=false so the docs are read-only.
const swaggerTryItOut = process.env.SWAGGER_TRY_IT_OUT !== 'false';
app.use(['/api-docs', '/docs'], swaggerUi.serve, swaggerUi.setup(swaggerDocument, {
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'MAIP API Documentation',
  swaggerOptions: swaggerTryItOut ? {} : { supportedSubmitMethods: [] },
}));

module.exports = app;

// Plain HTTP: TLS is terminated by the reverse proxy (Caddy)
const server = app.listen(SERVER_PORT, SERVER_HOST, () => {
  console.log(`[HTTP SERVER] MAIP server started on http://${SERVER_HOST}:${SERVER_PORT}`);
  
  // Start periodic cleanup of all sessions (every 15 minutes)
  const sessionManager = require('./utils/sessionManager');
  
  setInterval(() => {
    console.log('[SessionManager] Running periodic cleanup for all session types...');
    const cleaned = sessionManager.cleanupOldSessions();
    if (cleaned === 0) {
      console.log('[SessionManager] No old sessions to clean up');
    }
  }, 15 * 60 * 1000); // 15 minutes
  
  // Keep pulling the files of edge captures that were running before a restart
  require('./edge/puller').resumeAll();
  require('./edge/analysis').failInterrupted();

  console.log('[SessionManager] Periodic cleanup scheduled (every 15 minutes) for all session types (DPI, Prediction, XAI, Attacks)');
});

module.exports = server;
