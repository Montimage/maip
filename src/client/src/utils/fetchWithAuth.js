/**
 * Kept for existing callers. Credentials (Clerk token, anonymous session id) are now added
 * to every API request by utils/authFetch.js, so these helpers no longer set headers.
 */
export function getUserHeaders() {
  return {};
}

export async function fetchWithAuth(url, options = {}) {
  return fetch(url, options);
}

export function createFormDataWithAuth(formData) {
  return { body: formData, headers: {} };
}
