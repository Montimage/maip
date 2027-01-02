/**
 * Queue Workers - Process jobs from queues
 * 
 * This wraps your EXISTING code with minimal changes
 * Just import existing functions and call them from workers
 */

const {
  featureQueue, predictionQueue, ruleBasedQueue, xaiQueue, attackQueue, retrainQueue, trainingQueue,
} = require('./jobQueue');
const path = require('path');
const fs = require('fs');

// Import existing functions and constants
const {
  PCAP_PATH,
  REPORT_PATH,
  MODEL_PATH,
  PREDICTION_PATH,
  LOG_PATH,
  TRAINING_PATH,
  ATTACKS_PATH,
} = require('../constants');
const { getUniqueId } = require('../utils/utils');
const python = require('../services/pythonWorker');
const { extractFeatures } = require('../services/deepLearning');
const { xaiJob, xaiLogFile, xaiJobDir } = require('../services/xai');
const { GENERATED_MARKER } = require('../services/retention');
const { startMMTOffline, waitForMMT } = require('../services/mmt');
const { resolvePcapPath } = require('../utils/pcapResolver');
const { poison } = require('../services/attacks');

// Configuration
const CONCURRENCY = {
  featureExtraction: 3,
  prediction: 2,
  ruleBasedDetection: 2,
  xaiExplanations: 1,  // XAI is CPU intensive
  adversarialAttacks: 1,  // Attacks are CPU/memory intensive
  modelRetraining: 1,  // Retraining is very resource intensive
  modelTraining: 1  // Builds and CTGAN: one at a time
};

// Logging configuration - disable verbose logging in production
const VERBOSE_LOGGING = process.env.NODE_ENV !== 'production' && process.env.VERBOSE_LOGS === 'true';
const { setOwner } = require('../utils/ownership');
const sessionManager = require('../utils/sessionManager');
const logInfo = (...args) => VERBOSE_LOGGING && console.log(...args);
const logError = (...args) => console.error(...args);

/**
 * Feature Extraction Worker
 * 
 * Wraps your existing feature extraction code from routes/features.js
 */
const MMT_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Runs mmt-probe on a PCAP into report-<sessionId>/ and resolves once it has finished; progress
 * moves from `from` towards `to` meanwhile (the probe gives no progress of its own).
 */
async function runMMT(job, { pcapFile, sessionId, userId, ownerId, from, to }) {
  const status = await new Promise((resolve) => startMMTOffline(pcapFile, resolve, sessionId, true, userId));
  if (!status || status.error) throw new Error((status && status.error) || 'Failed to start MMT offline');
  const mmtSessionId = status.sessionId;
  setOwner('report', `report-${mmtSessionId}`, ownerId || userId);
  let pct = from;
  const ticker = setInterval(() => {
    pct = Math.min(to, pct + Math.max(1, Math.round((to - pct) / 10)));
    job.progress(pct).catch(() => {});
  }, 5000);
  let run;
  try {
    run = await waitForMMT(mmtSessionId, { timeoutMs: MMT_TIMEOUT_MS });
  } finally {
    clearInterval(ticker);
  }
  if (run && run.isRunning) throw new Error('Traffic analysis timed out');
  if (run && run.error) throw new Error(`Traffic analysis failed: ${run.error}`);
  const outputDir = path.join(REPORT_PATH, `report-${mmtSessionId}`);
  if (!fs.existsSync(outputDir)) throw new Error('Output directory not found after MMT completion');
  // generated report: removed by the retention of old outputs (unlike the bundled demo reports)
  try { fs.writeFileSync(path.join(outputDir, GENERATED_MARKER), ''); } catch (e) { /* not critical */ }
  return { mmtSessionId, outputDir };
}

