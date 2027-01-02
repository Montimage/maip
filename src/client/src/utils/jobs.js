/**
 * Waiting for server work without hammering the API.
 *
 *   watchJob(queue, jobId, { onProgress, signal })  -> Promise<status>   (queued jobs)
 *     Follows GET /api/queue/events/:queue/:jobId (Server-Sent Events, read with fetch so the
 *     auth headers of utils/authFetch are sent), and falls back to polling /api/queue/status
 *     with backoff if the stream is not available. Resolves with the final status when the job
 *     is completed; rejects with an Error (err.status = 'failed' | 'not-found') otherwise.
 *
 *   pollUntil(fn, { intervalMs, maxIntervalMs, timeoutMs, signal })  -> Promise<value>
 *     Calls fn() until it returns a truthy value: one call at a time, backoff x1.5, paused while
 *     the tab is hidden, stops on abort or timeout. For statuses that are not queue jobs.
 *
 * Both reject with an AbortError when `signal` aborts (e.g. in componentWillUnmount):
 * check isAbort(err) to ignore it.
 */
import { SERVER_URL } from '../constants';

const TERMINAL = new Set(['completed', 'failed', 'not-found']);
// Queue names of the API (src/server/queue/jobQueue.js)
export const QUEUES = {
  prediction: 'prediction',
  xai: 'xai-explanations',
  attack: 'adversarial-attacks',
  retrain: 'model-retraining',
  features: 'feature-extraction',
  rules: 'rule-based-detection',
};

const abortError = () => {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
};
export const isAbort = (err) => !!err && err.name === 'AbortError';

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) return reject(abortError());
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
  return null;
});

/** Resolves when the tab is visible (at once if it is). */
const whenVisible = (signal) => new Promise((resolve, reject) => {
  if (typeof document === 'undefined' || !document.hidden) return resolve();
  const onChange = () => {
    if (!document.hidden) { document.removeEventListener('visibilitychange', onChange); resolve(); }
  };
  document.addEventListener('visibilitychange', onChange);
  if (signal) {
    signal.addEventListener('abort', () => {
      document.removeEventListener('visibilitychange', onChange);
      reject(abortError());
    }, { once: true });
  }
  return null;
});

export async function pollUntil(fn, {
  intervalMs = 1000, maxIntervalMs = 10000, backoff = 1.5, timeoutMs = 30 * 60 * 1000, signal,
} = {}) {
  const t0 = Date.now();
  let wait = intervalMs;
  for (;;) {
    if (signal && signal.aborted) throw abortError();
    await whenVisible(signal);
    const value = await fn();
    if (value) return value;
    if (Date.now() - t0 > timeoutMs) throw new Error('Timed out waiting for the server');
    await sleep(wait, signal);
    wait = Math.min(maxIntervalMs, wait * backoff);
  }
}

const finish = (status) => {
  if (status.status === 'completed') return status;
  const err = new Error(status.status === 'not-found'
    ? 'Job not found (expired or removed)'
    : (status.failedReason || 'The job failed'));
  err.status = status.status;
  err.job = status;
  throw err;
};

/** Reads the event stream; returns the final status, or null if the stream ended early. */
async function streamJob(queue, jobId, onProgress, signal) {
  const res = await fetch(`${SERVER_URL}/api/queue/events/${queue}/${jobId}`, {
    headers: { Accept: 'text/event-stream' }, signal,
  });
  if (res.status === 404) return { status: 'not-found' };
  if (!res.ok || !res.body || !String(res.headers.get('Content-Type')).includes('text/event-stream')) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return null; // connection closed before the end: fall back to polling
    buffer += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
      if (!data) continue; // comment (ping)
      const status = JSON.parse(data);
      if (onProgress) onProgress(status);
      if (TERMINAL.has(status.status)) {
        reader.cancel().catch(() => {});
        return status;
      }
    }
  }
}

async function pollJob(queue, jobId, onProgress, signal) {
  return pollUntil(async () => {
    const res = await fetch(`${SERVER_URL}/api/queue/status/${queue}/${jobId}`, { signal });
    if (res.status === 404) return { status: 'not-found' };
    if (!res.ok) return null; // transient: try again
    const status = await res.json();
    if (onProgress) onProgress(status);
    return TERMINAL.has(status.status) ? status : null;
  }, { intervalMs: 1000, maxIntervalMs: 5000, signal });
}

export async function watchJob(queue, jobId, { onProgress, signal } = {}) {
  if (!jobId) throw new Error('No job to watch');
  let status = null;
  try {
    status = await streamJob(queue, jobId, onProgress, signal);
  } catch (err) {
    if (isAbort(err)) throw err;
    status = null; // stream not supported or dropped
  }
  if (!status) status = await pollJob(queue, jobId, onProgress, signal);
  return finish(status);
}

/**
 * Waits for an MMT analysis run (POST /api/mmt/offline returns its sessionId) to finish:
 * GET /api/mmt?sessionId= reports that run only, not the last one started by anyone.
 */
export const waitForMMTRun = (sessionId, { signal, timeoutMs = 10 * 60 * 1000 } = {}) => pollUntil(async () => {
  const res = await fetch(`${SERVER_URL}/api/mmt?sessionId=${encodeURIComponent(sessionId)}`, { signal });
  if (res.status === 404) throw new Error(`Unknown analysis session ${sessionId}`);
  if (!res.ok) return null;
  const { mmtStatus } = await res.json();
  if (mmtStatus.isRunning) return null;
  if (mmtStatus.error) throw new Error(`Traffic analysis failed: ${mmtStatus.error}`);
  return mmtStatus;
}, { intervalMs: 1000, maxIntervalMs: 3000, timeoutMs, signal });
