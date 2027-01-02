// Retention of generated outputs: what is removed, what is always kept. Run: npm test
// Runs on a temporary copy of the output folders (the constants are replaced before loading).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maip-retention-test-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
process.env.OWNERSHIP_FILE = path.join(tmp, 'ownership.json');
process.env.SAMPLE_CACHE_FILE = path.join(tmp, 'sample-cache.json');
for (const k of Object.keys(process.env)) if (k.startsWith('RETENTION_') || k === 'XAI_JOB_DIR_TTL_MS') delete process.env[k];

const dir = (name) => `${path.join(tmp, name)}/`;
const paths = {
  LOG_PATH: dir('logs'),
  REPORT_PATH: dir('outputs'),
  PREDICTION_PATH: dir('predictions'),
  TRAINING_PATH: dir('trainings'),
  XAI_PATH: dir('xai'),
  ATTACKS_PATH: dir('attacks'),
  MODEL_PATH: dir('models'),
};
const constantsPath = require.resolve('../constants');
require.cache[constantsPath] = {
  id: constantsPath, filename: constantsPath, loaded: true, exports: { ...require('../constants'), ...paths },
};

const { setOwner } = require('../utils/ownership');
const { setShared } = require('../utils/sampleCache');
const { runRetention, GENERATED_MARKER } = require('../services/retention');

const DAY = 24 * 3600 * 1000;
const OLD = Date.now() - 400 * DAY;
const UUID = '0b0e2a7c-1111-4222-8333-944455556666';
const UUID2 = '1c1f3b8d-2222-4333-9444-a55566667777';

/** Creates a file (with parents); old: dated 400 days ago, with its folder. */
const make = (rel, { old = true, content = 'x' } = {}) => {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (old) {
    fs.utimesSync(p, new Date(OLD), new Date(OLD));
    fs.utimesSync(path.dirname(p), new Date(OLD), new Date(OLD));
  }
  return p;
};

test.before(() => {
  // generated, old: removed
  make('predictions/predict-1700000000000-abcd1234/predictions.csv');
  make('outputs/report-dpi_1700000000000_abc/x.csv');
  make('outputs/report-session_1700000000000_abc/x.csv');
  make(`outputs/report-mine.pcap-${UUID}/${GENERATED_MARKER}`);
  make(`outputs/report-owned.pcap-${UUID2}/x.csv`);
  setOwner('report', `report-owned.pcap-${UUID2}`, 'user_a');
  make('outputs/offline-security_offline_1700000000000_abc/a.csv');
  make(`trainings/${UUID}/retrain-config.json`);
  make('xai/m1/17/Malware_importance_values.json');
  make('attacks/m1/rsl_poisoned_dataset.csv');
  make('logs/predict_1.log');
  // kept
  make('predictions/predict-1700000000001-new/predictions.csv', { old: false }); // recent
  make('outputs/report-botnet.pcap-2d2e2a7c-1111-4222-8333-944455556666/x.csv'); // demo report
  make('outputs/report-dpi_1700000000001_shared/x.csv'); // shared result of a sample
  setShared('dpi', 'sample.pcap', 'dpi_1700000000001_shared');
  make('outputs/offline-security_offline_1700000000001_shared/a.csv');
  setShared('rules', 'sample.pcap', { sessionId: 's', outputFile: path.join(tmp, 'outputs/offline-security_offline_1700000000001_shared/a.csv') });
  make('trainings/sae-dense-cicids2017/build-config.json'); // training folder of a model
  make(`trainings/${UUID2}/build-config.json`); // model built
  make(`models/${UUID2}.h5`);
  make('xai/m1/Malware_importance_values.json'); // latest explanation of the model
  make('attacks/m1/ctgan_samples.csv'); // slow to generate
  make('logs/all-logs.log');
  make('logs/.gitkeep');
  // a recent file in an old folder keeps the folder
  make('outputs/report-dpi_1700000000002_busy/old.csv');
  make('outputs/report-dpi_1700000000002_busy/new.csv', { old: false });
});

const exists = (rel) => fs.existsSync(path.join(tmp, rel));

test('a dry run lists the old generated outputs only', async () => {
  const r = await runRetention({ dryRun: true });
  assert.deepStrictEqual(r.deleted, {
    predictions: 1, reports: 4, security: 1, trainings: 1, xai: 1, attacks: 1, logs: 1,
  });
  assert.deepStrictEqual(r.items.reports.sort(), [
    'report-dpi_1700000000000_abc', `report-mine.pcap-${UUID}`, `report-owned.pcap-${UUID2}`,
    'report-session_1700000000000_abc',
  ]);
  assert.ok(exists('predictions/predict-1700000000000-abcd1234'), 'a dry run deletes nothing');
});

test('a run removes them and keeps the rest', async () => {
  process.env.RETENTION_LOGS_DAYS = '0'; // kept forever
  const r = await runRetention();
  delete process.env.RETENTION_LOGS_DAYS;
  assert.strictEqual(r.errors.length, 0, r.errors.join('; '));
  assert.strictEqual(r.deleted.logs, 0);
  for (const gone of ['predictions/predict-1700000000000-abcd1234', 'outputs/report-dpi_1700000000000_abc',
    `outputs/report-mine.pcap-${UUID}`, 'outputs/offline-security_offline_1700000000000_abc',
    `trainings/${UUID}`, 'xai/m1/17', 'attacks/m1/rsl_poisoned_dataset.csv']) {
    assert.ok(!exists(gone), `${gone} removed`);
  }
  for (const kept of ['predictions/predict-1700000000001-new', 'outputs/report-botnet.pcap-2d2e2a7c-1111-4222-8333-944455556666',
    'outputs/report-dpi_1700000000001_shared', 'outputs/offline-security_offline_1700000000001_shared',
    'trainings/sae-dense-cicids2017', `trainings/${UUID2}`, 'xai/m1/Malware_importance_values.json',
    'attacks/m1/ctgan_samples.csv', 'logs/all-logs.log', 'logs/predict_1.log', 'outputs/report-dpi_1700000000002_busy']) {
    assert.ok(exists(kept), `${kept} kept`);
  }
});