featureQueue.process('extract', CONCURRENCY.featureExtraction, async (job) => {
  const { pcapFile, sessionId, isMalicious, jobType, userId, ownerId } = job.data;
  // DPI jobs (DPI page, POST /api/mmt/offline) only run MMT; feature jobs also extract features
  const isDPIJob = jobType === 'dpi';
  logInfo(`[Worker] Processing ${isDPIJob ? 'DPI analysis' : 'feature extraction'} job ${job.id} for session ${sessionId}`);

  try {
    const inputPcap = resolvePcapPath(pcapFile, userId) || path.join(PCAP_PATH, pcapFile);
    if (!fs.existsSync(inputPcap)) {
      throw new Error(`PCAP not found: ${pcapFile}`);
    }
    await job.progress(5);

    const { mmtSessionId, outputDir } = await runMMT(job, {
      pcapFile, sessionId, userId, ownerId, from: isDPIJob ? 10 : 20, to: isDPIJob ? 95 : 60,
    });
    if (isDPIJob) {
      await job.progress(100);
      logInfo(`[Worker] DPI job ${job.id} completed for session ${mmtSessionId}`);
      return { success: true, sessionId: mmtSessionId, outputDir, message: 'DPI analysis completed' };
    }

    await job.progress(70);
    const logFile = path.join(outputDir, `features_${mmtSessionId}.log`);
    let extracted;
    try {
      extracted = await extractFeatures(outputDir, isMalicious, logFile);
    } catch (e) {
      throw new Error(`Feature extraction failed: ${e.message}`);
    }
    const { csvFile, csvContent, featureCount } = extracted;
    await job.progress(100);
    logInfo(`[Worker] Feature extraction completed for job ${job.id}: ${featureCount} flows`);
    return {
      success: true,
      sessionId: mmtSessionId,
      reportDir: outputDir,
      csvFile,
      csvContent,
      featureCount,
      message: 'Feature extraction completed'
    };
  } catch (error) {
    logError(`[Worker] ${isDPIJob ? 'DPI analysis' : 'Feature extraction'} failed for job ${job.id}:`, error);
    throw error;
  }
});

/**
 * Prediction Worker (Offline ML Prediction)
 * 
 * Wraps existing prediction code from services/deepLearning.js
 */
predictionQueue.process('predict', CONCURRENCY.prediction, async (job) => {
  const { modelId, reportId, reportFileName, predictionId } = job.data;
  
  logInfo(`[Worker] Processing prediction job ${job.id} for model ${modelId}, prediction ${predictionId}`);
  
  try {
    await job.progress(10);
    
    // Use imported constants from constants.js
    const modelPath = path.join(MODEL_PATH, modelId);
    const reportDir = path.join(REPORT_PATH, reportId);
    
    // Prediction reads the mmt-probe report itself (features are computed from it). If the given
    // file is missing or is a .features.csv of the Features page, use the report of that folder.
    let csvPath = path.join(reportDir, path.basename(String(reportFileName)));
    if ((!fs.existsSync(csvPath) || csvPath.endsWith('.features.csv')) && fs.existsSync(reportDir)) {
      const report = fs.readdirSync(reportDir)
        .find(f => f.endsWith('.csv') && f !== 'security-reports.csv' && !f.endsWith('.features.csv'));
      if (report) csvPath = path.join(reportDir, report);
    }
    
    const predictionPath = path.join(PREDICTION_PATH, predictionId, '/');
    const logFile = path.join(LOG_PATH, `predict_${predictionId}.log`);
    
    logInfo(`[Worker] Prediction paths: Report=${reportDir}, Model=${modelPath}, CSV=${csvPath}`);
    
    // Verify model exists
    if (!fs.existsSync(modelPath)) {
      throw new Error(`Model does not exist at path: ${modelPath}`);
    }
    
    // Verify CSV exists
    if (!fs.existsSync(csvPath)) {
      // List available files in the report directory to help debug
      if (fs.existsSync(reportDir)) {
        const files = fs.readdirSync(reportDir).filter(f => f.endsWith('.csv'));
        throw new Error(`CSV file not found at: ${csvPath}\nAvailable CSV files in ${reportId}: ${files.join(', ') || 'none'}`);
      } else {
        throw new Error(`Report directory does not exist: ${reportDir}`);
      }
    }
    
    // Create prediction directory
    fs.mkdirSync(predictionPath, { recursive: true });
    
    await job.progress(20);
    
    const counts = await python.run('predict', { csv_path: csvPath, model: modelPath, result_path: predictionPath }, { logFile });
    
    await job.progress(100);
    
    logInfo(`[Worker] Prediction completed for job ${job.id}, prediction ${predictionId}`);
    
    return {
      success: true,
      predictionId,
      modelId,
      predictionPath,
      counts,
      resultsFile: path.join(predictionPath, 'predictions.csv'),
      statsFile: path.join(predictionPath, 'stats.csv'),
      message: 'Prediction completed successfully'
    };
    
  } catch (error) {
    console.error(`[Worker] Prediction failed for job ${job.id}:`, error);
    throw error;
  }
});

/**
 * Rule-based Detection Worker (mmt_security offline)
 */
