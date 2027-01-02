/**
 * Queue Workers - Process jobs from queues
 * 
 * This wraps your EXISTING code with minimal changes
 * Just import existing functions and call them from workers
 */

const { featureQueue, predictionQueue, ruleBasedQueue, xaiQueue, attackQueue, retrainQueue } = require('./jobQueue');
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
const { xaiJob, xaiLogFile, xaiJobDir, pruneXaiJobDirs } = require('../services/xai');
const { startMMTOffline, getMMTStatus } = require('../services/mmt');
const { resolvePcapPath } = require('../utils/pcapResolver');
const {
  performPoisoningCTGAN,
  performPoisoningRSL,
  performPoisoningTLF,
} = require('../services/attacks');

// Configuration
const CONCURRENCY = {
  featureExtraction: 3,
  prediction: 2,
  ruleBasedDetection: 2,
  xaiExplanations: 1,  // XAI is CPU intensive
  adversarialAttacks: 1,  // Attacks are CPU/memory intensive
  modelRetraining: 1  // Retraining is very resource intensive
};

// Logging configuration - disable verbose logging in production
const VERBOSE_LOGGING = process.env.NODE_ENV !== 'production' && process.env.VERBOSE_LOGS === 'true';
const { setOwner } = require('../utils/ownership');
const logInfo = (...args) => VERBOSE_LOGGING && console.log(...args);
const logError = (...args) => console.error(...args);

/**
 * Feature Extraction Worker
 * 
 * Wraps your existing feature extraction code from routes/features.js
 */
