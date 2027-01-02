// Rule-based detection: offline detection on a PCAP, rule selection and XML viewer, online controls.
const { test, expect, waitApi, pickOption: pickPcap } = require('../fixtures');

const PCAP = 'ssh_brute.pcap'; // triggers the SSH brute force rule

const tileValue = async (tile) => Number((await tile.locator('.ant-statistic-content-value').innerText()).replace(/\D/g, ''));

test.describe('Rules page', () => {
  test('offline detection lists the alerts of a PCAP', async ({ page }) => {
    test.slow();
    await Promise.all([waitApi(page, 'GET', /\/api\/pcaps$/), page.goto('/rules')]);
    await pickPcap(page, 'rules-pcap-picker', PCAP);

    // queued (202 at once), followed through the job events, then the alerts of the session
    const detect = waitApi(page, 'POST', /\/api\/security\/rule-based\/offline$/, { status: 202 });
    const alerts = waitApi(page, 'GET', /\/api\/security\/rule-based\/alerts$/, { timeout: 300_000 });
    await page.getByTestId('rules-detect').click();
    const queued = await (await detect).json();
    expect(JSON.parse((await detect).request().postData()).wait).toBe(false);
    expect(queued).toMatchObject({ queued: true, queueName: 'rule-based-detection' });
    const alertsRes = await alerts;
    expect(new URL(alertsRes.url()).searchParams.get('sessionId')).toBe(queued.sessionId);
    const body = await alertsRes.json();
    expect(Array.isArray(body.alerts)).toBe(true);
    expect(body.alerts.length).toBeGreaterThan(0);

    await expect(page.getByTestId('rules-stats')).toBeVisible();
    expect(await tileValue(page.getByTestId('rules-stat-triggered'))).toBeGreaterThan(0);
    expect(await tileValue(page.getByTestId('rules-stat-alerts'))).toBeGreaterThan(0);
    const rows = page.getByTestId('rules-alerts').locator('tbody tr.ant-table-row');
    await expect(rows.first()).toBeVisible();
    // aggregated alerts (server default) are shown as they are, 10 per page
    if (body.aggregated) await expect(rows).toHaveCount(Math.min(10, body.alerts.length));

    // the row menu (antd Dropdown `menu` prop) opens
    await rows.first().getByRole('button', { name: 'Actions' }).click();
    await expect(page.getByRole('menuitem', { name: /Ask Assistant/ })).toBeVisible();
    await page.keyboard.press('Escape');

    // another PCAP clears the previous results
    await pickPcap(page, 'rules-pcap-picker', 'brave.pcap');
    await expect(page.getByTestId('rules-stats')).toHaveCount(0);
    await expect(rows).toHaveCount(0);
  });

  test('rule selection and XML source in the rules drawer', async ({ page }) => {
    const list = waitApi(page, 'GET', /\/api\/security\/rule-based\/rules$/);
    await page.goto('/rules');
    const { rules } = await (await list).json();
    expect(rules.length).toBeGreaterThan(1);
    const button = page.getByTestId('rules-open-drawer');
    await expect(button).toHaveText(`Rules: all ${rules.length}`);

    await button.click();
    const drawer = page.locator('.ant-drawer-content');
    await expect(drawer).toBeVisible();
    const first = rules[0];
    await drawer.getByTestId('rules-use-only').fill(String(first.id));
    await drawer.getByRole('button', { name: 'Apply' }).click();
    await expect(button).toHaveText(`Rules: 1 of ${rules.length}`);
    await expect(drawer.locator('tbody tr.ant-table-row')).toHaveCount(1);

    const withXml = rules.find((r) => r.hasXml);
    if (withXml) {
      await drawer.getByRole('button', { name: 'Show all' }).click();
      await expect(button).toHaveText(`Rules: all ${rules.length}`);
      await drawer.getByTestId('rules-use-only').fill(String(withXml.id));
      await drawer.getByRole('button', { name: 'Apply' }).click();
      const xml = waitApi(page, 'GET', new RegExp(`/api/security/rule-based/rules/${withXml.id}/xml$`));
      await drawer.getByRole('button', { name: 'XML' }).click();
      const text = await (await xml).text();
      const modal = page.getByRole('dialog', { name: new RegExp(`Rule ${withXml.id}`) });
      await expect(modal).toBeVisible();
      await expect(modal.locator('pre')).toContainText(text.trim().split('\n')[0].trim());
      await modal.getByRole('button', { name: 'Close' }).first().click();
      await expect(modal).toBeHidden();
    }
  });

  test('online mode controls (admin)', async ({ page }) => {
    const interfaces = waitApi(page, 'GET', /\/api\/predict\/interfaces$/);
    const status = waitApi(page, 'GET', /\/api\/security\/rule-based\/status$/);
    await page.goto('/rules');
    const st = await (await status).json();
    const list = await (await interfaces).json();
    expect(Array.isArray(list.interfaces)).toBe(true);

    if (st.running && st.mode === 'online') {
      // a live capture already runs: the page restores online mode so Stop is reachable
      await expect(page.getByTestId('rules-stop')).toBeEnabled();
      await expect(page.getByTestId('rules-mode')).toContainText('Online');
      return;
    }
    await page.getByTestId('rules-mode').getByText('Online (interface)').click();
    await expect(page.getByTestId('rules-interface')).toBeVisible();
    await expect(page.getByTestId('rules-pcap-picker')).toHaveCount(0);
    // no interface chosen yet: Start disabled; nothing running: Stop disabled
    await expect(page.getByTestId('rules-start')).toBeDisabled();
    await expect(page.getByTestId('rules-stop')).toBeDisabled();
    // no live polling while nothing runs
    const before = (await page.evaluate(() => performance.getEntriesByType('resource')
      .filter((e) => e.name.includes('/rule-based/alerts')).length));
    await page.waitForTimeout(4000);
    const after = (await page.evaluate(() => performance.getEntriesByType('resource')
      .filter((e) => e.name.includes('/rule-based/alerts')).length));
    expect(after).toBe(before);
  });
});