ruleBasedQueue.process('detect', CONCURRENCY.ruleBasedDetection, async (job) => {
  const { pcapFile, filePath, sessionId, verbose = false, excludeRules, cores } = job.data;
  
  logInfo(`[Worker] Processing rule-based detection job ${job.id} for session ${sessionId}`);
  
  try {
    const { runFile, formatCommand, normalizeExcludeRules, parseIntInRange } = require('../utils/safeExec');
    const { resolveSecurityBin, findLatestSecurityCsv, parseRuleVerdictsFromText } = require('../utils/securityAlerts');

    
    // Resolve input path
    let inputPath = filePath || resolvePcapPath(pcapFile);
    if (!inputPath) {
      throw new Error(`PCAP not found: ${pcapFile}`);
    }
    if (!fs.existsSync(inputPath)) {
      throw new Error(`PCAP not found: ${inputPath}`);
    }
    
    // Create output directory for this session
    const SECURITY_OUT_DIR = path.join(__dirname, '../mmt/outputs');
    const outDir = path.join(SECURITY_OUT_DIR, `offline-${sessionId}`);
    fs.mkdirSync(outDir, { recursive: true, mode: 0o777 });

    // mmt_security cannot inspect TCP/UDP in LINUX_SLL captures: convert them to Ethernet first
    const { ensureEthernetPcap, cleanupConvertedPcap } = require('../utils/pcapConverter');
    const pcap = await ensureEthernetPcap(inputPath, outDir, '[Worker][pcap-preprocess]');
    
    await job.progress(10);
    
    const bin = resolveSecurityBin();
    const args = [];
    args.push('-t', pcap.path);
    if (verbose) args.push('-v');
    const rules = normalizeExcludeRules(excludeRules);
    const nCores = parseIntInRange(cores, 1, 1024);
    if (rules === null || nCores === null) {
      throw new Error('Invalid excludeRules or cores');
    }
    if (rules) args.push('-x', rules);
    if (nCores) args.push('-c', String(nCores));
    args.push('-f', `${outDir}/`);

    logInfo(`[Worker] Executing rule-based detection: ${formatCommand(bin, args)}`);
    
    await job.progress(20);
    
    // Execute mmt_security
    let stdout;
    let stderr;
    try {
      // cwd: mmt_security loads ./rules compiled from mmt-rules/xml
      ({ stdout, stderr } = await runFile(bin, args, { cwd: require('../utils/ruleManager').WORKSPACE }));
    } finally {
      cleanupConvertedPcap(pcap);
    }
    
    await job.progress(80);
    
    const file = findLatestSecurityCsv(outDir);
    
    const ruleVerdicts = parseRuleVerdictsFromText(`${stdout}\n${stderr}`);
    
    await job.progress(100);
    
    logInfo(`[Worker] Rule-based detection job ${job.id} completed for session ${sessionId}`);
    // GET /api/security/rule-based/{status,alerts}?sessionId= read the session
    sessionManager.updateSession('attacks', sessionId, { outputDir: outDir, outputFile: file, ruleVerdicts });
    sessionManager.completeSession('attacks', sessionId);
    
    return {
      success: true,
      sessionId,
      outputDir: outDir,
      outputFile: file,
      ruleVerdicts,
      message: 'Rule-based detection completed'
    };
    
  } catch (error) {
    console.error(`[Worker] Rule-based detection failed for job ${job.id}:`, error);
    sessionManager.updateSession('attacks', sessionId, { error: error.message });
    sessionManager.completeSession('attacks', sessionId);
    throw error;
  }
});

// Event listeners for monitoring
featureQueue.on('completed', (job, result) => {
  logInfo(`[Queue] Feature extraction job ${job.id} completed`);
});

featureQueue.on('failed', (job, err) => {
  console.error(`[Queue] Feature extraction job ${job.id} failed:`, err.message);
});

predictionQueue.on('completed', (job, result) => {
  logInfo(`[Queue] Prediction job ${job.id} completed`);
});

predictionQueue.on('failed', (job, err) => {
  console.error(`[Queue] Prediction job ${job.id} failed:`, err.message);
});

ruleBasedQueue.on('completed', (job, result) => {
  logInfo(`[Queue] Rule-based detection job ${job.id} completed`);
});

ruleBasedQueue.on('failed', (job, err) => {
  console.error(`[Queue] Rule-based detection job ${job.id} failed:`, err.message);
});

/**
 * XAI Worker (SHAP/LIME Explanations)
 * 
 * Wraps existing XAI code from services/xai.js
 */
