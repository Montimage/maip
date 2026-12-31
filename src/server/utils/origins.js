/**
 * Browser origins allowed to call the API: the local client dev server, the site given by
 * REACT_APP_API_URL and any listed in EXTRA_ORIGINS (comma-separated, e.g. a forwarded
 * http://localhost:3001). Used for CORS and to check where Clerk tokens come from.
 */
function allowedOrigins() {
  const origins = ['http://localhost:3000', 'https://localhost:3000', 'http://127.0.0.1:3000', 'https://127.0.0.1:3000', 'http://0.0.0.0:3000'];
  const apiUrl = process.env.REACT_APP_API_URL;
  if (apiUrl) {
    try {
      const { protocol, hostname, port } = new URL(apiUrl);
      origins.push(`${protocol}//${hostname}`, `http://${hostname}:3000`, `https://${hostname}:3000`);
      if (port) origins.push(`${protocol}//${hostname}:${port}`);
    } catch (e) {
      console.warn(`[origins] Invalid REACT_APP_API_URL '${apiUrl}': ${e.message}`);
    }
  }
  for (const origin of (process.env.EXTRA_ORIGINS || '').split(',')) {
    const value = origin.trim().replace(/\/+$/, '');
    if (!value) continue;
    try {
      const { protocol, host } = new URL(value);
      origins.push(`${protocol}//${host}`);
    } catch (e) {
      console.warn(`[origins] Invalid origin '${value}' in EXTRA_ORIGINS: ${e.message}`);
    }
  }
  return [...new Set(origins)];
}

module.exports = { allowedOrigins };
