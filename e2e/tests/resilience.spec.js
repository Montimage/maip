// Resilience page: impact of an RSL attack (accuracy drop) with both confusion matrices.
const { test, expect, waitApi, MODEL } = require('../fixtures');

test('computes the impact of an RSL attack once, and shows it again after a reload', async ({ page, api }) => {
  test.slow(); // runs an attack, then a retrain (the model's 15 epochs on ~3000 flows)

  // An RSL poisoned dataset for the model, through the queue API
  const queued = await api.post('/api/queue/attack', { data: { modelId: MODEL, selectedAttack: 'rsl', poisoningRate: 10 } });
  expect(queued.status()).toBeLessThan(300);
  const { jobId } = await queued.json();
  await expect.poll(async () => (await (await api.get(`/api/queue/status/adversarial-attacks/${jobId}`)).json()).status,
    { timeout: 110_000, intervals: [1000, 2000, 5000] }).toBe('completed');

  // Coming from the Attacks page pre-selects the attack but does not start anything
  let retrains = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/retrain/offline')) retrains += 1; });
  await page.goto(`/metrics/resilience/${MODEL}?attack_type=rsl`);
  await expect(page.getByTestId('resilience-cm-before')).toBeVisible();
  await expect(page.getByTestId('resilience-attack')).toContainText('Random swapping labels');
  await page.waitForTimeout(1500);
  expect(retrains).toBe(0);

  const post = waitApi(page, 'POST', /^\/api\/retrain\/offline$/);
  await page.getByTestId('resilience-compute').click();
  const body = JSON.parse((await post).request().postData());
  expect(body).toMatchObject({ modelId: MODEL, trainingDataset: 'rsl_poisoned_dataset.csv', testingDataset: 'Test_samples.csv' });

  const impact = page.getByTestId('resilience-impact');
  await expect(impact).toContainText('pts', { timeout: 200_000 });
  await expect(impact).toContainText(/(High|Medium|Low) resilience/);
  await expect(page.getByTestId('resilience-cm-after')).toBeVisible();
  const drop = Number((await impact.innerText()).match(/(-?\d+\.\d+) pts/)[1]);
  expect(Math.abs(drop)).toBeLessThanOrEqual(100);

  // A reload shows the same result from the finished retrain: no second job
  await page.reload();
  await expect(page.getByTestId('resilience-impact')).toContainText(`${drop.toFixed(2)} pts`);
  await expect(page.getByTestId('resilience-cm-after')).toBeVisible();
  expect(retrains).toBe(1);
});

test('shows the original model without an attack', async ({ page }) => {
  await page.goto(`/metrics/resilience/${MODEL}`);
  await expect(page.getByTestId('resilience-cm-before')).toBeVisible();
  await expect(page.getByTestId('resilience-impact')).toHaveCount(0);
});
