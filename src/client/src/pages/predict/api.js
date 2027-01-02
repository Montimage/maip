/**
 * Server calls of the Predict page: traffic analysis (MMT) of a PCAP and the results of a prediction.
 */
import { SERVER_URL } from '../../constants';
import { apiError, requestCsvReports } from '../../api';
import { buildAttackTable, SCORE_COLUMN } from '../../utils/attacksTable';
import { waitForMMTRun } from '../../utils/jobs';

/**
 * Analyse a PCAP with MMT and wait for the end of THAT run.
 *   source: { fileName } (a PCAP of the user) or { filePath, outputSessionId } (online capture slice)
 * Resolves with the report id (report-<sessionId>).
 */
export async function analyzeTraffic(source, { signal } = {}) {
  const res = await fetch(`${SERVER_URL}/api/mmt/offline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(source),
    signal,
  });
  if (!res.ok) throw await apiError(res);
  const run = await res.json();
  if (!run || !run.sessionId) throw new Error('The traffic analysis did not start');
  await waitForMMTRun(run.sessionId, { signal });
  return `report-${run.sessionId}`;
}

/** CSV files of a report ([] when it has none). */
export async function reportCsvFiles(reportId) {
  const files = await requestCsvReports(reportId);
  return Array.isArray(files) ? [...files].sort() : [];
}

const getText = async (url, signal) => {
  const res = await fetch(url, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw await apiError(res);
  return res.text();
};

/** Columns hidden in the alerts table: internal ones, and the 0/1 label (always 1 for alerts). */
const isHiddenColumn = (col) => {
  const di = String(col.dataIndex || '').toLowerCase();
  if (di === SCORE_COLUMN) return false;
  return di.startsWith('__') || di === 'malware' || di === 'malicious';
};

/**
 * Statistics and flagged flows of a finished prediction. Rows carry __predictionId (for the
 * Explain / Assistant actions) and a unique __rowUid.
 *   -> { predictStats (stats.csv text), rows, flowColumns, mitigationColumns }
 */
export async function loadPredictionResults(predictionId, { buildMenu, onAction, signal } = {}) {
  const statsRes = await fetch(`${SERVER_URL}/api/predictions/${encodeURIComponent(predictionId)}`, { signal });
  if (!statsRes.ok) throw await apiError(statsRes);
  const { prediction: predictStats } = await statsRes.json();
  if (typeof predictStats !== 'string') throw new Error(`No statistics for prediction ${predictionId}`);

  const attackCsv = await getText(`${SERVER_URL}/api/predictions/${encodeURIComponent(predictionId)}/attack`, signal);
  if (!attackCsv) return { predictStats, rows: [], flowColumns: [], mitigationColumns: [] };
  const built = buildAttackTable({
    csvString: attackCsv,
    onAction,
    buildMenu,
    testIds: { actions: 'alert-actions', score: 'alert-score' },
  });
  return {
    predictStats,
    rows: built.rows.map((r, idx) => ({
      ...r,
      __predictionId: predictionId,
      __rowUid: `${predictionId}-${r.key || (idx + 1)}`,
    })),
    flowColumns: built.flowColumns.filter((c) => !isHiddenColumn(c)),
    mitigationColumns: built.mitigationColumns,
  };
}
