# E2E tests

Playwright tests that open every page in Chromium and check the page **and the API calls it makes**
against a real API server (Redis, MMT probe, Python worker). CI runs them in
`.github/workflows/e2e.yml`.

- `serve.js` serves the client build and forwards `/api` to the API server on one origin, like
  Caddy in production. Build the client with `REACT_APP_API_URL=/.` so it calls that origin.
- `fixtures.js`: every test fails on an API 5xx, a failed request or an uncaught page error
  (`apiLog.allow(/re/)` for an expected one). `waitApi(page, 'POST', /\/api\/.../)` waits for a
  response and checks its status.
- `tests/routes.spec.js`: every route renders; one spec file per page for its features;
  `tests/api.spec.js`: API-only checks (retention, queued MMT analysis, removed routes).

Tests run one at a time (`workers: 1`): the pages share one server and its Python worker.
Authentication is off in the test server (no Clerk keys), so every visitor is an admin; checks that
need sign-in are skipped unless `E2E_AUTH=1`.

## Run locally

Needs Redis on 6379, MMT installed and the Python dependencies (`PYTHON_CMD=/path/to/venv/bin/python`).

```sh
cd e2e && npm ci && npx playwright install --only-shell chromium && cd ..
npm run e2e                          # all specs
npm run e2e -- rules build           # some specs (tests/<name>.spec.js)
npm run e2e -- --no-build api        # reuse the client build
```

`npm run e2e` (`e2e/run.js`) builds the client with sign-in off (it refuses a build that has a
Clerk key), starts its own API server (port 31158, Redis database 14, no Clerk, no OpenAI, no
retention runs; log in `e2e/test-results-server.log`) and client server (`serve.js` on 3100),
runs Playwright, then stops them and cleans up: new files in the server output folders, changes to
`src/server/data/*.json`, and the test Redis database. It never touches a development server on
other ports. Options: `--no-build`, `--keep` (no cleanup), `--headed`.
`npx playwright show-report` after a failure: traces, screenshots, API calls.

Environment: `E2E_API_PORT` (31158), `E2E_CLIENT_PORT` (3100), `E2E_REDIS_URL`
(`redis://127.0.0.1:6379/14`: not the database of a development server, whose queue workers
would take the test jobs).

Against servers you started yourself: `E2E_API_URL=http://127.0.0.1:31057 npx playwright test`
in `e2e/` (starts `serve.js` on 3000 unless `E2E_BASE_URL` points to a running client, e.g. a
docker-compose stack). Build the client with `REACT_APP_CLERK_PUBLISHABLE_KEY=` and
`REACT_APP_API_URL=/.` first.

Playwright is pinned to 1.49, the last release that runs on Ubuntu 20.04 hosts; CI uses
Ubuntu 22.04. On a host without the browser's system libraries and no root access, extract them
from the distribution packages (`apt-get download libatk1.0-0 ...; dpkg -x`) and set
`LD_LIBRARY_PATH` and `PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1`.
