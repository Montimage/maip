/**
 * Job queue manager for MAIP
 * 
 * Handles 30+ concurrent users by queuing resource-intensive tasks
 * Minimal changes to existing code - just wrap existing functions
 */

const Queue = require('bull');

// Redis connection (default: localhost:6379)
const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

// Create queues for different job types
const featureQueue = new Queue('feature-extraction', REDIS_URL, {
  settings: {
    lockDuration: 20 * 60 * 1000, // large PCAPs can take several minutes
    stalledInterval: 10 * 60 * 1000,
    maxStalledCount: 2
  },
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    removeOnComplete: 100, // Keep last 100 completed jobs
    removeOnFail: 50       // Keep last 50 failed jobs
  }
});

const predictionQueue = new Queue('prediction', REDIS_URL, {
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    removeOnComplete: 100,
    removeOnFail: 50
  }
});

const ruleBasedQueue = new Queue('rule-based-detection', REDIS_URL, {
  defaultJobOptions: {
    attempts: 2,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    removeOnComplete: 100,
    removeOnFail: 50
  },
  // Large pcaps (plus SLL conversion) can take several minutes
  settings: {
    lockDuration: 10 * 60 * 1000,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 2
  }
});

const xaiQueue = new Queue('xai-explanations', REDIS_URL, {
  defaultJobOptions: {
    attempts: 2,
    backoff: {
      type: 'exponential',
      delay: 3000
    },
    removeOnComplete: 100,
    removeOnFail: 50,
    timeout: 10 * 60 * 1000 // 10 minutes timeout for XAI (can be slow)
  }
});

const attackQueue = new Queue('adversarial-attacks', REDIS_URL, {
  defaultJobOptions: {
    attempts: 2,
    backoff: {
      type: 'exponential',
      delay: 5000
    },
    removeOnComplete: 50,
    removeOnFail: 25,
    timeout: 15 * 60 * 1000 // 15 minutes timeout for attacks (dataset poisoning can be slow)
  }
});

const retrainQueue = new Queue('model-retraining', REDIS_URL, {
  defaultJobOptions: {
    attempts: 2,
    backoff: {
      type: 'exponential',
      delay: 5000
    },
    removeOnComplete: 50,
    removeOnFail: 25,
    timeout: 30 * 60 * 1000 // 30 minutes timeout for retraining
  },
  settings: {
    lockDuration: 30 * 60 * 1000, // 30 minutes - job lock duration
    stalledInterval: 5 * 60 * 1000, // Check for stalled jobs every 5 minutes
    maxStalledCount: 2 // Allow 2 stalled checks before failing
  }
});

// Model builds and CTGAN training: long and memory hungry, one at a time, never retried
const trainingQueue = new Queue('model-training', REDIS_URL, {
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 50,
    removeOnFail: 25,
    timeout: 2 * 60 * 60 * 1000
  },
  settings: {
    lockDuration: 30 * 60 * 1000,
    stalledInterval: 5 * 60 * 1000,
    maxStalledCount: 1
  }
});

/** Every queue by name (job status, events, statistics, cleanup). */
const QUEUES = {
  'feature-extraction': featureQueue,
  prediction: predictionQueue,
  'rule-based-detection': ruleBasedQueue,
  'xai-explanations': xaiQueue,
  'adversarial-attacks': attackQueue,
  'model-retraining': retrainQueue,
  'model-training': trainingQueue,
};

/** Queue name -> key of CONCURRENCY and of the statistics. */
const STAT_KEYS = {
  'feature-extraction': 'featureExtraction',
  prediction: 'prediction',
  'rule-based-detection': 'ruleBasedDetection',
  'xai-explanations': 'xaiExplanations',
  'adversarial-attacks': 'adversarialAttacks',
  'model-retraining': 'modelRetraining',
  'model-training': 'modelTraining',
};

// Configure concurrency (number of parallel workers)
const CONCURRENCY = {
  featureExtraction: 3,
  prediction: 2,
  ruleBasedDetection: 2,
  xaiExplanations: 1,  // XAI is CPU intensive, keep it low
  adversarialAttacks: 1,  // Attacks are CPU/memory intensive
  modelRetraining: 1,  // Retraining is very resource intensive
  modelTraining: 1  // Builds and CTGAN: one at a time
};

