/**
 * Browser origins allowed to call the API: the local client dev server and the site
 * given by REACT_APP_API_URL. Used for CORS and to check where Clerk tokens come from.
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
  return [...new Set(origins)];
}

module.exports = { allowedOrigins };