xaiQueue.process('*', CONCURRENCY.xaiExplanations, async (job) => {
  const { xaiType, modelId, config } = job.data;
  
  logInfo(`[Worker] Processing ${xaiType} job ${job.id} for model ${modelId}`);
  
  try {
    const modelPath = path.join(MODEL_PATH, modelId);
    if (!fs.existsSync(modelPath)) {
      throw new Error(`Model does not exist: ${modelId}`);
    }
    
    await job.progress(10);
    
    // This job's own copy of the results (xai/<model>/<jobId>/), cleared in case of a retry or
    // of a folder left by a job with the same id before Redis was reset
    const outDir = xaiJobDir(modelId, job.id);
    fs.rmSync(outDir, { recursive: true, force: true });
    const [op, args] = xaiJob(xaiType, { ...config, modelId }, outDir);
    await job.progress(30);
    // explanations print no progress: creep towards 90% while they run
    const creep = setInterval(async () => {
      const current = await job.progress();
      if (current < 90) await job.progress(current + 10);
    }, 5000);
    let output;
    try {
      output = await python.run(op, args, { logFile: xaiLogFile(xaiType, modelId) });
    } finally {
      clearInterval(creep);
    }
    await job.progress(100);
    logInfo(`[Worker] ${xaiType.toUpperCase()} job ${job.id} completed for model ${modelId}`);
    return {
      success: true,
      xaiType,
      modelId,
      jobId: String(job.id),
      // files of this job, read with GET /api/xai/jobs/:jobId/:file
      files: (output && Array.isArray(output.files)) ? output.files : [],
      resultsUrl: `/api/xai/jobs/${job.id}`,
      message: `${xaiType.toUpperCase()} explanations generated successfully`
    };
    
  } catch (error) {
    console.error(`[Worker] ${xaiType} job ${job.id} failed:`, error);
    throw error;
  }
});

xaiQueue.on('completed', (job, result) => {
  logInfo(`[Queue] XAI job ${job.id} completed:`, result.xaiType);
});

xaiQueue.on('failed', (job, err) => {
  console.error(`[Queue] XAI job ${job.id} failed:`, err.message);
});

/**
 * Adversarial Attack Worker
 * 
 * Wraps existing attack code from services/attacks.js
 */
attackQueue.process('*', CONCURRENCY.adversarialAttacks, async (job) => {
  const { modelId, selectedAttack, poisoningRate, targetClass } = job.data;
  logInfo(`[Worker] Processing ${selectedAttack} attack job ${job.id} for model ${modelId}`);
  await job.progress(10);
  let result;
  try {
    result = await poison(selectedAttack, { modelId, poisoningRate, targetClass });
  } catch (error) {
    console.error(`[Worker] ${selectedAttack} attack job ${job.id} failed:`, error.message);
    throw new Error(`Attack failed: ${error.message}`);
  }
  await job.progress(100);
  return {
    success: true,
    selectedAttack,
    modelId,
    poisoningRate,
    result,
    message: `${String(selectedAttack).toUpperCase()} attack completed successfully`
  };
});

attackQueue.on('completed', (job, result) => {
  logInfo(`[Queue] Attack job ${job.id} completed:`, result.selectedAttack);
});

attackQueue.on('failed', (job, err) => {
  console.error(`[Queue] Attack job ${job.id} failed:`, err.message);
});

/**
 * Model Retraining Worker (for Impact Metrics)
 * 
 * Wraps existing retraining code from services/deepLearning.js
 */
