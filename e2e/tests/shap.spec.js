// SHAP page: global explanation (small sample counts), flow explanation from a prediction, errors.
const { test, expect, waitApi, MODEL } = require('../fixtures');

const BOTNET_REPORT = 'report-botnet_honeypot.pcap-653e62e1-b07a-4610-92d6-70d579efcadd';
const SHAP_FILE = /^\/api\/xai\/jobs\/\d+\/Malware_importance_values\.json$/;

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

const fillNumber = async (page, testId, value) => {
  const input = page.locator(`[data-testid="${testId}"]`).locator('xpath=self::input | .//input').first();
  await input.fill(String(value));
  await input.blur();
};

test.describe('SHAP page', () => {
  test('global SHAP with small sample counts', async ({ page }) => {
    test.slow();
    await page.goto(`/xai/shap/${MODEL}`);
    await fillNumber(page, 'shap-background', 5);
    await fillNumber(page, 'shap-explained', 1);
    const button = page.getByTestId('shap-explain');
    await expect(button).toBeEnabled();
    const fileP = waitApi(page, 'GET', SHAP_FILE, { timeout: 90_000 });
    const [post] = await Promise.all([waitApi(page, 'POST', /^\/api\/xai\/shap$/), button.click()]);
    const body = await post.json();
    expect(body.jobId).toBeTruthy();
    expect(JSON.parse(post.request().postData()).shapConfig).toMatchObject({
      numberBackgroundSamples: 5, numberExplainedSamples: 1,
    });
    const file = await fileP;
    expect(new URL(file.url()).pathname).toContain(`/api/xai/jobs/${body.jobId}/`);
    const chart = page.getByTestId('shap-chart');
    await expect(chart.locator('canvas')).toBeVisible();
    await expect(chart).toContainText('Mean absolute SHAP value');
    await expect(page.getByTestId('shap-top-features').locator('tbody tr.ant-table-row').first()).toBeVisible();
    await expect(button).not.toHaveClass(/ant-btn-loading/);
  });

  test('SHAP of one flow of a prediction', async ({ page, api }) => {
    test.slow();
    const { predictionId, sessionId, direction } = await makePrediction(api);
    const fileP = waitApi(page, 'GET', SHAP_FILE, { timeout: 90_000 });
    const postP = waitApi(page, 'POST', /^\/api\/xai\/shap\/flow$/);
    await page.goto(`/xai/shap/${MODEL}?sampleId=${sessionId}&direction=${direction}&predictionId=${predictionId}`);
    const post = await postP;
    expect(JSON.parse(post.request().postData()).shapFlowConfig).toMatchObject({ predictionId, sessionId: String(sessionId) });
    await fileP;
    const chart = page.getByTestId('shap-chart');
    await expect(chart.locator('canvas')).toBeVisible();
    await expect(chart).toContainText(`Flow sample ID ${sessionId}`);
    await expect(chart).toContainText('SHAP value (impact on the malicious score)');
    await expect(page.getByTestId('shap-background')).toHaveCount(0); // global-only settings hidden
    await expect(page.getByTestId('shap-explain')).not.toHaveClass(/ant-btn-loading/);
  });

  test('unknown prediction: error and the button is usable again', async ({ page }) => {
    const postP = waitApi(page, 'POST', /^\/api\/xai\/shap\/flow$/, { status: 404 });
    await page.goto(`/xai/shap/${MODEL}?sampleId=1&predictionId=predict-does-not-exist`);
    await postP;
    await expect(page.locator('.ant-notification-notice').filter({ hasText: 'SHAP failed' })).toBeVisible();
    const button = page.getByTestId('shap-explain');
    await expect(button).not.toHaveClass(/ant-btn-loading/);
    await expect(button).toBeEnabled();
  });
});
