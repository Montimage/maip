// Build page: status on mount, and a small build (1 epoch) from the bundled MMT reports.
const { test, expect, waitApi } = require('../fixtures');
const { MALICIOUS_REPORT, NORMAL_REPORT, pick, setNumber, deleteModels } = require('./lifecycle-helpers');

test('reads the build status on mount and waits for datasets', async ({ page }) => {
  const status = waitApi(page, 'GET', /^\/api\/build$/);
  await page.goto('/build');
  const { buildStatus } = await (await status).json();
  test.skip(buildStatus.isRunning, 'a build is already running on the server');
  await expect(page.getByTestId('build-status-tile')).toContainText('Waiting');
  await expect(page.getByTestId('build-button')).toBeDisabled();
});

test('builds a model, resumes after a reload, then lands on the models list', async ({ page, api }) => {
  test.slow();
  let modelId = null;
  try {
    await page.goto('/build');
    await pick(page, 'build-malicious-dataset', MALICIOUS_REPORT);
    await pick(page, 'build-normal-dataset', NORMAL_REPORT);
    await setNumber(page, 'training-epochs', 1);
    await expect(page.getByTestId('build-status-tile')).toContainText('Ready');

    const post = waitApi(page, 'POST', /^\/api\/build$/);
    await page.getByTestId('build-button').click();
    const started = await post;
    const body = JSON.parse(started.request().postData());
    expect(body.buildConfig.training_parameters.epochs).toBe(1);
    const { lastBuildId } = await started.json();
    modelId = `${lastBuildId}.h5`;

    // Reload while it runs: the page reads GET /api/build and follows the same build
    const { buildStatus } = await (await api.get('/api/build')).json();
    if (buildStatus.isRunning) {
      const status = waitApi(page, 'GET', /^\/api\/build$/);
      await page.reload();
      await status;
      await expect(page.getByTestId('build-status-tile')).toContainText(/Training|Building|Another build/);
    }

    await expect(page).toHaveURL(/\/models$/, { timeout: 300_000 });
    await expect(page.locator(`[data-testid="models-table"] tr[data-row-key="${modelId}"]`)).toBeVisible();
  } finally {
    await deleteModels(api, modelId);
  }
});