featureQueue.process('extract', CONCURRENCY.featureExtraction, async (job) => {
  const { pcapFile, sessionId, isMalicious, jobType, userId } = job.data;
  
  // Check if this is a DPI job or feature extraction job
  const isDPIJob = jobType === 'dpi';
  const jobTypeLabel = isDPIJob ? 'DPI analysis' : 'feature extraction';
  
  logInfo(`[Worker] Processing ${jobTypeLabel} job ${job.id} for session ${sessionId}`);
  
  try {
    // Resolve pcap path from samples or user uploads
    const inputPcap = resolvePcapPath(pcapFile, userId) || path.join(PCAP_PATH, pcapFile);
    if (!fs.existsSync(inputPcap)) {
      throw new Error(`PCAP not found: ${pcapFile}`);
    }

    await job.progress(5);

    // For DPI jobs, just run MMT and return session info (no feature extraction)
    if (isDPIJob) {
      return new Promise((resolve, reject) => {
        // Pass custom sessionId to MMT so it uses our DPI session ID
        // skipLockCheck=true allows concurrent processing with online DPI
        startMMTOffline(pcapFile, async (status) => {
          if (status && status.error) {
            return reject(new Error(status.error));
          }
          
          // Use the custom sessionId from DPI request
          const mmtSessionId = status.sessionId;
          if (!mmtSessionId) {
            return reject(new Error('Failed to start MMT offline'));
          }

          logInfo(`[Worker] DPI job ${job.id} - MMT started with session: ${mmtSessionId}`);
          await job.progress(50);
          
          const outputDir = path.join(REPORT_PATH, `report-${mmtSessionId}`);
          setOwner('report', `report-${mmtSessionId}`, job.data.ownerId || job.data.userId);
          
          // Poll for MMT completion (optimized intervals)
          const intervalMs = 5000;
          const maxAttempts = 60;
          let attempts = 0;
          
          const poll = setInterval(async () => {
            const s = getMMTStatus(mmtSessionId); // this run, not the last one started
            const done = !s || !s.isRunning;
            attempts += 1;
            
            const progress = Math.min(50 + (attempts / maxAttempts) * 50, 100);
            await job.progress(progress);
            
            if (done || attempts >= maxAttempts) {
              clearInterval(poll);
              
              if (!fs.existsSync(outputDir)) {
                logInfo(`[Worker] Waiting for output directory: ${outputDir}`);
                // Give it a bit more time
                setTimeout(() => {
                  if (fs.existsSync(outputDir)) {
                    logInfo(`[Worker] DPI job ${job.id} completed for session ${mmtSessionId}`);
                    resolve({
                      success: true,
                      sessionId: mmtSessionId,
                      outputDir: outputDir,
                      message: 'DPI analysis completed'
                    });
                  } else {
                    reject(new Error('Output directory not found after MMT completion'));
                  }
                }, 2000);
                return;
              }
              
              console.log(`[Worker] DPI job ${job.id} completed for session ${mmtSessionId}`);
              resolve({
                success: true,
                sessionId: mmtSessionId,
                outputDir: outputDir,
                message: 'DPI analysis completed'
              });
            }
          }, intervalMs);
        }, sessionId, true, userId);  // Pass custom sessionId, skipLockCheck=true, and userId
      });
    }

    // For feature extraction jobs, continue with full pipeline
    return new Promise((resolve, reject) => {
      // Pass skipLockCheck=true to allow concurrent offline processing
      // Pass overrideOutputSessionId to use our custom session ID instead of MMT's
      startMMTOffline(pcapFile, async (status) => {
        if (status && status.error) {
          return reject(new Error(status.error));
        }
        
        const { sessionId: mmtSessionId } = status;
        if (!mmtSessionId) {
          return reject(new Error('Failed to start MMT offline'));
        }

        await job.progress(20);
        
        const outputDir = path.join(REPORT_PATH, `report-${mmtSessionId}`);
        setOwner('report', `report-${mmtSessionId}`, job.data.ownerId || job.data.userId);
        const logFile = path.join(outputDir, `features_${mmtSessionId}.log`);
        
        // Poll for MMT completion (optimized intervals for feature extraction)
        const intervalMs = 3000;  // Faster polling for feature extraction (was 5000)
        const maxAttempts = 100;  // More attempts for complex processing (was 60)
        let attempts = 0;
        
        const poll = setInterval(async () => {
          const s = getMMTStatus(mmtSessionId);
          const done = !s || !s.isRunning;
          attempts += 1;
          
          // Update progress during MMT processing
          const progress = Math.min(20 + (attempts / maxAttempts) * 40, 60);
          await job.progress(progress);
          
          if (done || attempts >= maxAttempts) {
            clearInterval(poll);
            
            if (!fs.existsSync(outputDir)) {
              return reject(new Error('Output directory not found'));
            }
            
            try {
              await job.progress(70);
              const { csvFile, csvContent, featureCount } = await extractFeatures(outputDir, isMalicious, logFile);
              await job.progress(100);
              logInfo(`[Worker] Feature extraction completed for job ${job.id}: ${featureCount} flows`);
              resolve({
                success: true,
                sessionId: mmtSessionId,
                reportDir: outputDir,
                csvFile,
                csvContent,
                featureCount,
                message: 'Feature extraction completed'
              });
            } catch (e) {
              reject(new Error(`Feature extraction failed: ${e.message}`));
            }
          }
        }, intervalMs);
      }, sessionId, true, userId);  // Pass custom sessionId from feature extraction, skipLockCheck=true, and userId
    });
    
  } catch (error) {
    logError(`[Worker] Feature extraction failed for job ${job.id}:`, error);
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
    setImmediate(pruneXaiJobDirs);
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
  
  try {
    await job.progress(10);
    
    return new Promise((resolve, reject) => {
      const executeAttack = (callback) => {
        switch (selectedAttack) {
          case 'ctgan':
            const ctganConfig = {
              poisoningAttacksConfig: {
                modelId,
                poisoningRate,
              },
            };
            performPoisoningCTGAN(ctganConfig, callback, { wait: true });
            break;
          case 'rsl':
            const rslConfig = {
              poisoningAttacksConfig: {
                modelId,
                poisoningRate,
              },
            };
            performPoisoningRSL(rslConfig, callback, { wait: true });
            break;
          case 'tlf':
            const tlfConfig = {
              poisoningAttacksConfig: {
                modelId,
                poisoningRate,
              },
              targetClass,
            };
            performPoisoningTLF(tlfConfig, callback, { wait: true });
            break;
          default:
            callback({ error: `Unknown attack type: ${selectedAttack}` });
        }
      };
      
      executeAttack(async (result) => {
        if (result.error) {
          return reject(new Error(`Attack failed: ${result.error}`));
        }
        
        await job.progress(100);
        
        logInfo(`[Worker] ${selectedAttack} attack job ${job.id} completed for model ${modelId}`);
        
        resolve({
          success: true,
          selectedAttack,
          modelId,
          poisoningRate,
          result,
          message: `${selectedAttack.toUpperCase()} attack completed successfully`
        });
      });
      
      // Update progress periodically while running
      const progressInterval = setInterval(async () => {
        const currentProgress = await job.progress();
        if (currentProgress < 90) {
          await job.progress(currentProgress + 10);
        } else {
          clearInterval(progressInterval);
        }
      }, 5000);
    });
    
  } catch (error) {
    console.error(`[Worker] ${selectedAttack} attack job ${job.id} failed:`, error);
    throw error;
  }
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
      training_parameters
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

console.log('[Workers] Started with concurrency:', CONCURRENCY);
if (!VERBOSE_LOGGING) {
  console.log('[Workers] Verbose logging disabled for better performance. Set VERBOSE_LOGS=true to enable.');
}

module.exports = {
  // Workers are automatically started when this module is loaded
};
