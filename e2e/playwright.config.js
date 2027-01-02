// Browser e2e tests of the MAIP pages against a running API server. See README.md.
const { defineConfig } = require('@playwright/test');

const BASE_URL = process.env.E2E_BASE_URL || `http://localhost:${process.env.E2E_CLIENT_PORT || 3000}`;
const API_URL = process.env.E2E_API_URL || 'http://127.0.0.1:31057';

module.exports = defineConfig({
  testDir: './tests',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false, // pages share one server (single Python worker, global statuses)
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  // Start the client server unless E2E_BASE_URL points to one (a serve.js already on the port is
  // reused, except with E2E_STRICT_SERVERS). The API server (node src/server/app.js, with Redis,
  // MMT and the Python venv) is started by the caller: run.js (npm run e2e), see README.md.
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: 'node serve.js',
    url: BASE_URL,
    reuseExistingServer: !process.env.E2E_STRICT_SERVERS,
    env: { PORT: new URL(BASE_URL).port || '3000', API_URL },
  },
});
