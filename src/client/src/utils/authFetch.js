/**
 * Adds credentials to every request sent to the MAIP API:
 *   Authorization: Bearer <Clerk session token>  when a user is signed in
 *   X-Session-Id: <random per-tab id>            to keep anonymous visitors' sessions apart
 * The server verifies the token; user id and admin rights are never sent by the client.
 */
import { notification } from 'antd';
import { SERVER_URL } from '../constants';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Explain rejected actions once instead of leaving a silent failure
function notifyDenied(status) {
  notification.warning({
    key: 'maip-access-denied',
    message: status === 401 ? 'Sign in required' : 'Not allowed',
    description: status === 401
      ? 'Please sign in to run analyses on this site.'
      : 'This action is reserved for administrators.',
  });
}

let getToken = null;
let markReady;
// Resolves once Clerk has loaded, so early requests carry the token
let ready = new Promise((resolve) => { markReady = resolve; });
const READY_TIMEOUT_MS = 5000;

/** Called by the auth bridge with Clerk's getToken (or null when signed out). */
export function setTokenGetter(fn) {
  getToken = fn;
  markReady();
}

function anonymousId() {
  let id = sessionStorage.getItem('anonymous-user-id');
  if (!id) {
    id = `anon_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    sessionStorage.setItem('anonymous-user-id', id);
  }
  return id;
}

function isApiRequest(input) {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  return url.startsWith(`${SERVER_URL}/api`) || url.startsWith('/api');
}

/**
 * Patch window.fetch once. With authEnabled=false (no Clerk key) requests go out without
 * a token, which matches a server running with AUTH_MODE=none.
 */
export function installAuthFetch({ authEnabled }) {
  if (window.__maipAuthFetch) return;
  window.__maipAuthFetch = true;
  if (!authEnabled) markReady();

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    if (!isApiRequest(input)) return originalFetch(input, init);

    const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
    if (authEnabled && !headers.has('Authorization')) {
      await Promise.race([ready, new Promise((r) => setTimeout(r, READY_TIMEOUT_MS))]);
      if (getToken) {
        try {
          const token = await getToken();
          if (token) headers.set('Authorization', `Bearer ${token}`);
        } catch (e) {
          // Signed out or token refresh failed: continue as anonymous
        }
      }
    }
    if (!headers.has('X-Session-Id')) headers.set('X-Session-Id', anonymousId());
    const response = await originalFetch(input, { ...init, headers });
    const method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (authEnabled && WRITE_METHODS.has(method) && (response.status === 401 || response.status === 403)) {
      notifyDenied(response.status);
    }
    return response;
  };
}
