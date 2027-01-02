/**
 * Serves the client build and forwards /api and /api-docs to the API server, on one origin,
 * like Caddy in production (Caddyfile). Build the client with REACT_APP_API_URL=/. so that it
 * calls the API on the origin it was loaded from.
 *
 *   node e2e/serve.js [buildDir]     env: PORT (3000), API_URL (http://127.0.0.1:31057)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..', 'src', 'client', 'build'));
const port = Number(process.env.PORT || 3000);
const api = new URL(process.env.API_URL || 'http://127.0.0.1:31057');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain',
};

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error(`No client build in ${root}: run "npm run build" in src/client (REACT_APP_API_URL=/.)`);
  process.exit(1);
}

http.createServer((req, res) => {
  if (req.url.startsWith('/api')) {
    const headers = { ...req.headers, host: api.host };
    delete headers.origin; // same origin for the browser: no CORS check upstream
    const upstream = http.request({ host: api.hostname, port: api.port, path: req.url, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on('error', (e) => { res.writeHead(502); res.end(`API server unreachable: ${e.message}`); });
    req.pipe(upstream);
    return;
  }
  let file = path.join(root, path.normalize(decodeURIComponent(req.url.split('?')[0])));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(root, 'index.html'); // client-side routes
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`MAIP client on http://localhost:${port} (build ${root}), /api -> ${api.origin}`));
