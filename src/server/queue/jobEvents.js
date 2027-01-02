/**
 * Job events for GET /api/queue/events/:queueName/:jobId (Server-Sent Events).
 * Bull publishes progress/completion of every job through Redis ("global:" events), so this works
 * whether the workers run in this process or elsewhere. Listeners get only the job id and re-read
 * the job (getJobStatus), which also applies the ownership rules of the status endpoint.
 */
const { EventEmitter } = require('events');
const {
  featureQueue, predictionQueue, ruleBasedQueue, xaiQueue, attackQueue, retrainQueue,
} = require('./jobQueue');

const QUEUES = {
  'feature-extraction': featureQueue,
  prediction: predictionQueue,
  'rule-based-detection': ruleBasedQueue,
  'xai-explanations': xaiQueue,
  'adversarial-attacks': attackQueue,
  'model-retraining': retrainQueue,
};
const TERMINAL = new Set(['completed', 'failed', 'not-found']);

const bus = new EventEmitter();
bus.setMaxListeners(0);
let wired = false;

const wire = () => {
  if (wired) return;
  wired = true;
  for (const [name, queue] of Object.entries(QUEUES)) {
    for (const ev of ['progress', 'completed', 'failed']) {
      queue.on(`global:${ev}`, (jobId) => bus.emit(`${name}:${jobId}`, ev));
    }
  }
};

/** Calls onEvent() on each progress/completion of the job; returns the unsubscribe function. */
const subscribe = (queueName, jobId, onEvent) => {
  wire();
  const key = `${queueName}:${jobId}`;
  bus.on(key, onEvent);
  return () => bus.off(key, onEvent);
};

module.exports = { QUEUES, TERMINAL, subscribe };
