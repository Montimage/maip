// LIME page: a test-set sample (and one past the end), a flow of a prediction, errors.
const { test, expect, waitApi, MODEL } = require('../fixtures');

const BOTNET_REPORT = 'report-botnet_honeypot.pcap-653e62e1-b07a-4610-92d6-70d579efcadd';
const LIME_FILE = /^\/api\/xai\/jobs\/\d+\/Malware_lime_explanations\.json$/;
const PROBS_FILE = /^\/api\/xai\/jobs\/\d+\/instance_probs\.json$/;

/** One CSV line, with quoted fields that contain commas ("['10.0.0.1', '10.0.0.2']"). */
const parseCsvLine = (line) => {
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
};

/** A finished prediction of the botnet report (through the API) and its first flagged flow. */
async function makePrediction(api) {
  const { csvFiles } = await (await api.get(`/api/reports/${BOTNET_REPORT}`)).json();
  const res = await api.post('/api/predict/offline', {
    data: { modelId: MODEL, reportId: BOTNET_REPORT, reportFileName: csvFiles[0] },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { jobId, predictionId } = await res.json();
  await expect.poll(async () => (await (await api.get(`/api/predict/job/${jobId}`)).json()).status,
    { timeout: 90_000, intervals: [1000] }).toBe('completed');
  const csv = (await (await api.get(`/api/predictions/${predictionId}/attack`)).text()).trim().split('\n');
  expect(csv.length, 'the botnet report has flagged flows').toBeGreaterThan(1);
  const header = parseCsvLine(csv[0]);
  const row = parseCsvLine(csv[1]);
  return {
    predictionId,
    sessionId: row[header.indexOf('ip.session_id')],
    direction: row[header.indexOf('meta.direction')],
  };
}

const sampleInput = (page) => page.locator('[data-testid="lime-sample-id"]').locator('xpath=self::input | .//input').first();

test.describe('LIME page', () => {
  test('explains a test-set sample', async ({ page }) => {
    test.slow();
    const fileP = waitApi(page, 'GET', LIME_FILE, { timeout: 90_000 });
    const probsP = waitApi(page, 'GET', PROBS_FILE, { timeout: 90_000 });
    const postP = waitApi(page, 'POST', /^\/api\/xai\/lime$/);
    await page.goto(`/xai/lime/${MODEL}?sampleId=3`); // runs at once for a sample in the URL
    const post = await postP;
    expect(JSON.parse(post.request().postData()).limeConfig).toMatchObject({ sampleId: 3 });
    await Promise.all([fileP, probsP]);
    await expect(page.getByTestId('lime-chart').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('lime-pie')).toBeVisible();
    await expect(page.getByTestId('lime-probs')).toContainText('Malware traffic');
    await expect(page.getByTestId('lime-ground-truth')).toContainText(/Normal traffic|Malware traffic/);
    await expect(page.getByTestId('lime-prediction')).toContainText('Sample ID 3');
    await expect(page.getByTestId('lime-explain')).not.toHaveClass(/ant-btn-loading/);
  });

  test('a sample id past the end of the test set is refused without crashing', async ({ page, apiLog }) => {
    await page.goto(`/xai/lime/${MODEL}?sampleId=999999`);
    await expect(page.locator('.ant-notification-notice').filter({ hasText: 'Sample ID must be between' })).toBeVisible();
    await expect(page.getByTestId('lime-explain')).toBeDisabled();
    await expect(page.getByTestId('lime-ground-truth')).toHaveCount(0);
    // typing another out-of-range id keeps the page usable
    await sampleInput(page).fill('123456');
    await expect(page.getByText(/The test set has \d+ samples/)).toBeVisible();
    await sampleInput(page).fill('0');
    await expect(page.getByTestId('lime-explain')).toBeEnabled();
    expect(apiLog.calls.filter((c) => c.startsWith('POST /api/xai/lime'))).toEqual([]);
  });

  test('explains a flow of a prediction, with its probabilities', async ({ page, api, apiLog }) => {
    test.slow();
    const { predictionId, sessionId, direction } = await makePrediction(api);
    const fileP = waitApi(page, 'GET', LIME_FILE, { timeout: 90_000 });
    const probsP = waitApi(page, 'GET', PROBS_FILE, { timeout: 90_000 });
    const postP = waitApi(page, 'POST', /^\/api\/xai\/lime\/flow$/);
    await page.goto(`/xai/lime/${MODEL}?sampleId=${sessionId}&direction=${direction}&predictionId=${predictionId}`);
    const post = await postP;
    expect(JSON.parse(post.request().postData()).limeFlowConfig).toMatchObject({ predictionId, sessionId: String(sessionId) });
    await Promise.all([fileP, probsP]);
    await expect(page.getByTestId('lime-chart').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('lime-pie')).toBeVisible();
    await expect(page.getByTestId('lime-prediction')).toContainText(`Flow ${sessionId}`);
    await expect(page.getByTestId('lime-sample-id')).toBeDisabled();
    // the test-set predictions (ground truth of samples) are not fetched for flows
    expect(apiLog.calls.filter((c) => /^GET \/api\/models\/[^ ]+\/predictions /.test(c))).toEqual([]);
  });

  test('unknown prediction: error and the button is usable again', async ({ page }) => {
    const postP = waitApi(page, 'POST', /^\/api\/xai\/lime\/flow$/, { status: 404 });
    await page.goto(`/xai/lime/${MODEL}?sampleId=1&predictionId=predict-does-not-exist`);
    await postP;
    await expect(page.locator('.ant-notification-notice').filter({ hasText: 'LIME failed' })).toBeVisible();
    const button = page.getByTestId('lime-explain');
    await expect(button).not.toHaveClass(/ant-btn-loading/);
    await expect(button).toBeEnabled();
  });
});
