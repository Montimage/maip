/**
 * Job events for GET /api/queue/events/:queueName/:jobId (Server-Sent Events) and for routes that
 * wait for a job (waitForJob). Bull publishes progress/completion of every job through Redis
 * ("global:" events), so this works whether the workers run in this process or elsewhere.
 * Listeners get only the job id and re-read the job (getJobStatus), which also applies the
 * ownership rules of the status endpoint.
 */
const { EventEmitter } = require('events');
const { QUEUES, getJobStatus } = require('./jobQueue');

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

/**
 * Resolves with the job status once it is completed/failed/not-found, or { status: 'timeout' }
 * after timeoutMs. Subscribes before the first read, so a job ending in between is not missed.
 */
const waitForJob = (queueName, jobId, { timeoutMs = 5 * 60 * 1000 } = {}) => new Promise((resolve) => {
  let done = false;
  let unsubscribe = () => {};
  const finish = (status) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    unsubscribe();
    resolve(status);
  };
  const check = async () => {
    try {
      const status = await getJobStatus(jobId, queueName);
      if (TERMINAL.has(status.status)) finish(status);
    } catch (e) {
      finish({ status: 'failed', failedReason: e.message });
    }
  };
  const timer = setTimeout(() => finish({ status: 'timeout' }), timeoutMs);
  unsubscribe = subscribe(queueName, jobId, (ev) => { if (ev !== 'progress') check(); });
  check();
});

module.exports = { QUEUES, TERMINAL, subscribe, waitForJob };
