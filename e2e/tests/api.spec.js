// API-level checks with no page: retention of old outputs, queued MMT analysis, and the legacy
// global-status routes (replaced by the job queues) being gone.
const { test, expect } = require('../fixtures');
const { waitForJob } = require('./lifecycle-helpers');

test('retention settings and a dry run', async ({ api }) => {
  const info = await (await api.get('/api/retention')).json();
  expect(Object.keys(info.days).sort()).toEqual(['attacks', 'logs', 'predictions', 'reports', 'security', 'trainings', 'xai']);
  const res = await api.post('/api/retention/run?dryRun=1');
  expect(res.status()).toBe(200);
  const run = await res.json();
  expect(run.dryRun).toBe(true);
  expect(run.errors).toEqual([]);
  expect(Object.keys(run.deleted)).toEqual(Object.keys(info.days));
});

test('an MMT analysis is queued and followed as a job', async ({ api }) => {
  const res = await api.post('/api/mmt/offline', { data: { fileName: 'ssh_brute.pcap' } });
  expect(res.status()).toBe(202);
  const { sessionId, jobId, queueName } = await res.json();
  expect(queueName).toBe('feature-extraction');
  const done = await waitForJob(api, queueName, jobId, 120_000);
  expect(done.result.sessionId).toBe(sessionId);
  const reports = await (await api.get('/api/reports')).json();
  expect(JSON.stringify(reports)).toContain(`report-${sessionId}`);
  expect((await api.post('/api/mmt/offline', { data: { fileName: 'missing.pcap' } })).status()).toBe(404);
});

test('legacy global-status routes are gone', async ({ api }) => {
  for (const p of ['/api/build', '/api/retrain', '/api/predict', '/api/xai', '/api/attacks']) {
    expect((await api.get(p)).status(), `GET ${p}`).toBe(404);
  }
  expect((await api.get('/api/mmt')).status()).toBe(400); // a sessionId is needed
});
