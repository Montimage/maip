/**
 * Offline DPI runs (mmt-probe on a PCAP), shared by the DPI and Network pages.
 *
 *   runDpiAndWait(pcapFile, { signal, onProgress })  -> Promise<{ sessionId, jobId?, cached? }>
 *     Starts POST /api/dpi/start/offline and resolves once the run is finished (its queue job,
 *     or GET /api/dpi/status?sessionId= when the server gave no job). onProgress(percent).
 */
import { SERVER_URL } from '../constants';
import { apiError } from '../api';
import { pollUntil, watchJob, QUEUES } from './jobs';
import { KEYS, setMapEntry } from './storage';

// The worker gives mmt-probe ~5 minutes; leave room for the queue wait
export const DPI_TIMEOUT_MS = 10 * 60 * 1000;

/** Starts an offline DPI run; remembers its session for the PCAP (DPI page restore). */
export async function startOfflineDpi(pcapFile, { signal } = {}) {
  const res = await fetch(`${SERVER_URL}/api/dpi/start/offline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pcapFile }),
    signal,
  });
  if (!res.ok) throw await apiError(res);
  const data = await res.json();
  if (!data || !data.sessionId) throw new Error('The server did not return a DPI session');
  setMapEntry(KEYS.dpiSessions, pcapFile, data.sessionId);
  return data; // { sessionId, queued, jobId?, cached? }
}

/** Resolves with the status once the offline session stops running; rejects if it failed or is unknown. */
export const waitForDpiSession = (sessionId, { signal, timeoutMs = DPI_TIMEOUT_MS } = {}) => pollUntil(async () => {
  const res = await fetch(`${SERVER_URL}/api/dpi/status?sessionId=${encodeURIComponent(sessionId)}`, { signal });
  if (res.status === 404) {
    const err = new Error('DPI session not found (it may have expired)');
    err.httpStatus = 404;
    throw err;
  }
  if (!res.ok) return null; // transient: try again
  const status = await res.json();
  if (status && status.failed) throw new Error('DPI analysis failed');
  return status && status.isRunning ? null : (status || {});
}, { intervalMs: 1500, maxIntervalMs: 5000, timeoutMs, signal });

/** Waits for a started run (reply of startOfflineDpi). */
export async function waitForDpiRun(started, { signal, onProgress, timeoutMs = DPI_TIMEOUT_MS } = {}) {
  if (started.cached) return started;
  if (started.jobId) {
    try {
      await watchJob(QUEUES.features, started.jobId, {
        signal,
        onProgress: (s) => { if (onProgress && s && Number.isFinite(Number(s.progress))) onProgress(Math.round(Number(s.progress))); },
      });
      return started;
    } catch (err) {
      if (err.status !== 'not-found') throw err;
      // job removed from the queue: fall back to the session status
    }
  }
  await waitForDpiSession(started.sessionId, { signal, timeoutMs });
  return started;
}

export async function runDpiAndWait(pcapFile, options = {}) {
  const started = await startOfflineDpi(pcapFile, options);
  return waitForDpiRun(started, options);
}
