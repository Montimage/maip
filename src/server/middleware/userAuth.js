/**
 * Request authentication.
 *
 * AUTH_MODE=none   Local install: no login, every request is an admin ("anonymous" user).
 * AUTH_MODE=clerk  Public deployment: the client sends its Clerk session token as
 *                  `Authorization: Bearer <token>`. The token is verified here; identity and
 *                  admin rights never come from client-supplied headers.
 *                  Requests without a token are anonymous visitors.
 *
 * When AUTH_MODE is not set, it is "clerk" if any Clerk key is configured, else "none".
 * In clerk mode without CLERK_SECRET_KEY or CLERK_JWT_KEY nobody can sign in (fail closed).
 */
const crypto = require('crypto');

const env = process.env;
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

const SECRET_KEY = env.CLERK_SECRET_KEY || '';
// PEM public key (Clerk dashboard > API keys > JWT public key): verifies tokens offline
const JWT_KEY = (env.CLERK_JWT_KEY || '').replace(/\\n/g, '\n');
const AUTHORIZED_PARTIES = list(env.CLERK_AUTHORIZED_PARTIES);

const AUTH_MODE = (() => {
  const m = String(env.AUTH_MODE || '').toLowerCase();
  if (m === 'none' || m === 'clerk') return m;
  return SECRET_KEY || JWT_KEY || env.REACT_APP_CLERK_PUBLISHABLE_KEY ? 'clerk' : 'none';
})();

// Same variables as the client build, so admins are configured once in .env
const ADMIN_USER_IDS = list(env.ADMIN_USER_IDS || env.REACT_APP_ADMIN_USER_IDS);
const ADMIN_EMAILS = list(env.ADMIN_EMAILS || env.REACT_APP_ADMIN_EMAILS).map((e) => e.toLowerCase());
const ADMIN_ORG_ID = (env.ADMIN_ORG_ID || env.REACT_APP_ADMIN_ORG_ID || '').trim();

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

let clerk = null;
if (AUTH_MODE === 'clerk') {
  clerk = require('@clerk/backend');
  if (!SECRET_KEY && !JWT_KEY) {
    console.error('[auth] AUTH_MODE=clerk but neither CLERK_SECRET_KEY nor CLERK_JWT_KEY is set: all requests are anonymous');
  } else {
    console.log(`[auth] Clerk authentication enabled (${JWT_KEY ? 'JWT public key' : 'secret key'})`);
  }
  if (ADMIN_EMAILS.length && !SECRET_KEY) {
    console.warn('[auth] ADMIN_EMAILS needs CLERK_SECRET_KEY to look up user emails; use ADMIN_USER_IDS instead');
  }
} else {
  console.warn('[auth] AUTH_MODE=none: no authentication, every request has admin rights. Do not expose this server publicly.');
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
  if (ADMIN_ORG_ID) {
    // v2 session tokens: o.{id,rol}; v1: org_id/org_role
    const orgId = payload.o ? payload.o.id : payload.org_id;
    const role = payload.o ? payload.o.rol : payload.org_role;
    if (orgId === ADMIN_ORG_ID && (role === 'admin' || role === 'org:admin')) return true;
  }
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
  if (AUTH_MODE === 'none') {
    req.userId = 'anonymous';
    req.isAdmin = true;
    req.isAnonymous = false;
    return next();
  }

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || (!SECRET_KEY && !JWT_KEY)) {
    setAnonymous(req);
    return next();
  }

  try {
    const options = {};
    if (JWT_KEY) options.jwtKey = JWT_KEY;
    else options.secretKey = SECRET_KEY;
    if (AUTHORIZED_PARTIES.length) options.authorizedParties = AUTHORIZED_PARTIES;
    // Resolves to the token claims, rejects when the token is invalid or expired
    const payload = await clerk.verifyToken(token, options);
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

module.exports = {
  AUTH_MODE,
  authenticate,
  identifyUser,
  requireAuth,
  requireAdmin,
};
