// Retrain page: dataset choices, and a 1-epoch retrain of the pretrained model then the comparison.
// The retrain folder (trainings/<retrainId>) cannot be removed through the API: it stays on the server.
const { test, expect, waitApi, MODEL } = require('../fixtures');
const { pick, setNumber } = require('./lifecycle-helpers');

test('preselects the test samples and warns when training on the test set', async ({ page }) => {
  await page.goto('/models/retrain');
  const datasets = waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/datasets/?$`));
  await pick(page, 'retrain-model', MODEL);
  await datasets;
  await expect(page.getByTestId('retrain-testing-dataset')).toContainText('Test_samples.csv');
  await expect(page.getByTestId('retrain-button')).toBeDisabled();

  await pick(page, 'retrain-training-dataset', 'Test_samples.csv');
  await expect(page.getByTestId('retrain-same-dataset-warning')).toBeVisible();
  await pick(page, 'retrain-training-dataset', 'Train_samples.csv');
  await expect(page.getByTestId('retrain-same-dataset-warning')).toHaveCount(0);
  await expect(page.getByTestId('retrain-button')).toBeEnabled();
});

test('retrains a model for 1 epoch and compares it with the original', async ({ page }) => {
  await page.goto(`/models/retrain/${MODEL}`);
  await expect(page.getByTestId('retrain-testing-dataset')).toContainText('Test_samples.csv');
  await pick(page, 'retrain-training-dataset', 'Train_samples.csv');
  await setNumber(page, 'training-epochs', 1);

  const post = waitApi(page, 'POST', /^\/api\/retrain\/offline$/);
  await page.getByTestId('retrain-button').click();
  const queued = await post;
  const body = JSON.parse(queued.request().postData());
  expect(body).toMatchObject({ modelId: MODEL, trainingDataset: 'Train_samples.csv', testingDataset: 'Test_samples.csv' });
  expect(body.training_parameters.epochs).toBe(1);

  await expect(page.getByTestId('retrain-status')).toContainText('Completed', { timeout: 110_000 });
  const retrainId = (await page.getByTestId('retrain-id').locator('.ant-statistic-content').innerText()).trim();
  expect(retrainId).not.toBe('N/A');

  // Going back to the page shows the same result without queuing again
  await page.goto('/models');
  await page.goto(`/models/retrain/${MODEL}`);
  await expect(page.getByTestId('retrain-id')).toContainText(retrainId);

  const compare = page.getByTestId('retrain-compare');
  await expect(compare).toBeEnabled();
  await compare.click();
  await expect(page).toHaveURL(new RegExp(`/models/compare\\?model1=${MODEL}&model2=${retrainId}$`));
  const results = page.getByTestId('compare-results');
  await expect(results).toBeVisible();
  await expect(results).toContainText('training dataset');
  await expect(results).toContainText('Train_samples.csv');
});
