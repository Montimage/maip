// Network analysis: results of a PCAP with a DPI report, and the DPI run started for a PCAP without one.
const { test, expect, waitApi, pickOption: pickPcap } = require('../fixtures');

const WITH_REPORT = 'brave.pcap'; // bundled with a DPI report
// Small samples first: one of them may have no DPI report yet
const CANDIDATES = ['youtube7.pcap', 'video4.pcap', 'movievn2.pcap', 'cairn.pcap', 'web_cairn.pcap', 'gmail.pcap', 'ssh_brute.pcap'];

test.describe('Network page', () => {
  test('shows top users, topology and links of a PCAP', async ({ page }) => {
    await Promise.all([waitApi(page, 'GET', /\/api\/pcaps$/), page.goto('/network')]);
    await pickPcap(page, 'network-pcap-picker', WITH_REPORT);

    const analysis = waitApi(page, 'GET', /\/api\/network\/analysis$/);
    await page.getByTestId('network-view').click();
    const res = await analysis;
    expect(new URL(res.url()).searchParams.get('pcap')).toBe(WITH_REPORT);
    const body = await res.json();
    expect(body.topUsers.length).toBeGreaterThan(0);
    expect(Array.isArray(body.topology.nodes)).toBe(true);
    expect(Array.isArray(body.topLinks)).toBe(true);

    const results = page.getByTestId('network-results');
    await expect(results).toBeVisible();
    await expect(results.getByText('Top Users')).toBeVisible();
    // first top user's IP is listed
    await expect(results.getByText(body.topUsers[0].ip, { exact: true }).first()).toBeVisible();
  });

  test('runs DPI first when the PCAP has no report', async ({ page, api }) => {
    test.slow();
    let pcap = null;
    for (const name of CANDIDATES) {
      const r = await api.get(`/api/network/analysis?pcap=${encodeURIComponent(name)}`);
      if (r.status() === 404) {
        const body = await r.json();
        expect(body.code).toBe('DPI_REQUIRED');
        pcap = name;
        break;
      }
    }
    test.skip(!pcap, 'every candidate PCAP already has a DPI report');

    await page.goto('/network');
    await pickPcap(page, 'network-pcap-picker', pcap);
    const first = waitApi(page, 'GET', /\/api\/network\/analysis$/, { status: 404 });
    const start = waitApi(page, 'POST', /\/api\/dpi\/start\/offline$/);
    await page.getByTestId('network-view').click();
    await first;
    const started = await (await start).json();
    expect(started.sessionId).toBeTruthy();
    await expect(page.getByTestId('network-dpi-progress')).toBeVisible();

    const done = await page.waitForResponse((r) => /\/api\/network\/analysis$/.test(new URL(r.url()).pathname)
      && r.status() === 200, { timeout: 300_000 });
    expect(Array.isArray((await done.json()).topUsers)).toBe(true);
    await expect(page.getByTestId('network-dpi-progress')).toHaveCount(0);
    await expect(page.getByTestId('network-results')).toBeVisible();
    await expect(page.getByTestId('network-error')).toHaveCount(0);
  });

  test('View DPI hands the PCAP over to the DPI page', async ({ page }) => {
    test.slow();
    await page.goto('/network');
    await pickPcap(page, 'network-pcap-picker', WITH_REPORT);
    await page.getByTestId('network-view-dpi').click();
    await expect(page).toHaveURL(/\/dpi$/);
    // the DPI page picked the PCAP up (and analyses it or restores a previous run)
    await expect(page.getByTestId('dpi-pcap-picker')).toContainText(WITH_REPORT);
    expect(await page.evaluate(() => localStorage.getItem('pendingDPIPcap'))).toBeNull();
    // let the run finish so it does not overlap the next test
    await expect(page.getByTestId('dpi-stat-packets')).toBeVisible({ timeout: 300_000 });
  });
});
