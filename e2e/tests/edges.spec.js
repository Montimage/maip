// Edge monitoring (admin): register an edge, validation errors, the detail of an edge without agent,
// and removal. No SSH target is needed: the agent is never set up.
const { test, expect, waitApi } = require('../fixtures');

const uniqueName = (tag) => `e2e-${tag}-${Date.now().toString(36)}`;
const HOST_KEY = `SHA256:${'A'.repeat(20)}${'b'.repeat(23)}`; // 43 base64 characters

/** Deletes the edges this test created (by name), whatever happened in the UI. */
async function cleanup(api, names) {
  const res = await api.get('/api/edges');
  if (!res.ok()) return;
  const { edges } = await res.json();
  for (const e of edges || []) {
    if (names.includes(e.name)) await api.delete(`/api/edges/${e.id}`);
  }
}

test.describe('Edges page', () => {
  test('register an edge, then remove it', async ({ page, api }) => {
    const name = uniqueName('reg');
    try {
      await Promise.all([waitApi(page, 'GET', /\/api\/edges$/), page.goto('/edges')]);
      await page.getByTestId('edges-register').first().click();
      const dialog = page.getByRole('dialog', { name: 'Register an edge device' });
      await dialog.getByLabel('Name', { exact: true }).fill(name);
      await dialog.getByLabel('IP address or host name').fill('192.0.2.10');
      await dialog.getByLabel('SSH user').fill('e2e');
      await dialog.getByLabel(/SSH host key fingerprint/).fill(HOST_KEY);

      const created = waitApi(page, 'POST', /\/api\/edges$/, { status: 201 });
      const reloaded = waitApi(page, 'GET', /\/api\/edges$/);
      await dialog.getByRole('button', { name: 'Register' }).click();
      const { edge } = await (await created).json();
      expect(edge).toMatchObject({ name, host: '192.0.2.10', sshUser: 'e2e', agentPinned: false, hostKey: HOST_KEY });
      expect(edge).not.toHaveProperty('token');
      await reloaded;
      await expect(dialog).toBeHidden();

      const row = page.getByRole('row', { name: new RegExp(name) });
      await expect(row).toContainText('e2e@192.0.2.10:22');
      await expect(row).toContainText('Not set up');
      await expect(row).toContainText(HOST_KEY.slice(7, 19)); // short fingerprint

      // expanded row: no agent yet, so no status request to the edge
      await row.getByRole('button', { name: /expand/i }).click();
      await expect(page.getByText('Set up the agent to capture on this edge.')).toBeVisible();

      await row.getByTestId(`edge-remove-${name}`).click();
      const removed = waitApi(page, 'DELETE', new RegExp(`/api/edges/${edge.id}$`));
      await page.locator('.ant-popconfirm').getByRole('button', { name: 'OK' }).click();
      expect((await (await removed).json()).ok).toBe(true);
      await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);
    } finally {
      await cleanup(api, [name]);
    }
  });

  test('an invalid host is rejected with the server message', async ({ page, api }) => {
    const name = uniqueName('bad');
    try {
      await page.goto('/edges');
      await page.getByTestId('edges-register').first().click();
      const dialog = page.getByRole('dialog', { name: 'Register an edge device' });
      await dialog.getByLabel('Name', { exact: true }).fill(name);
      await dialog.getByLabel('IP address or host name').fill('not a host!');
      await dialog.getByLabel('SSH user').fill('e2e');
      const rejected = waitApi(page, 'POST', /\/api\/edges$/, { status: 400 });
      await dialog.getByRole('button', { name: 'Register' }).click();
      const body = await (await rejected).json();
      expect(body.error).toMatch(/host/);
      // the dialog stays open and the error is shown
      await expect(dialog).toBeVisible();
      await expect(page.locator('.ant-notification')).toContainText(/Could not register the edge/);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);
    } finally {
      await cleanup(api, [name]);
    }
  });

  test('lists edges created through the API and refreshes', async ({ page, api }) => {
    const name = uniqueName('api');
    const res = await api.post('/api/edges', { data: { name, host: 'edge.example.test', sshUser: 'ubuntu', sshPort: 2222 } });
    expect(res.status()).toBe(201);
    try {
      await page.goto('/edges');
      const row = page.getByRole('row', { name: new RegExp(name) });
      await expect(row).toContainText('ubuntu@edge.example.test:2222');
      await expect(row).toContainText('recorded at first setup'); // no host key yet
      await expect(page.getByTestId('edges-refresh')).toBeVisible();
      const refreshed = waitApi(page, 'GET', /\/api\/edges$/);
      await page.getByTestId('edges-refresh').click();
      const { edges } = await (await refreshed).json();
      expect(edges.some((e) => e.name === name)).toBe(true);
    } finally {
      await cleanup(api, [name]);
    }
  });
});
