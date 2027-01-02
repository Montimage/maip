/* eslint-disable no-console */
const fs = require('fs');
const {
  PCAP_PATH,
  REPORT_PATH,
  LOG_PATH,
  MMT_PROBE_CONFIG_PATH,
} = require('../constants');
const {
  createFolder,
} = require('../utils/fileUtils');
const {
  spawnCommand,
  getUniqueId,
  interfaceExist,
} = require('../utils/utils');
const os = require('os');
const { resolvePcapPath } = require('../utils/pcapResolver');
const { ensureEthernetPcap, cleanupConvertedPcap } = require('../utils/pcapConverter');

/**
 * Status of each analysis run, by session id: several offline runs (users, queue workers) can
 * run at once, so each probe's exit updates its own run. mmtStatus is the last run started
 * (GET /api/mmt without a sessionId, and the online capture lock).
 */
const { EventEmitter } = require('events');

const runs = new Map();
const MAX_RUNS = 500;
const newRun = (sessionId, isOnlineMode) => {
  const run = { isRunning: true, sessionId, startedAt: Date.now(), isOnlineMode, finishedAt: null, error: null };
  runs.set(sessionId, run);
  if (runs.size > MAX_RUNS) { // forget the oldest finished runs
    for (const [id, r] of runs) { if (runs.size <= MAX_RUNS) break; if (!r.isRunning) runs.delete(id); }
  }
  return run;
};
const runEnded = new EventEmitter();
runEnded.setMaxListeners(0);
const finishRun = (run, err) => {
  run.isRunning = false;
  run.finishedAt = Date.now();
  run.error = err ? err.message : null;
  runEnded.emit(run.sessionId, run);
};

let mmtStatus = {
  isRunning: false,
  sessionId: null,
  isOnlineMode: false,
  // logFile: null, // can be reached by session id
  startedAt: null,
};

// Logging configuration
const VERBOSE_LOGGING = process.env.NODE_ENV !== 'production' && process.env.VERBOSE_LOGS === 'true';
const logInfo = (...args) => VERBOSE_LOGGING && console.log(...args);

/**
 * Start analysing a traffic in given pcap file
 * @param {String} pcapFileName absoluted path of the pcap file
 * @param {Function} callback callback function
 * @param {String} overrideOutputSessionId optional session ID override
 * @param {Boolean} skipLockCheck skip concurrent processing lock check
 * @param {String} userId user ID for resolving user-specific pcap files
 */
const startMMTOffline = (pcapFileName, callback, overrideOutputSessionId = null, skipLockCheck = false, userId = null) => {
  logInfo(mmtStatus);
  
  // Skip lock check if called from queue worker (allows concurrent processing)
  if (!skipLockCheck && mmtStatus.isRunning && mmtStatus.isOnlineMode) {
    logInfo('An online analysis process is on going. Cannot start offline analysis.');
    return callback({
      error: 'An online analysis process is on going',
    });
  }
  
  // Resolve pcap path from samples or user uploads
  const inputPcapFilePath = resolvePcapPath(pcapFileName, userId) || PCAP_PATH + pcapFileName;
  if (!fs.existsSync(inputPcapFilePath)) {
    return callback({
      error: `The given pcap file ${pcapFileName} does not exist`,
    });
  }

  const sessionId = overrideOutputSessionId ? overrideOutputSessionId : `${pcapFileName}-${getUniqueId()}`;
  const outputDir = `${REPORT_PATH}report-${sessionId}/`;
  const logFilePath = `${LOG_PATH + sessionId}.log`;

  return createFolder(outputDir, (ret) => {
    if (ret) {
      const run = newRun(sessionId, false);
      mmtStatus = run;
      // mmt-probe cannot parse TCP/UDP in LINUX_SLL captures: convert them to Ethernet first
      ensureEthernetPcap(inputPcapFilePath, os.tmpdir(), '[MMT][pcap-preprocess]').then((pcap) => {
        spawnCommand('mmt-probe', ['-c', MMT_PROBE_CONFIG_PATH, '-t', pcap.path, '-X', `file-output.output-dir=${outputDir}`, '-X', `file-output.output-file=${pcapFileName}.csv`], logFilePath, (err) => {
          cleanupConvertedPcap(pcap);
          finishRun(run, err);
        }, { suppressOutput: true });  // Suppress verbose mmt-probe output
      }).catch((err) => finishRun(run, err));
      return callback({ ...run });
    }
    return callback({ error: `Cannot create the report folder of ${sessionId}` });
  });
};

/**
 * Start analysing the traffic from selected network interface
 * @param {String} interface the network interface name on which the mmt will listen
 */
const startMMTOnline = (netInf, callback) => {
  logInfo(mmtStatus);
  if (mmtStatus.isRunning) {
    logInfo('An analysing process is on going. Only one process can be run at a time');
    return callback({
      error: 'An analysis process is on going',
    });
  }

  if (!interfaceExist(netInf)) {
    return callback({
      error: `The given interface ${netInf} does not exist`,
    });
  }

  const sessionId = getUniqueId();
  const outputDir = `${REPORT_PATH}report-${sessionId}/`;
  const logFilePath = `${LOG_PATH + sessionId}.log`;
  fs.mkdirSync(outputDir);

  const run = newRun(sessionId, true);
  mmtStatus = run;
  spawnCommand('mmt-probe', ['-c', MMT_PROBE_CONFIG_PATH, '-i', netInf, '-X', 'input.mode=ONLINE', '-X', `file-output.output-dir=${outputDir}`, '-X', 'file-output.sample-file=true'], logFilePath, (err) => {
    finishRun(run, err);
  }, { suppressOutput: true });  // Suppress verbose mmt-probe output
  return callback(mmtStatus);
};

/**
 * Stop a running MMT instance
 */
const stopMMT = (callback) => {
  logInfo(mmtStatus);
  if (mmtStatus.isRunning) {
    const logFilePath = `${LOG_PATH + mmtStatus.sessionId}.log`;
    return spawnCommand('pkill', ['-x', 'mmt-probe'], logFilePath, () => {
      mmtStatus.isRunning = false;
      return callback(mmtStatus);
    }, { suppressOutput: true });  // Suppress verbose pkill output
  }
  logInfo('MMT is not running');
  return callback(null);
};

/** Status of run sessionId (null if unknown), or of the last run started. */
const getMMTStatus = (sessionId) => (sessionId ? runs.get(String(sessionId)) || null : mmtStatus);

/** Resolves with the run's status when it has finished (or after timeoutMs, with isRunning still true). */
const waitForMMT = (sessionId, { timeoutMs = 10 * 60 * 1000 } = {}) => new Promise((resolve) => {
  const id = String(sessionId);
  const run = runs.get(id);
  if (!run || !run.isRunning) return resolve(run || null);
  const onEnd = (r) => { clearTimeout(timer); resolve(r); };
  const timer = setTimeout(() => { runEnded.off(id, onEnd); resolve(runs.get(id) || null); }, timeoutMs);
  return runEnded.once(id, onEnd);
});

module.exports = {
  startMMTOffline,
  startMMTOnline,
  stopMMT,
  getMMTStatus,
  waitForMMT,
};
