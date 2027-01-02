// Dataset page: the training samples of a model, and the error state of a bad dataset type.
const { test, expect, waitApi, MODEL } = require('../fixtures');

test('shows the training dataset of a model', async ({ page }) => {
  const view = waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/datasets/train/view$`));
  await page.goto(`/models/datasets/${MODEL}/train`);
  await view;
  await expect(page.getByTestId('dataset-table').locator('tbody tr.ant-table-row').first()).toBeVisible();
  // ~3000 flows in Train_samples.csv
  await expect.poll(async () => Number((await page.getByTestId('dataset-total-samples').locator('.ant-statistic-content').innerText()).replace(/\D/g, '')))
    .toBeGreaterThan(100);
  await expect(page.getByTestId('dataset-error')).toHaveCount(0);
});

test('shows an error for an unknown dataset type', async ({ page }) => {
  const view = waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/datasets/bogus/view$`), { status: 400 });
  await page.goto(`/models/datasets/${MODEL}/bogus`);
  await view;
  await expect(page.getByTestId('dataset-error')).toContainText('train or test');
  await expect(page.getByTestId('dataset-total-samples')).toContainText('0');
});
