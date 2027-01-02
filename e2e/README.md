# E2E tests

Playwright tests that open every page in Chromium and check the page **and the API calls it makes**
against a real API server (Redis, MMT probe, Python worker). CI runs them in
`.github/workflows/e2e.yml`.

- `serve.js` serves the client build and forwards `/api` to the API server on one origin, like
  Caddy in production. Build the client with `REACT_APP_API_URL=/.` so it calls that origin.
- `fixtures.js`: every test fails on an API 5xx, a failed request or an uncaught page error
  (`apiLog.allow(/re/)` for an expected one). `waitApi(page, 'POST', /\/api\/.../)` waits for a
  response and checks its status.
- `tests/routes.spec.js`: every route renders; one spec file per page for its features.

Tests run one at a time (`workers: 1`): the pages share one server and its Python worker.
Authentication is off in the test server (no Clerk keys), so every visitor is an admin; checks that
need sign-in are skipped unless `E2E_AUTH=1`.

## Run locally

```sh
# 1. API server (Redis on 6379, MMT installed, Python venv with requirements.txt)
SERVER_PORT=31057 CLERK_SECRET_KEY= REACT_APP_CLERK_PUBLISHABLE_KEY= node src/server/app.js

# 2. Client build for the same-origin setup, auth off (a key in src/client/.env would turn it on)
cd src/client && REACT_APP_CLERK_PUBLISHABLE_KEY= REACT_APP_API_URL=/. CI=false npm run build && cd ../..

# 3. Tests (starts serve.js on :3000 unless E2E_BASE_URL points to a running client)
cd e2e && npm ci && npx playwright install --only-shell chromium
npx playwright test                 # all
npx playwright test tests/predict.spec.js --headed=false
npx playwright show-report          # after a failure: traces, screenshots, API calls
```

Environment: `E2E_API_URL` (API server for serve.js, default `http://127.0.0.1:31057`),
`E2E_BASE_URL` (test an already running client instead, e.g. a docker-compose stack).

Playwright is pinned to 1.49, the last release that runs on Ubuntu 20.04 hosts; CI uses
Ubuntu 22.04. On a host without the browser's system libraries and no root access, extract them
from the distribution packages (`apt-get download libatk1.0-0 ...; dpkg -x`) and set
`LD_LIBRARY_PATH` and `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`.
