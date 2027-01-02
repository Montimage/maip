// Predict page: offline prediction of a bundled report, alerts table, Explain handoff to LIME.
const { test, expect, waitApi, MODEL } = require('../fixtures');

// Bundled reports (no MMT run needed): the botnet capture has flagged flows, youtube7 none
const BOTNET = { pcap: 'botnet_honeypot.pcap', report: 'report-botnet_honeypot.pcap-653e62e1-b07a-4610-92d6-70d579efcadd' };
const YOUTUBE = { pcap: 'youtube7.pcap', report: 'report-youtube7.pcap-624b4fe1-422c-4b81-bc4a-2d3a47919b8a' };

const PREDICTION_STATS = /^\/api\/predictions\/predict-[^/]+$/;
const PREDICTION_ATTACKS = /^\/api\/predictions\/predict-[^/]+\/attack$/;

/** Pre-select a PCAP and its report as the Features page does (localStorage read on mount), once per test. */
async function seedPcap(page, { pcap, report }) {
  await page.addInitScript(([p, r]) => {
    if (sessionStorage.getItem('e2e-seeded')) return;
    sessionStorage.setItem('e2e-seeded', '1');
    localStorage.setItem('pendingPredictOfflinePcap', p);
    localStorage.setItem('pendingPredictOfflineReportId', r);
  }, [pcap, report]);
}

/** Click Predict and wait for the queued job's results; returns { predictionId, jobId }. */
async function predict(page) {
  const button = page.getByTestId('predict-button');
  await expect(button).toBeEnabled();
  const statsP = waitApi(page, 'GET', PREDICTION_STATS, { timeout: 90_000 });
  const attacksP = page.waitForResponse((r) => PREDICTION_ATTACKS.test(new URL(r.url()).pathname), { timeout: 90_000 });
  const [post] = await Promise.all([
    waitApi(page, 'POST', /^\/api\/predict\/offline$/),
    button.click(),
  ]);
  const { predictionId, jobId } = await post.json();
  expect(predictionId).toMatch(/^predict-/);
  expect(jobId).toBeTruthy();
  const stats = await statsP;
  expect(new URL(stats.url()).pathname).toBe(`/api/predictions/${predictionId}`);
  await attacksP;
  await expect(page.getByTestId('predict-summary')).toBeVisible();
  await expect(button).not.toHaveClass(/ant-btn-loading/);
  return { predictionId, jobId };
}

const tileValue = async (page, testId) => Number(
  (await page.getByTestId(testId).locator('.ant-statistic-content-value').innerText()).replace(/[^\d.]/g, ''),
);

test.describe('Predict page', () => {
  test('offline prediction flags the botnet flows', async ({ page, api }) => {
    test.slow();
    await seedPcap(page, BOTNET);
    await page.goto(`/predict/${MODEL}`);
    const { jobId } = await predict(page);

    const job = await (await api.get(`/api/queue/status/prediction/${jobId}`)).json();
    expect(job.status).toBe('completed');

    expect(await tileValue(page, 'stat-malicious')).toBeGreaterThan(0);
    expect(await tileValue(page, 'stat-total')).toBeGreaterThanOrEqual(await tileValue(page, 'stat-malicious'));
    await expect(page.getByTestId('predict-verdict')).toContainText('Malicious');

    const alerts = page.getByTestId('predict-alerts');
    await expect(alerts).toBeVisible();
    expect(await alerts.locator('tbody tr.ant-table-row').count()).toBeGreaterThan(0);
    await expect(alerts.locator('th', { hasText: /^Score$/ }).first()).toBeVisible();
    await expect(page.getByTestId('alert-score').first()).toHaveText(/^\d+(\.\d)?%$/);
  });

  test('Explain (LIME) on an alert explains that flow of the prediction', async ({ page }) => {
    test.slow();
    await seedPcap(page, BOTNET);
    await page.goto(`/predict/${MODEL}`);
    const { predictionId } = await predict(page);

    await page.getByTestId('alert-actions').first().click();
    const flowPost = waitApi(page, 'POST', /^\/api\/xai\/lime\/flow$/);
    const filesP = waitApi(page, 'GET', /^\/api\/xai\/jobs\/\d+\/Malware_lime_explanations\.json$/, { timeout: 90_000 });
    await page.getByRole('menuitem', { name: /Explain \(XAI LIME\)/ }).click();

    await expect(page).toHaveURL(new RegExp(`/xai/lime/.+predictionId=${predictionId}`));
    const { jobId } = await (await flowPost).json();
    expect(jobId).toBeTruthy();
    await filesP;
    await expect(page.getByTestId('lime-chart').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('lime-pie')).toBeVisible();
    await expect(page.getByTestId('lime-explain')).not.toHaveClass(/ant-btn-loading/);
    // flows of a prediction have no ground truth, and their sample id is not editable
    await expect(page.getByTestId('lime-ground-truth')).toHaveCount(0);
    await expect(page.getByTestId('lime-sample-id')).toBeDisabled();
  });

  test('normal traffic gives no alerts', async ({ page }) => {
    test.slow();
    await seedPcap(page, YOUTUBE);
    await page.goto(`/predict/${MODEL}`);
    await predict(page);

    expect(await tileValue(page, 'stat-malicious')).toBe(0);
    expect(await tileValue(page, 'stat-total')).toBeGreaterThan(0);
    await expect(page.getByTestId('predict-verdict')).toContainText('Normal');
    await expect(page.getByTestId('predict-alerts')).toHaveCount(0);
  });

  test('visitors cannot predict', async ({ page }) => {
    test.skip(!process.env.E2E_AUTH, 'needs Clerk auth enabled');
    await seedPcap(page, BOTNET);
    await page.goto(`/predict/${MODEL}`);
    await expect(page.getByTestId('predict-button')).toBeDisabled();
  });
});