/**
 * Add job to feature extraction queue
 */
const queueFeatureExtraction = async (data) => {
  const job = await featureQueue.add('extract', data, {
    priority: data.priority || 5,
    timeout: 20 * 60 * 1000 // 20 minutes timeout for large PCAP files
  });
  
  // Get position - handle both Bull v3 and v4 API
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  
  return {
    jobId: job.id,
    queueName: 'feature-extraction',
    position: position,
    estimatedWait: await estimateWaitTime(featureQueue, job)
  };
};

/**
 * Add job to prediction queue
 */
const queuePrediction = async (data) => {
  const job = await predictionQueue.add('predict', data, {
    priority: data.priority || 5,
    timeout: 5 * 60 * 1000 // 5 minutes timeout
  });
  
  // Get position - handle both Bull v3 and v4 API
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  
  return {
    jobId: job.id,
    queueName: 'prediction',
    position: position,
    estimatedWait: await estimateWaitTime(predictionQueue, job)
  };
};

/**
 * Add job to rule-based detection queue
 */
const queueRuleBasedDetection = async (data) => {
  const job = await ruleBasedQueue.add('detect', data, {
    priority: data.priority || 5,
    timeout: 10 * 60 * 1000 // 10 minutes for large pcaps
  });
  
  // Get position - handle both Bull v3 and v4 API
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  
  return {
    jobId: job.id,
    queueName: 'rule-based-detection',
    position: position,
    estimatedWait: await estimateWaitTime(ruleBasedQueue, job)
  };
};

/**
 * Add job to XAI explanations queue (SHAP/LIME)
 */
const queueXAI = async (data) => {
  const { xaiType, modelId } = data;
  const jobName = `${xaiType}-${modelId}`;
  
  const job = await xaiQueue.add(jobName, data, {
    priority: data.priority || 5,
    timeout: 10 * 60 * 1000 // 10 minutes timeout for XAI
  });
  
  // Get position - handle both Bull v3 and v4 API
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  
  return {
    jobId: job.id,
    queueName: 'xai-explanations',
    position: position,
    estimatedWait: await estimateWaitTime(xaiQueue, job)
  };
};

/**
 * Add job to adversarial attack queue
 */
const queueAttack = async (data) => {
  const { selectedAttack, modelId } = data;
  const jobName = `${selectedAttack}-${modelId}`;
  
  const job = await attackQueue.add(jobName, data, {
    priority: data.priority || 5,
    timeout: 15 * 60 * 1000 // 15 minutes timeout for attacks
  });
  
  // Get position - handle both Bull v3 and v4 API
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  
  return {
    jobId: job.id,
    queueName: 'adversarial-attacks',
    position: position,
    estimatedWait: await estimateWaitTime(attackQueue, job)
  };
};

/**
 * Add job to model retraining queue (for impact metrics)
 */
const queueRetrain = async (data) => {
  const { modelId, trainingDataset, testingDataset } = data;
  
  // Make jobId unique by adding timestamp to avoid reusing old jobs
  const jobName = `retrain-${modelId}-${trainingDataset}-${Date.now()}`;
  
  // First parameter is job TYPE (must match worker), not job name
  const job = await retrainQueue.add('retrain', data, {
    jobId: jobName, // Unique ID for easier identification
    priority: data.priority || 5,
    timeout: 20 * 60 * 1000 // 20 minutes timeout for retraining
  });
  
  // Get position - handle both Bull v3 and v4 API
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  
  return {
    jobId: job.id,
    queueName: 'model-retraining',
    position: position,
    estimatedWait: await estimateWaitTime(retrainQueue, job)
  };
};

/**
 * Add a job to the model training queue: type 'build' (data: buildId, configPath, ownerId) or
 * 'ctgan' (data: modelId, args, ownerId).
 */
const queueTraining = async (type, data) => {
  const job = await trainingQueue.add(type, data, { priority: data.priority || 5 });
  let position = 0;
  try {
    position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
  } catch (e) {
    position = 0;
  }
  return {
    jobId: job.id,
    queueName: 'model-training',
    position,
    estimatedWait: await estimateWaitTime(trainingQueue, job)
  };
};

