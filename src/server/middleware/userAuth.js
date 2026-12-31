/**
 * Request authentication.
 *
 * Without Clerk keys (local install) there is no login: every request is an admin
 * ("anonymous" user). With Clerk configured, the client sends its session token as
 * `Authorization: Bearer <token>`; it is verified here with CLERK_SECRET_KEY and identity
 * and admin rights never come from client-supplied headers. Requests without a token are
 * anonymous visitors. With only the publishable key set nobody can sign in (fail closed).
 */
const crypto = require('crypto');
const { allowedOrigins } = require('../utils/origins');

const env = process.env;
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

const SECRET_KEY = env.CLERK_SECRET_KEY || '';
const AUTH_ENABLED = !!(SECRET_KEY || env.REACT_APP_CLERK_PUBLISHABLE_KEY);
// Tokens are only accepted when issued for one of our own origins (azp claim)
const AUTHORIZED_PARTIES = allowedOrigins();

// Server-only: the client asks GET /api/me instead, so the list never reaches the browser.
// The old REACT_APP_ names still work here, but a client build would publish them.
const ADMIN_USER_IDS = list(env.ADMIN_USER_IDS || env.REACT_APP_ADMIN_USER_IDS);
const ADMIN_EMAILS = list(env.ADMIN_EMAILS || env.REACT_APP_ADMIN_EMAILS).map((e) => e.toLowerCase());
if (env.REACT_APP_ADMIN_EMAILS || env.REACT_APP_ADMIN_USER_IDS) {
  console.warn('[auth] REACT_APP_ADMIN_EMAILS / REACT_APP_ADMIN_USER_IDS are deprecated: rename them to ADMIN_EMAILS / ADMIN_USER_IDS so client builds do not publish them');
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

let clerk = null;
if (AUTH_ENABLED) {
  clerk = require('@clerk/backend');
  if (!SECRET_KEY) {
    console.error('[auth] Clerk publishable key set without CLERK_SECRET_KEY: all requests are anonymous');
  } else {
    console.log('[auth] Clerk authentication enabled');
  }
} else {
  console.warn('[auth] No Clerk keys: no authentication, every request has admin rights. Do not expose this server publicly.');
}

// userId -> { emails, expires }
const emailCache = new Map();
const EMAIL_TTL_MS = 5 * 60 * 1000;

async function userEmails(userId) {
  const hit = emailCache.get(userId);
  if (hit && hit.expires > Date.now()) return hit.emails;
  const client = clerk.createClerkClient({ secretKey: SECRET_KEY });
  const user = await client.users.getUser(userId);
  const emails = (user.emailAddresses || []).map((e) => String(e.emailAddress || '').toLowerCase());
  emailCache.set(userId, { emails, expires: Date.now() + EMAIL_TTL_MS });
  return emails;
}

async function isAdminClaims(payload) {
  if (ADMIN_USER_IDS.includes(payload.sub)) return true;
  if (ADMIN_EMAILS.length && SECRET_KEY) {
    try {
      const emails = await userEmails(payload.sub);
      return emails.some((e) => ADMIN_EMAILS.includes(e));
    } catch (e) {
      console.error('[auth] Failed to load user emails:', e.message);
    }
  }
  return false;
}

function setAnonymous(req) {
  // Anonymous visitors only get a namespace for their own sessions, no privileges
  const raw = req.headers['x-session-id'];
  let id = typeof raw === 'string' && SAFE_ID.test(raw) ? raw : null;
  if (!id) {
    id = crypto.createHash('sha256')
      .update(`${req.ip || ''}_${req.headers['user-agent'] || ''}`)
      .digest('hex').substring(0, 16);
  }
  req.userId = `anonymous_${id}`;
  req.isAdmin = false;
  req.isAnonymous = true;
}

/** Sets req.userId, req.isAdmin and req.isAnonymous for every /api request. */
async function authenticate(req, res, next) {
  if (!AUTH_ENABLED) {
    req.userId = 'anonymous';
    req.isAdmin = true;
    req.isAnonymous = false;
    return next();
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || !SECRET_KEY) {
    setAnonymous(req);
    return next();
  }

  try {
    // Resolves to the token claims, rejects when the token is invalid or expired
    const payload = await clerk.verifyToken(token, { secretKey: SECRET_KEY, authorizedParties: AUTHORIZED_PARTIES });
    if (!payload || !SAFE_ID.test(String(payload.sub || ''))) {
      return res.status(401).json({ error: 'Invalid or expired session', message: 'Please sign in again' });
    }
    req.userId = payload.sub;
    req.isAdmin = await isAdminClaims(payload);
    req.isAnonymous = false;
    return next();
  } catch (e) {
    console.error('[auth] Token verification failed:', e.message);
    return res.status(401).json({ error: 'Invalid or expired session', message: 'Please sign in again' });
  }
}

/** Kept for routers that still call it: identity is already set by authenticate(). */
function identifyUser(req, res, next) {
  if (!req.userId) setAnonymous(req);
  next();
}

/** Blocks anonymous visitors. */
function requireAuth(req, res, next) {
  if (!req.userId || req.isAnonymous) {
    return res.status(401).json({
      error: 'Authentication required',
      message: 'Please sign in to access this resource',
    });
  }
  next();
}

/** Blocks everyone except admins. */
function requireAdmin(req, res, next) {
  if (!req.isAdmin) {
    return res.status(req.isAnonymous ? 401 : 403).json({
      error: 'Admin access required',
      message: 'You do not have permission to access this resource',
    });
  }
  next();
}

/** GET /api/me: who the caller is, as the server sees it (the UI shows controls from this). */
function whoAmI(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json({ authEnabled: AUTH_ENABLED, isSignedIn: !req.isAnonymous, isAdmin: !!req.isAdmin });
}

module.exports = {
  AUTH_ENABLED,
  whoAmI,
  authenticate,
  identifyUser,
  requireAuth,
  requireAdmin,
};
