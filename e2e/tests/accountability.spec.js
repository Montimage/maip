// Accountability page: metrics tables of a model and the cutoff slider.
const { test, expect, waitApi, MODEL } = require('../fixtures');

test('shows the metrics of a model and updates them with the cutoff', async ({ page }) => {
  const predictions = waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/predictions$`));
  const currentness = waitApi(page, 'GET', new RegExp(`^/api/metrics/${MODEL}/currentness$`));
  await page.goto(`/metrics/accountability/${MODEL}`);
  await predictions;
  await currentness;

  await expect(page.getByTestId('accountability-perf-table')).toContainText('precision');
  await expect(page.getByTestId('accountability-cm')).toBeVisible();
  const currentnessTable = page.getByTestId('accountability-currentness-table');
  await expect(currentnessTable).toContainText('SHAP');
  await expect(currentnessTable).toContainText('LIME');
  // a ratio, or the hint that the method has not been run on this model yet
  await expect(currentnessTable).toContainText(/prediction time|Not run yet/);

  const threshold = page.getByTestId('accountability-threshold');
  await expect(threshold).toContainText('0.50');
  const handle = page.getByTestId('accountability-cutoff-slider').getByRole('slider');
  await handle.focus();
  for (let i = 0; i < 10; i += 1) await handle.press('ArrowRight');
  await expect(threshold).toContainText('0.60');
  await expect(page.getByTestId('accountability-perf-table')).toContainText('precision');
});

test('shows an error for an unknown model', async ({ page }) => {
  await page.goto('/metrics/accountability/no-such-model.h5');
  await expect(page.getByText('Error Loading Data')).toBeVisible();
});
