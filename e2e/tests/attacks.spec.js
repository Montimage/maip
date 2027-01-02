// Attacks page: random swapping labels at 10%, the target class of label flipping, GAN-driven poisoning.
const { test, expect, waitApi, MODEL } = require('../fixtures');
const { pick, setNumber } = require('./lifecycle-helpers');

const statValue = async (page, testId) => Number((await page.getByTestId(testId)
  .locator('.ant-statistic-content-value').innerText()).replace(/[^\d.]/g, ''));

test('random swapping labels at 10% shows the poisoned dataset', async ({ page }) => {
  await Promise.all([waitApi(page, 'GET', new RegExp(`^/api/models/${MODEL}/datasets/train/view$`)), page.goto(`/attacks/${MODEL}`)]);
  await pick(page, 'attack-type', 'Random swapping labels');
  await expect(page.getByTestId('attack-rate')).toBeVisible();

  const post = waitApi(page, 'POST', /^\/api\/queue\/attack$/);
  await page.getByTestId('attack-perform').click();
  const body = JSON.parse((await post).request().postData());
  expect(body).toMatchObject({ modelId: MODEL, selectedAttack: 'rsl', poisoningRate: 10 });

  await expect(page.getByTestId('attack-poisoned-total')).toBeVisible({ timeout: 110_000 });
  await expect(page.getByTestId('attack-status')).toContainText('Completed');
  const total = await statValue(page, 'attack-poisoned-total');
  const changed = await statValue(page, 'attack-poisoned-count');
  expect(total).toBeGreaterThan(100);
  expect(changed).toBeGreaterThan(0);
  expect(changed).toBeLessThanOrEqual(total * 0.2 + 1); // at most 2 labels per swap
  await expect(page.getByTestId('attack-chart')).toBeVisible();
  await expect(page.getByTestId('attack-compute-impact')).toBeEnabled();

  // The results come back after a reload (same job, nothing queued again)
  let queuedAgain = false;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/queue/attack')) queuedAgain = true; });
  await page.reload();
  await expect(page.getByTestId('attack-poisoned-total')).toBeVisible();
  expect(queuedAgain).toBe(false);
});

test('target labels flipping needs a target class', async ({ page }) => {
  await page.goto(`/attacks/${MODEL}`);
  await pick(page, 'attack-type', 'Target labels flipping');
  await expect(page.getByTestId('attack-perform')).toBeDisabled();
  await page.getByTestId('attack-target-class').getByText('Malware traffic').click();
  await expect(page.getByTestId('attack-perform')).toBeEnabled();
  // another attack type clears the target
  await pick(page, 'attack-type', 'Random swapping labels');
  await expect(page.getByTestId('attack-target-class').locator('input:checked')).toHaveCount(0);
});

test('GAN-driven poisoning with a 1-epoch CTGAN adds synthetic flows', async ({ page }) => {
  test.slow();
  await page.goto(`/attacks/${MODEL}`);
  await pick(page, 'attack-type', 'GAN-driven data poisoning');
  const status = page.getByTestId('ctgan-status');
  await expect(status).not.toContainText('Checking');

  await setNumber(page, 'ctgan-epochs', 1);
  const gen = waitApi(page, 'POST', new RegExp(`^/api/attacks/ctgan/${MODEL}$`), { status: 202 });
  await page.getByTestId('ctgan-generate').click();
  expect(JSON.parse((await gen).request().postData()).epochs).toBe(1);
  await expect(status).toContainText('synthetic flows, generated', { timeout: 240_000 });

  const post = waitApi(page, 'POST', /^\/api\/queue\/attack$/);
  await page.getByTestId('attack-perform').click();
  expect(JSON.parse((await post).request().postData()).selectedAttack).toBe('ctgan');
  await expect(page.getByTestId('attack-poisoned-total')).toBeVisible({ timeout: 110_000 });
  await expect(page.getByTestId('attack-poisoned-count')).toContainText('Synthetic Flows Added');
  expect(await statValue(page, 'attack-poisoned-count')).toBeGreaterThan(0);
});