/**
 * Estimate wait time based on queue position and average job duration
 */
const estimateWaitTime = async (queue, job) => {
  try {
    // Get position - handle both Bull v3 and v4 API
    let position = 0;
    try {
      position = typeof job.getPosition === 'function' ? await job.getPosition() : 0;
    } catch (e) {
      position = 0;
    }
    
    const metrics = await queue.getJobCounts();
    
    // Average job duration (in seconds) - can be configured per queue
    const avgDuration = {
      'feature-extraction': 60,  // 1 minute
      'prediction': 30,          // 30 seconds
      'rule-based-detection': 45, // 45 seconds
      'model-training': 600
    }[queue.name] || 60;
    
    // Calculate estimated wait
    const activeJobs = metrics.active || 0;
    const waitingJobs = position || metrics.waiting || 0;
    const workers = CONCURRENCY[STAT_KEYS[queue.name]] || 1;
    
    const estimatedSeconds = Math.ceil((waitingJobs / workers) * avgDuration);
    
    return {
      seconds: estimatedSeconds,
      minutes: Math.ceil(estimatedSeconds / 60),
      formatted: formatDuration(estimatedSeconds)
    };
  } catch (error) {
    return { seconds: 0, minutes: 0, formatted: 'Unknown' };
  }
};

/**
 * Format duration in human-readable format
 */
const formatDuration = (seconds) => {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes === 1) return '1 minute';
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
};

/**
 * Get job status
 */
const getJobStatus = async (jobId, queueName) => {
  const queue = QUEUES[queueName];
  
  if (!queue) {
    throw new Error(`Unknown queue: ${queueName}`);
  }
  
  const job = await queue.getJob(jobId);
  
  if (!job) {
    return { status: 'not-found', message: 'Job not found' };
  }
  
  const state = await job.getState();
  const progress = job.progress();
  
  // Get position - handle both Bull v3 and v4 API
  let position = null;
  if (state === 'waiting') {
    try {
      position = typeof job.getPosition === 'function' ? await job.getPosition() : null;
    } catch (e) {
      position = null;
    }
  }
  
  return {
    jobId: job.id,
    status: state, // 'waiting', 'active', 'completed', 'failed'
    progress: progress,
    position: position,
    data: job.data,
    result: job.returnvalue,
    failedReason: job.failedReason,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn,
    estimatedWait: position !== null ? await estimateWaitTime(queue, job) : null
  };
};

/**
 * Get queue statistics
 */
const getQueueStats = async () => {
  const names = Object.keys(QUEUES);
  const counts = await Promise.all(names.map((name) => QUEUES[name].getJobCounts()));
  const stats = {};
  const total = { waiting: 0, active: 0, completed: 0, failed: 0 };
  names.forEach((name, i) => {
    const key = STAT_KEYS[name];
    stats[key] = { ...counts[i], workers: CONCURRENCY[key] };
    for (const k of Object.keys(total)) total[k] += counts[i][k] || 0;
  });
  return { ...stats, total };
};

/**
 * Clean up old completed/failed jobs
 */
const cleanupOldJobs = async (olderThanHours = 24) => {
  const grace = olderThanHours * 60 * 60 * 1000;
  await Promise.all(Object.values(QUEUES).flatMap((q) => [q.clean(grace, 'completed'), q.clean(grace, 'failed')]));
  
  console.log(`[Queue] Cleaned up jobs older than ${olderThanHours} hours`);
};

// Auto-cleanup every 6 hours
setInterval(() => {
  cleanupOldJobs(24);
}, 6 * 60 * 60 * 1000);

module.exports = {
  // Queues
  featureQueue,
  predictionQueue,
  ruleBasedQueue,
  xaiQueue,
  attackQueue,
  retrainQueue,
  trainingQueue,
  QUEUES,
  
  // Queue operations
  queueFeatureExtraction,
  queuePrediction,
  queueRuleBasedDetection,
  queueXAI,
  queueAttack,
  queueRetrain,
  queueTraining,
  
  // Job operations
  getJobStatus,
  
  // Statistics
  getQueueStats,
  
  // Cleanup
  cleanupOldJobs
};