retrainQueue.process('retrain', CONCURRENCY.modelRetraining, async (job) => {
  const { modelId, trainingDataset, testingDataset, training_parameters } = job.data;
  
  logInfo(`[Worker] Processing retrain job ${job.id} for model ${modelId}`);
  
  try {
    await job.progress(10);
    
    const retrainId = getUniqueId();
    const retrainPath = path.join(TRAINING_PATH, retrainId, '/');
    
    // Create retrain directory
    if (!fs.existsSync(retrainPath)) {
      fs.mkdirSync(retrainPath, { recursive: true });
    }
    
    // Save retrain config
    const retrainConfig = {
      modelId,
      trainingDataset,
      testingDataset,
      training_parameters,
      ownerId: job.data.ownerId || null, // GET /api/retrain/predictions, DELETE /api/retrain/:id
      createdAt: Date.now(),
    };
    
    const retrainConfigPath = path.join(retrainPath, 'retrain-config.json');
    fs.writeFileSync(retrainConfigPath, JSON.stringify(retrainConfig, null, 2), 'utf8');
    
    await job.progress(20);
    
    // Locate training and testing datasets
    const attacksPath = path.join(ATTACKS_PATH, modelId.replace('.h5', ''), '/');
    const trainingPath = path.join(TRAINING_PATH, modelId.replace('.h5', ''), 'datasets', '/');
    
    let trainingDatasetFile = null;
    let testingDatasetFile = null;
    
    // Find training dataset (check attacks path first, then training path)
    if (fs.existsSync(path.join(attacksPath, trainingDataset))) {
      trainingDatasetFile = path.join(attacksPath, trainingDataset);
    } else if (fs.existsSync(path.join(trainingPath, trainingDataset))) {
      trainingDatasetFile = path.join(trainingPath, trainingDataset);
    } else {
      throw new Error(`Training dataset not found: ${trainingDataset}`);
    }
    
    // Find testing dataset
    if (fs.existsSync(path.join(trainingPath, testingDataset))) {
      testingDatasetFile = path.join(trainingPath, testingDataset);
    } else {
      throw new Error(`Testing dataset not found: ${testingDataset}`);
    }
    
    await job.progress(30);
    
    const logFile = path.join(retrainPath, `retrain_${retrainId}.log`);
    await job.progress(40);
    await python.run('retrain', {
      train_csv: trainingDatasetFile,
      test_csv: testingDatasetFile,
      out_dir: retrainPath,
      training_parameters: training_parameters || {},
    }, {
      logFile,
      onProgress: (pct) => job.progress(Math.min(40 + Math.floor(pct * 0.55), 95)),
    });
    
    await job.progress(100);
    logInfo(`[Worker] Retrain completed for job ${job.id}, retrain ID: ${retrainId}`);
    
    return {
      success: true,
      retrainId,
      modelId,
      retrainPath,
      confusionMatrixFile: path.join(retrainPath, 'confusion_matrix.csv'),
      metricsFile: path.join(retrainPath, 'metrics.json'),
      message: 'Model retraining completed successfully'
    };
    
  } catch (error) {
    console.error(`[Worker] Retrain failed for job ${job.id}:`, error);
    throw error;
  }
});

retrainQueue.on('completed', (job, result) => {
  logInfo(`[Queue] Retrain job ${job.id} completed for model ${result.modelId}`);
});

retrainQueue.on('failed', (job, err) => {
  console.error(`[Queue] Retrain job ${job.id} failed:`, err.message);
});

/**
 * Model training worker: builds (job data: buildId, configPath, config) and CTGAN synthetic flows
 * (job data: model, args). One job at a time, so concurrent requests wait in the queue.
 */
async function buildModel(job) {
  const { buildId, configPath, config } = job.data;
  const statusFile = path.join(TRAINING_PATH, buildId, 'buildingStatus.json');
  // read by the models list (lastBuildAt) and the model page
  const writeStatus = (extra) => fs.writeFileSync(statusFile, JSON.stringify({
    lastBuildAt: job.processedOn || Date.now(), lastBuildId: buildId, config, ...extra,
  }));
  writeStatus({ isRunning: true });
  try {
    await python.run('build', { build_id: buildId, config_path: configPath }, {
      logFile: path.join(LOG_PATH, `training_${buildId}.log`),
      onProgress: (pct) => job.progress(Math.min(Math.max(pct, 1), 99)).catch(() => {}),
    });
  } catch (error) {
    writeStatus({ isRunning: false, lastError: error.message });
    throw error;
  }
  if (!fs.existsSync(path.join(MODEL_PATH, `${buildId}.h5`))) {
    writeStatus({ isRunning: false, lastError: 'no model file' });
    throw new Error(`The build ${buildId} finished without a model: see training_${buildId}.log`);
  }
  writeStatus({ isRunning: false, lastError: null });
  await job.progress(100);
  return { buildId, modelId: `${buildId}.h5` };
}

async function generateCTGAN(job) {
  const { model, args } = job.data;
  await python.run('ctgan_generate', args, {
    logFile: path.join(LOG_PATH, `ctgan_${model}.log`),
    onProgress: (pct) => job.progress(Math.min(Math.max(pct, 1), 99)).catch(() => {}),
  });
  await job.progress(100);
  return { model };
}

// One processor for every job type: Bull adds up the concurrency of named processors
const TRAINING_JOBS = { build: buildModel, ctgan: generateCTGAN };
trainingQueue.process('*', CONCURRENCY.modelTraining, (job) => {
  const run = TRAINING_JOBS[job.name];
  if (!run) throw new Error(`Unknown training job type: ${job.name}`);
  return run(job);
});

trainingQueue.on('failed', (job, err) => {
  console.error(`[Queue] Training job ${job.id} (${job.name}) failed:`, err.message);
});

console.log('[Workers] Started with concurrency:', CONCURRENCY);
if (!VERBOSE_LOGGING) {
  console.log('[Workers] Verbose logging disabled for better performance. Set VERBOSE_LOGS=true to enable.');
}

module.exports = {
  // Workers are automatically started when this module is loaded
};
