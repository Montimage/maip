// Deep Packet Inspection: offline analysis of a sample PCAP, restore of a previous session,
// hand-off to the Network page, and the online mode controls (admin).
const { test, expect, waitApi, pickOption: pickPcap } = require('../fixtures');

const PCAP = 'ssh_brute.pcap'; // small sample

test.describe('DPI page', () => {
  test('offline analysis of a PCAP shows statistics and protocols', async ({ page }) => {
    test.slow();
    await Promise.all([waitApi(page, 'GET', /\/api\/pcaps$/), page.goto('/dpi')]);
    await pickPcap(page, 'dpi-pcap-picker', PCAP);

    const start = waitApi(page, 'POST', /\/api\/dpi\/start\/offline$/);
    // results are fetched once, when the run is over (no polling of /data)
    const data = page.waitForResponse((r) => /\/api\/dpi\/data$/.test(new URL(r.url()).pathname)
      && r.request().method() === 'GET', { timeout: 300_000 });
    await page.getByTestId('dpi-start').click();

    const started = await (await start).json();
    expect(started.sessionId).toBeTruthy();
    const dataRes = await data;
    expect(dataRes.status()).toBe(200);
    expect(new URL(dataRes.url()).searchParams.get('sessionId')).toBe(started.sessionId);
    const body = await dataRes.json();
    expect(Array.isArray(body.hierarchy)).toBe(true);
    expect(body.hierarchy.length).toBeGreaterThan(0);
    expect(body.statistics.totalPackets).toBeGreaterThan(0);
    expect(body.isRunning).toBe(false);

    const packets = page.getByTestId('dpi-stat-packets');
    await expect(packets).toBeVisible();
    await expect(packets).toContainText(String(body.statistics.totalPackets));
    await page.getByRole('tab', { name: 'Protocols' }).click();
    await expect(page.getByRole('heading', { name: 'Protocol Hierarchy' })).toBeVisible();
    await expect(page.getByTestId('dpi-status')).toHaveCount(0); // no longer "Analysing"
  });

  test('View Network hands the PCAP over to the Network page', async ({ page }) => {
    test.slow();
    await page.goto('/dpi');
    await pickPcap(page, 'dpi-pcap-picker', PCAP);
    await page.getByTestId('dpi-start').click();
    await expect(page.getByTestId('dpi-stat-packets')).toBeVisible({ timeout: 300_000 });

    const analysis = waitApi(page, 'GET', /\/api\/network\/analysis$/);
    await page.getByTestId('dpi-view-network').click();
    await expect(page).toHaveURL(/\/network$/);
    const body = await (await analysis).json();
    expect(Array.isArray(body.topUsers)).toBe(true);
    await expect(page.getByTestId('network-results')).toBeVisible();
  });

  test('a PCAP handed over with an expired session is analysed again', async ({ page }) => {
    test.slow();
    // What the Features / Network pages leave for the DPI page, with a session the server does not know
    await page.addInitScript(([pcap]) => {
      if (sessionStorage.getItem('e2e-seeded')) return; // only on the first load
      sessionStorage.setItem('e2e-seeded', '1');
      localStorage.setItem('pendingDPIPcap', pcap);
      localStorage.setItem('dpiPcapSessions', JSON.stringify({ [pcap]: 'dpi_e2e_expired' }));
    }, [PCAP]);
    const status = waitApi(page, 'GET', /\/api\/dpi\/status$/, { status: 404 });
    const start = waitApi(page, 'POST', /\/api\/dpi\/start\/offline$/);
    await page.goto('/dpi');
    expect(new URL((await status).url()).searchParams.get('sessionId')).toBe('dpi_e2e_expired');
    const { sessionId } = await (await start).json();
    await expect(page.getByTestId('dpi-stat-packets')).toBeVisible({ timeout: 300_000 });
    // the new session replaces the expired one for the next hand-off
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('dpiPcapSessions') || '{}'));
    expect(saved).toHaveProperty([PCAP], sessionId); // array path: the file name contains a dot
    expect(await page.evaluate(() => localStorage.getItem('pendingDPIPcap'))).toBeNull();
  });

  test('online mode lists the interfaces (admin)', async ({ page }) => {
    const interfaces = waitApi(page, 'GET', /\/api\/dpi\/interfaces$/);
    const status = waitApi(page, 'GET', /\/api\/dpi\/status$/);
    await page.goto('/dpi');
    const list = await (await interfaces).json();
    expect(Array.isArray(list.interfaces)).toBe(true);
    const st = await (await status).json();
    test.skip(st.isRunning && st.mode === 'online', 'a live capture is already running');

    await page.getByTestId('dpi-mode').getByText('Online (interface)').click();
    await expect(page.getByTestId('dpi-interface')).toBeVisible();
    await expect(page.getByTestId('dpi-pcap-picker')).toHaveCount(0);
    // offline-only actions are disabled in online mode; no capture is started here
    await expect(page.getByTestId('dpi-view-network')).toBeDisabled();
    await expect(page.getByTestId('dpi-stop')).toHaveCount(0);
    if (list.interfaces.length > 0) await expect(page.getByTestId('dpi-start')).toBeEnabled();
  });
});
