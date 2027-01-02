// Feature extraction: queued extraction followed through the job events, label column, the
// restore of previous features (with their label) when a PCAP is handed over, hand-off to DPI.
const { test, expect, waitApi, pickOption: pickPcap } = require('../fixtures');

const PCAP = 'ssh_brute.pcap';

test.describe('Features page', () => {
  test('extracts labelled features through a queued job and restores them on a hand-off', async ({ page }) => {
    test.slow();
    await Promise.all([waitApi(page, 'GET', /\/api\/pcaps$/), page.goto('/features')]);
    await pickPcap(page, 'features-pcap-picker', PCAP);
    await page.getByTestId('features-label').getByText('Malicious').click();

    const extract = waitApi(page, 'POST', /\/api\/features\/extract$/, { status: 202 });
    const events = waitApi(page, 'GET', /\/api\/queue\/events\/feature-extraction\/[^/]+$/);
    await page.getByTestId('features-extract').click();

    const queued = await (await extract).json();
    expect(queued.queued).toBe(true);
    expect(queued.jobId).toBeTruthy();
    expect(new URL((await events).url()).pathname).toContain(`/feature-extraction/${queued.jobId}`);
    const req = JSON.parse((await extract).request().postData());
    expect(req).toMatchObject({ pcapFile: PCAP, isMalicious: true, wait: false });

    const flows = page.getByTestId('features-stat-flows');
    await expect(flows).toBeVisible({ timeout: 300_000 });
    expect(Number((await flows.locator('.ant-statistic-content-value').innerText()).replace(/\D/g, ''))).toBeGreaterThan(0);
    const table = page.getByTestId('features-table');
    await expect(table.getByRole('columnheader', { name: /^malware/i }).first()).toBeVisible();
    await expect(table.locator('tbody tr.ant-table-row').first()).toBeVisible();
    await expect(page.getByTestId('features-download')).toBeEnabled();
    await expect(page.getByTestId('features-predict')).toBeEnabled();

    // the PCAP -> report mapping lets the Predict page and the DPI hand-off reuse the report
    const map = await page.evaluate(() => JSON.parse(localStorage.getItem('pcapToReport') || '{}'));
    expect(map[PCAP]).toMatch(/^report-/);

    // Hand-off from the DPI page ("Extract Features"): the previous features are restored with
    // their label (the malware column holds 1: Malicious, not Normal)
    await page.evaluate((pcap) => {
      localStorage.setItem('pendingFeatureExtractionPcap', pcap);
      localStorage.setItem('pendingFeatureExtractionFromDPI', 'true');
    }, PCAP);
    const retrieve = waitApi(page, 'GET', /\/api\/features\/retrieve\/report-[^/]+$/);
    await page.reload();
    const res = await retrieve;
    expect(new URL(res.url()).pathname).toContain(map[PCAP]);
    expect((await res.json()).csvContent.split('\n')[0]).toMatch(/malware/);
    await expect(page.getByTestId('features-stat-flows')).toBeVisible();
    await expect(page.getByTestId('features-pcap-picker')).toContainText(PCAP);
    const label = page.getByTestId('features-label');
    await expect(label.getByRole('checkbox', { name: 'Malicious' })).toBeChecked();
    await expect(label.getByRole('checkbox', { name: 'Normal' })).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem('pendingFeatureExtractionPcap'))).toBeNull();
  });

  test('View DPI hands the PCAP over to the DPI page', async ({ page }) => {
    test.slow();
    await page.goto('/features');
    await pickPcap(page, 'features-pcap-picker', PCAP);
    await page.getByTestId('features-view-dpi').click();
    await expect(page).toHaveURL(/\/dpi$/);
    await expect(page.getByTestId('dpi-pcap-picker')).toContainText(PCAP);
    await expect(page.getByTestId('dpi-stat-packets')).toBeVisible({ timeout: 300_000 });
  });
});
