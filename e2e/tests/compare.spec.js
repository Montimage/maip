// Compare page: a model against itself, picked in the selects or given in the URL.
const { test, expect, waitApi, MODEL } = require('../fixtures');
const { pick } = require('./lifecycle-helpers');

test('compares a model with itself using the selects', async ({ page }) => {
  await page.goto('/models/compare');
  await expect(page.getByTestId('compare-results')).toHaveCount(0);

  const left = waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/predictions$`));
  await pick(page, 'compare-model-1', MODEL);
  await left;
  const right = waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/predictions$`));
  await pick(page, 'compare-model-2', MODEL);
  await right;

  const results = page.getByTestId('compare-results');
  await expect(results).toContainText('Both models show comparable performance');
  await expect(results).toContainText('Build configuration');
  await expect(results).toContainText('epochs');
  await expect(results.locator('.cmAD')).toHaveCount(2);
});

test('pre-selects the models given in the URL and locks the selects', async ({ page }) => {
  await page.goto(`/models/compare?model1=${MODEL}&model2=${MODEL}`);
  await expect(page.getByTestId('compare-results')).toBeVisible();
  await expect(page.getByTestId('compare-model-1')).toHaveClass(/ant-select-disabled/);
  await expect(page.getByTestId('compare-model-2')).toHaveClass(/ant-select-disabled/);
});

test('shows an error for a model without predictions', async ({ page, apiLog }) => {
  await page.goto('/models/compare?model1=no-such-model.h5');
  await expect(page.getByText('Could not load no-such-model.h5')).toBeVisible();
  expect(apiLog.calls.some((c) => c.startsWith('GET /api/models/no-such-model.h5/predictions -> 404'))).toBe(true);
});
