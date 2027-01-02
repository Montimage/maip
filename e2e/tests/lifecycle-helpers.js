// Helpers of the model lifecycle specs (models, build, retrain, attacks, resilience ...).
const { expect } = require('../fixtures');

// MMT reports bundled with the app (GET /api/reports)
const MALICIOUS_REPORT = 'report-botnet_honeypot.pcap-653e62e1-b07a-4610-92d6-70d579efcadd';
const NORMAL_REPORT = 'report-youtube7.pcap-624b4fe1-422c-4b81-bc4a-2d3a47919b8a';

/** Picks `label` in the antd Select with data-testid `testId` (types it first when searchable). */
async function pick(page, testId, label) {
  const select = page.getByTestId(testId);
  await select.click();
  const search = select.locator('input.ant-select-selection-search-input');
  if (await search.isEditable().catch(() => false)) await search.fill(label);
  const dropdown = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').last();
  await dropdown.locator('.ant-select-item-option').filter({ hasText: label }).first().click();
}

/** Sets an antd InputNumber found by data-testid (the input itself carries it). */
async function setNumber(page, testId, value) {
  const input = page.getByTestId(testId);
  await input.fill(String(value));
  await input.blur();
}

/** Polls GET /api/build until the build `buildId` is no longer running. */
async function waitForBuild(api, buildId, timeout = 240_000) {
  await expect.poll(async () => {
    const { buildStatus } = await (await api.get('/api/build')).json();
    return !buildStatus.isRunning || buildStatus.lastBuildId !== buildId;
  }, { timeout, intervals: [2000, 3000, 5000] }).toBe(true);
}

/** Builds a small model through the API (1 epoch on the bundled reports); resolves with its id. */
async function buildThrowawayModel(api) {
  const res = await api.post('/api/build', {
    data: {
      buildConfig: {
        datasets: [
          { datasetId: MALICIOUS_REPORT, isAttack: true },
          { datasetId: NORMAL_REPORT, isAttack: false },
        ],
        training_ratio: 0.7,
        training_parameters: { epochs: 1, batch_size: 256 },
      },
    },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
  const { lastBuildId } = await res.json();
  await waitForBuild(api, lastBuildId);
  const { models } = await (await api.get('/api/models')).json();
  const modelId = `${lastBuildId}.h5`;
  expect(models.map((m) => m.modelId), 'the build produced a model').toContain(modelId);
  return modelId;
}

/** Deletes models, ignoring the ones already gone. */
async function deleteModels(api, ...modelIds) {
  for (const id of modelIds.filter(Boolean)) {
    const res = await api.delete(`/api/models/${encodeURIComponent(id)}`);
    expect([200, 404]).toContain(res.status());
  }
}

module.exports = {
  MALICIOUS_REPORT, NORMAL_REPORT, pick, setNumber, waitForBuild, buildThrowawayModel, deleteModels,
};
