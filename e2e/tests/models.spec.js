// Models page: list, build configuration, dataset links, rename and delete (on a throwaway model).
const { test, expect, waitApi, MODEL } = require('../fixtures');
const { buildThrowawayModel, deleteModels } = require('./lifecycle-helpers');

const row = (page, modelId) => page.locator(`[data-testid="models-table"] tr[data-row-key="${modelId}"]`);

test('lists the models and shows how one was built', async ({ page }) => {
  const list = waitApi(page, 'GET', /^\/api\/models$/);
  await page.goto('/models');
  const { models } = await (await list).json();
  expect(models.map((m) => m.modelId)).toContain(MODEL);

  const r = row(page, MODEL);
  await expect(r).toBeVisible();
  await r.locator('.ant-table-row-expand-icon').click();
  await expect(page.getByTestId('model-build-config')).toContainText('training_parameters');

  await r.getByRole('button', { name: 'View train dataset' }).click();
  await expect(page).toHaveURL(new RegExp(`/models/datasets/${MODEL}/train$`));
});

test('downloads a model as <id>.h5', async ({ page }) => {
  await page.goto('/models');
  await row(page, MODEL).getByRole('button', { name: `Actions for ${MODEL}` }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download model' }).click();
  expect((await download).suggestedFilename()).toBe(MODEL);
});

test('renames a model, rejects invalid names, then deletes it', async ({ page, api }) => {
  test.slow(); // builds a model first
  const modelId = await buildThrowawayModel(api);
  const renamed = `e2e-renamed-${Date.now()}.h5`;
  try {
    await page.goto('/models');
    await expect(row(page, modelId)).toBeVisible();

    // Rename: an invalid name is refused before any request
    await row(page, modelId).getByRole('button', { name: `Actions for ${modelId}` }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const input = page.getByTestId('model-rename-input');
    await input.fill('../bad name');
    await page.getByTestId('model-rename-save').click();
    await expect(page.locator('.ant-notification')).toContainText('Invalid model name');

    await input.fill(renamed.replace(/\.h5$/, ''));
    const put = waitApi(page, 'PUT', new RegExp(`^/api/models/${modelId}$`));
    await page.getByTestId('model-rename-save').click();
    expect((await (await put).json()).modelId).toBe(renamed);
    await expect(row(page, renamed)).toBeVisible();
    await expect(row(page, modelId)).toHaveCount(0);

    // Delete, confirmed in the dialog; the list is fetched again
    await row(page, renamed).getByRole('button', { name: `Actions for ${renamed}` }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const del = waitApi(page, 'DELETE', new RegExp(`^/api/models/${renamed}$`));
    const refetch = waitApi(page, 'GET', /^\/api\/models$/);
    await page.locator('.ant-modal-confirm').getByRole('button', { name: 'Delete' }).click();
    await del;
    await refetch;
    await expect(row(page, renamed)).toHaveCount(0);
  } finally {
    await deleteModels(api, modelId, renamed);
  }
});
