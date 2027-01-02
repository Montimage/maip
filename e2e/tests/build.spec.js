// Build page: waits for datasets, and a small build (1 epoch) from the bundled MMT reports, queued
// on the model-training queue and followed through the job events.
const { test, expect, waitApi } = require('../fixtures');
const { MALICIOUS_REPORT, NORMAL_REPORT, pick, setNumber, deleteModels } = require('./lifecycle-helpers');

test('waits for datasets', async ({ page }) => {
  await Promise.all([waitApi(page, 'GET', /^\/api\/reports$/), page.goto('/build')]);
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

    const post = waitApi(page, 'POST', /^\/api\/build$/, { status: 202 });
    const events = page.waitForRequest((r) => /\/api\/queue\/events\/model-training\//.test(r.url()));
    await page.getByTestId('build-button').click();
    const started = await post;
    const body = JSON.parse(started.request().postData());
    expect(body.buildConfig.training_parameters.epochs).toBe(1);
    const { buildId, jobId } = await started.json();
    expect(jobId).toBeTruthy();
    modelId = `${buildId}.h5`;
    await events; // followed by push, not polling

    // Reload while it runs: the page resumes the job it remembered
    const { status } = await (await api.get(`/api/queue/status/model-training/${jobId}`)).json();
    if (status === 'waiting' || status === 'active') {
      const resumed = page.waitForRequest((r) => r.url().includes(`/api/queue/events/model-training/${jobId}`));
      await page.reload();
      await resumed;
      await expect(page.getByTestId('build-status-tile')).toContainText(/Training|Waiting/);
    }

    await expect(page).toHaveURL(/\/models$/, { timeout: 300_000 });
    await expect(page.locator(`[data-testid="models-table"] tr[data-row-key="${modelId}"]`)).toBeVisible();
  } finally {
    await deleteModels(api, modelId);
  }
});
