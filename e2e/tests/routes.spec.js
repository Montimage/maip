// Every page renders and its initial API calls succeed (no 5xx, no uncaught errors).
const { test, expect, MODEL } = require('../fixtures');

const PAGES = [
  ['/', /MAIP|Montimage/i],
  ['/dpi', /Deep Packet Inspection|DPI/i],
  ['/network', /Network/i],
  ['/features', /Feature/i],
  ['/models', /Models/i],
  ['/models/compare', /Compar/i],
  [`/models/datasets/${MODEL}/train`, /Dataset|Train/i],
  [`/predict/${MODEL}`, /Predict/i],
  ['/rules', /Rule/i],
  [`/xai/shap/${MODEL}`, /SHAP/i],
  [`/xai/lime/${MODEL}`, /LIME/i],
  [`/metrics/accountability/${MODEL}`, /Accountability/i],
  [`/metrics/resilience/${MODEL}`, /Resilience/i],
  ['/build', /Build/i],
  [`/models/retrain/${MODEL}`, /Retrain/i],
  [`/attacks/${MODEL}`, /Attack/i],
  ['/edges', /Edge/i],
];

for (const [path, heading] of PAGES) {
  test(`renders ${path}`, async ({ page, apiLog }) => {
    await page.goto(path);
    await expect(page.locator('body')).toContainText(heading);
    await page.waitForLoadState('networkidle').catch(() => {}); // pages that poll never go idle
    if (path !== '/') expect(apiLog.calls.length, 'the page called the API').toBeGreaterThan(0); // landing page is static
  });
}
