/**
 * Shared test fixtures.
 *   apiLog   (automatic) records every /api response of the page; a test fails on any 5xx,
 *            failed request or uncaught page error, unless allowed with apiLog.allow(/re/).
 *   api      request context on the same origin, for setup and API assertions.
 *   waitApi  waitApi(page, 'POST', /\/api\/predict\/offline$/) -> the response (asserts 2xx).
 */
const base = require('@playwright/test');

const MODEL = 'sae-dense-cicids2017.h5';

const test = base.test.extend({
  apiLog: [async ({ page }, use, testInfo) => {
    const calls = [];
    const problems = [];
    const allowed = [];
    const isAllowed = (text) => allowed.some((re) => re.test(text));
    page.on('response', (r) => {
      const url = new URL(r.url());
      if (!url.pathname.startsWith('/api')) return;
      const line = `${r.request().method()} ${url.pathname}${url.search} -> ${r.status()}`;
      calls.push(line);
      if (r.status() >= 500 && !isAllowed(line)) problems.push(line);
    });
    page.on('requestfailed', (r) => {
      const url = new URL(r.url());
      const reason = r.failure() ? r.failure().errorText : '';
      // requests cancelled by a navigation or an unmount are not failures
      if (url.pathname.startsWith('/api') && !/ERR_ABORTED|cancelled/i.test(reason)) {
        const line = `${r.method()} ${url.pathname} failed: ${reason}`;
        if (!isAllowed(line)) problems.push(line);
      }
    });
    page.on('pageerror', (e) => { if (!isAllowed(e.message)) problems.push(`page error: ${e.message}`); });
    await use({ calls, allow: (re) => allowed.push(re) });
    await testInfo.attach('api-calls', { body: calls.join('\n') || '(none)', contentType: 'text/plain' });
    base.expect(problems, `API/page problems:\n${problems.join('\n')}`).toEqual([]);
  }, { auto: true }],

  api: async ({ playwright, baseURL }, use) => {
    const ctx = await playwright.request.newContext({ baseURL });
    await use(ctx);
    await ctx.dispose();
  },
});

/** Wait for an API response of the page; asserts a 2xx status unless `status` is given. */
async function waitApi(page, method, pathRe, { status, timeout = 60_000 } = {}) {
  const res = await page.waitForResponse((r) => r.request().method() === method
    && pathRe.test(new URL(r.url()).pathname), { timeout });
  if (status !== undefined) base.expect(res.status()).toBe(status);
  else base.expect(res.status(), `${method} ${res.url()}`).toBeLessThan(300);
  return res;
}

/**
 * Picks an option in the antd Select wrapped by the given data-testid (PcapPicker etc.).
 * Clicks the selector, not the input: a selected value overlays the search input.
 */
async function pickOption(page, testId, name) {
  const root = page.getByTestId(testId);
  await root.locator('.ant-select-selector').click();
  await root.getByRole('combobox').fill(name);
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: name }).first().click();
}

module.exports = { test, expect: base.expect, waitApi, pickOption, MODEL };
