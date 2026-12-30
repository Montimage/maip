const { expressCspHeader, INLINE, NONE, SELF } = require('express-csp-header');
var express = require('express');
const https = require('https');
const fs = require('fs');
var path = require('path');
var cookieParser = require('cookie-parser');
const logger = require('morgan');
const fileUpload = require('express-fileupload');
const swaggerUi = require('swagger-ui-express');
const swaggerDocument = require('./swagger/swagger.json');
var bodyParser = require('body-parser');
const dotenv = require('dotenv');
const cors = require('cors');
const { URL } = require('url');

// Load environment variables from .env (if present)
dotenv.config();
// Derive server configuration, preferring REACT_APP_API_URL when present
const API_URL_STR = process.env.REACT_APP_API_URL;
let derivedProtocol = undefined;
let derivedPort = undefined;
if (API_URL_STR) {
  try {
    const parsed = new URL(API_URL_STR);
    derivedProtocol = parsed.protocol === 'https:' ? 'HTTPS' : 'HTTP';
    // If no explicit port in the URL, fall back to standard ports
    const portFromUrl = parsed.port ? parseInt(parsed.port, 10) : (derivedProtocol === 'HTTPS' ? 443 : 80);
    if (!Number.isNaN(portFromUrl)) {
      derivedPort = portFromUrl;
    }
  } catch (e) {
    console.warn(`[CONFIG] Failed to parse REACT_APP_API_URL='${API_URL_STR}': ${e.message}`);
  }
}

// Server configuration with sensible defaults and overrides
const PROTOCOL = process.env.PROTOCOL || derivedProtocol || 'HTTP';
const SERVER_HOST = process.env.SERVER_HOST || '0.0.0.0';
const SERVER_PORT = (process.env.SERVER_PORT && parseInt(process.env.SERVER_PORT, 10)) || derivedPort || 31057;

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

// Initialize queue workers (this starts all background workers)
require('./queue/workers');

const app = express();
var compression = require('compression');
var helmet = require('helmet');
const { rejectUnsafePaths } = require('./utils/safePath');
const { authenticate } = require('./middleware/userAuth');
const { accessPolicy } = require('./middleware/accessPolicy');
const { apiLimiter, jobLimiter } = require('./middleware/rateLimits');

// Trust X-Forwarded-For only from proxies on private networks (Docker, nginx/Caddy on
// the same host), so clients cannot fake their IP for rate limiting
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');
app.disable('x-powered-by');
app.use(compression()); //Compress all routes
app.use(helmet());
app.set("port", SERVER_PORT);
app.use(logger('dev'));
// Request bodies are small JSON configs; pcaps go through fileUpload below
const BODY_LIMIT = process.env.JSON_BODY_LIMIT || '10mb';
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));
app.use(cookieParser());
// Set up CORS
// Build allowed origins from environment variables
const allowedOrigins = [
  'http://localhost:3000',
  'https://localhost:3000',
  'http://0.0.0.0:3000',
];

// Add custom origins from environment variable (comma-separated)
if (process.env.CORS_ALLOWED_ORIGINS) {
  const customOrigins = process.env.CORS_ALLOWED_ORIGINS.split(',').map(o => o.trim());
  allowedOrigins.push(...customOrigins);
}

// Automatically derive origins from REACT_APP_API_URL if present
if (API_URL_STR) {
  try {
    const parsed = new URL(API_URL_STR);
    const baseOrigin = `${parsed.protocol}//${parsed.hostname}`;
    
    // Add the base domain with common ports
    allowedOrigins.push(baseOrigin);
    allowedOrigins.push(`http://${parsed.hostname}:3000`);
    allowedOrigins.push(`https://${parsed.hostname}:3000`);
    
    // If there's a port in the URL, add that too
    if (parsed.port) {
      allowedOrigins.push(`${parsed.protocol}//${parsed.hostname}:${parsed.port}`);
    }
  } catch (e) {
    console.warn(`[CORS] Failed to derive origins from REACT_APP_API_URL: ${e.message}`);
  }
}

// Remove duplicates
const uniqueOrigins = [...new Set(allowedOrigins)];

console.log('[CORS] Allowed origins:', uniqueOrigins);

// Configure CORS with allowed origins
app.use(cors({
  origin: uniqueOrigins,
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
// Parse uploads only after the caller is allowed to make the request
// Stop oversized uploads while streaming instead of buffering them (MAX_PCAP_SIZE, default 50 MB)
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

let server;
if (PROTOCOL === 'HTTP') {
  server = app.listen(SERVER_PORT, SERVER_HOST, () => {
    console.log(`[HTTP SERVER] NDR server started on http://${SERVER_HOST}:${SERVER_PORT}`);
    
    // Start periodic cleanup of all sessions (every 15 minutes)
    const sessionManager = require('./utils/sessionManager');
    
    setInterval(() => {
      console.log('[SessionManager] Running periodic cleanup for all session types...');
      const cleaned = sessionManager.cleanupOldSessions();
      if (cleaned === 0) {
        console.log('[SessionManager] No old sessions to clean up');
      }
    }, 15 * 60 * 1000); // 15 minutes
    
    console.log('[SessionManager] Periodic cleanup scheduled (every 15 minutes) for all session types (DPI, Prediction, XAI, Attacks)');
  });
}

module.exports = server;
