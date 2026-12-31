const express = require('express');
const router = express.Router();
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Responses carry only the file name, never the server's directory layout
const fileName = (f) => (f ? path.basename(f) : f);


const { PCAP_PATH } = require('../constants');
const { identifyUser, requireAdmin } = require('../middleware/userAuth');
const ruleManager = require('../utils/ruleManager');
const { ownsSession } = require('../utils/ownership');
const { getShared, setShared } = require('../utils/sampleCache');
const {
  MAX_SESSION_ALERTS, resolveSecurityBin, findLatestSecurityCsv, parseSecurityCsv,
  parseRuleVerdictsFromText, readSessionAlerts, alertsPayload,
} = require('../utils/securityAlerts');

// Compile rule XMLs in the background at startup
ruleManager.bootstrap().catch((e) => console.error('[ruleManager] bootstrap error:', e.message));
const { resolvePcapPath } = require('../utils/pcapResolver');
const { resolveInside } = require('../utils/safePath');
const { ensureEthernetPcap, cleanupConvertedPcap } = require('../utils/pcapConverter');
const {
  formatCommand,
  isValidIface, normalizeExcludeRules, parseIntInRange,
} = require('../utils/safeExec');
// Output folder for mmt_security CSVs
const SECURITY_OUT_DIR = path.join(__dirname, '../mmt/outputs');
// Import unified session manager
const sessionManager = require('../utils/sessionManager');
// Import queue functions
const { queueRuleBasedDetection, getJobStatus } = require('../queue/jobQueue');

// Validates common mmt_security options; returns { error } or normalized values
function parseSecurityOptions({ excludeRules, cores }) {
  const rules = normalizeExcludeRules(excludeRules);
  if (rules === null) return { error: 'Invalid excludeRules (digits and commas only)' };
  const c = parseIntInRange(cores, 1, 1024);
  if (c === null) return { error: 'Invalid cores (1-1024)' };
  return { excludeRules: rules, cores: c };
}

// ------------------------------
// Rule-based detection (mmt_security)
// ------------------------------

// Attach user identification to enable user-specific PCAP resolution
router.use(identifyUser);

// State for running mmt_security instance (online)
let secState = {
  running: false,
  mode: null, // 'online' | 'offline'
  pid: null,
  child: null,
  iface: null,
  pcapFile: null,
  outputDir: null,
  outputFile: null,
  startedAt: null,
  intervalSec: null,
  ruleVerdicts: [], // [{ rule: 56, verdicts: 8 }]
  sessionId: null,
  viewers: 0,
  startedBy: null,
  ownerToken: null,
};

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o777 });
    try { fs.chmodSync(dir, 0o777); } catch (e) {}
  } catch (e) {}
}

router.get('/rule-based/status', async (req, res) => {
  try {
    const { sessionId, ownerToken } = req.query;
    const isAdmin = req.isAdmin || false;
    
    if (sessionId) {
      // Get specific session status
      const session = sessionManager.getSession('attacks', sessionId);
      if (!canReadSession(req, session)) {
        return res.status(404).json({ error: 'Session not found', sessionId });
      }
      const lastFile = session.outputFile || findLatestSecurityCsv(session.outputDir);
      if (lastFile && !session.outputFile) {
        sessionManager.updateSession('attacks', sessionId, { outputFile: lastFile });
      }
      // Check if requester is the owner
      const isOwner = session.ownerToken && ownerToken === session.ownerToken;
      return res.send({ 
        ok: true, 
        ...session, 
        isOwner, 
        isAdmin,
        canStartOnline: isAdmin,
        ownerToken: undefined 
      });
    }
    
    // Legacy global state = the live (online) capture: admins only
    if (!isAdmin) {
      return res.send({ ok: true, isRunning: false, isAdmin, canStartOnline: false });
    }
    const lastFile = secState.outputFile || findLatestSecurityCsv(secState.outputDir);
    if (lastFile) secState.outputFile = lastFile;
    // Check if requester is the owner
    const isOwner = secState.ownerToken && ownerToken === secState.ownerToken;
    res.send({ 
      ok: true, 
      ...secState, 
      isOwner, 
      isAdmin,
      canStartOnline: isAdmin,
      ownerToken: undefined 
    });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to get status');
  }
});

router.get('/rule-based/alerts', async (req, res) => {
  try {
    const { sessionId, limit: limitParam } = req.query;
    const limit = limitParam ? Number(limitParam) : 500;
    
    let file, outputDir;
    if (sessionId) {
      // Get alerts for specific session
      const session = sessionManager.getSession('attacks', sessionId);
      if (!canReadSession(req, session)) {
        return res.status(404).json({ error: 'Session not found', sessionId });
      }
      file = session.outputFile || findLatestSecurityCsv(session.outputDir);
      outputDir = session.outputDir;
    } else {
      // Legacy global state = the live (online) capture: admins only
      if (!req.isAdmin) return res.send({ ok: true, count: 0, total: 0, aggregated: true, alerts: [] });
      file = secState.outputFile || findLatestSecurityCsv(secState.outputDir);
      outputDir = secState.outputDir;
    }
    
    // Covers every rotated CSV of the session. ?raw=true returns individual alerts.
    const raw = req.query.raw === 'true';
    const rawAlerts = readSessionAlerts(outputDir, file);
    if (rawAlerts.length === 0) return res.send({ ok: true, count: 0, total: 0, aggregated: !raw, alerts: [] });
    res.send({ ok: true, file: fileName(file), ...alertsPayload(rawAlerts, raw, limit) });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to read alerts');
  }
});

// ------------------------------
// Rule catalog and management
// ------------------------------

/** Sessions are private to their owner; live (online) sessions to admins. */
function canReadSession(req, session) {
  if (!session || !ownsSession(req, session)) return false;
  return session.mode !== 'online' || !!req.isAdmin;
}

// List available rules (catalog for the selection table)
router.get('/rule-based/rules', async (req, res) => {
  try {
    const refresh = req.query.refresh === 'true';
    res.json({ ok: true, editingEnabled: !!req.isAdmin, rules: await ruleManager.listRules({ refresh }) });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to list rules');
  }
});

// Raw XML source of a single rule
router.get('/rule-based/rules/:id/xml', (req, res) => {
  const xml = ruleManager.getRuleXml(req.params.id);
  if (!xml) return res.status(404).send('No XML source for this rule');
  res.type('application/xml').send(xml);
});

// Add a user rule: { filename, xml }. Compiled before it is accepted.
router.post('/rule-based/rules', requireAdmin, async (req, res) => {
  try {
    const { filename, xml } = req.body || {};
    if (!filename || !xml) return res.status(400).send('Missing filename or xml');
    const r = await ruleManager.addRule(filename, xml);
    if (!r.ok) return res.status(400).send(r.error);
    res.json({ ok: true, id: r.id, rules: await ruleManager.listRules({ refresh: true }) });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to add rule');
  }
});

// Edit a user-added rule's XML. Predefined rules are protected.
router.put('/rule-based/rules/:id', requireAdmin, async (req, res) => {
  try {
    const { xml } = req.body || {};
    if (!xml) return res.status(400).send('Missing xml');
    const r = await ruleManager.updateRule(req.params.id, xml);
    if (!r.ok) return res.status(400).send(r.error);
    res.json({ ok: true, id: r.id, rules: await ruleManager.listRules({ refresh: true }) });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to update rule');
  }
});

// Remove a user-added rule. Predefined rules are protected.
router.delete('/rule-based/rules/:id', requireAdmin, async (req, res) => {
  try {
    const r = await ruleManager.deleteRule(req.params.id);
    if (!r.ok) return res.status(400).send(r.error);
    res.json({ ok: true, rules: await ruleManager.listRules({ refresh: true }) });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to remove rule');
  }
});

router.post('/rule-based/online/start', async (req, res) => {
  try {
    const { iface, intervalSec = 5, verbose = true } = req.body || {};
    if (!iface) return res.status(400).send('Missing iface');
    if (!isValidIface(iface)) return res.status(400).send('Invalid iface');
    const interval = parseIntInRange(intervalSec, 0, 86400);
    if (interval === null) return res.status(400).send('Invalid intervalSec (0-86400)');
    const opts = parseSecurityOptions(req.body || {});
    if (opts.error) return res.status(400).send(opts.error);
    const { excludeRules, cores } = opts;
    
    // Check if online rule-based detection is already running
    if (secState.running && secState.mode === 'online') {
      return res.status(409).json({ 
        error: 'Online rule-based detection already running',
        message: 'Rule-based detection is already running. Please stop the current session first.',
        currentSession: secState.sessionId,
        sessionId: secState.sessionId
      });
    }

    const outDirBase = SECURITY_OUT_DIR;
    // Use a unique folder per run to avoid reading previous alerts
    const runDir = path.join(outDirBase, `run-${Date.now()}`);
    ensureDir(runDir);
    const bin = resolveSecurityBin();

    const args = [];
    args.push('-i', iface);
    if (verbose) args.push('-v');
    if (excludeRules) args.push('-x', String(excludeRules));
    if (cores) args.push('-c', String(cores));
    // ensure trailing slash and include rotation interval so files are created under the run folder
    args.push('-f', `${runDir}/:${interval === undefined ? 5 : interval}`);

    const [runCmd, runArgs] = [bin, args];
    const cmd = formatCommand(runCmd, runArgs);
    console.log('[SECURITY][rule-based][online] Executing:', cmd);

    // No shell: arguments are passed directly to the binary
    const child = spawn(runCmd, runArgs, { stdio: ['ignore', 'pipe', 'pipe'], cwd: ruleManager.WORKSPACE });
    const verdictMap = new Map();
    let combinedLog = '';
    const parseAndUpdate = (txt) => {
      const lines = String(txt || '').split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/-\s*rule\s+(\d+)\s+generated\s+(\d+)\s+verdicts/i);
        if (m) {
          verdictMap.set(Number(m[1]), Number(m[2]));
        }
      }
      secState.ruleVerdicts = Array.from(verdictMap.entries()).map(([rule, verdicts]) => ({ rule, verdicts }));
    };
    child.stdout.on('data', d => {
      const raw = d.toString();
      combinedLog += raw;
      const txt = raw.trim();
      if (txt) console.log('[mmt_security][stdout]', txt);
      parseAndUpdate(raw);
    });
    child.stderr.on('data', d => {
      const raw = d.toString();
      combinedLog += raw;
      const txt = raw.trim();
      if (txt) console.log('[mmt_security][stderr]', txt);
      parseAndUpdate(raw);
    });
    child.on('exit', (code, signal) => {
      console.log(`[SECURITY][rule-based] mmt_security exited code=${code} signal=${signal}`);
      secState.running = false;
      secState.pid = null;
      secState.child = null;
      // finalize ruleVerdicts from combined logs on exit
      const finalVerdicts = parseRuleVerdictsFromText(combinedLog);
      secState.ruleVerdicts = finalVerdicts && finalVerdicts.length > 0
        ? finalVerdicts
        : Array.from(verdictMap.entries()).map(([rule, verdicts]) => ({ rule, verdicts }));
    });

    // Generate unique session ID
    const sessionId = `security_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    secState = {
      running: true,
      mode: 'online',
      pid: child.pid,
      child,
      iface,
      pcapFile: null,
      outputDir: runDir,
      outputFile: null,
      startedAt: new Date().toISOString(),
      intervalSec: Number(intervalSec),
      ruleVerdicts: [],
      sessionId,
      startedBy: req.ip || 'unknown',
    };

    // Create session in session manager
    sessionManager.createSession('attacks', sessionId, 'online', {
      ownerId: req.userId,
      pid: child.pid,
      iface,
      pcapFile: null,
      outputDir: runDir,
      outputFile: null,
      intervalSec: Number(intervalSec),
      ruleVerdicts: [],
      startedBy: req.ip || 'unknown',
    });

    res.send({ 
      ok: true, 
      sessionId,
      message: 'Online rule-based detection started',
      running: true,
      mode: 'online',
      iface,
      pid: child.pid,
      outputDir: runDir,
      startedAt: secState.startedAt,
      intervalSec: secState.intervalSec,
      ruleVerdicts: secState.ruleVerdicts
    });
  } catch (e) {
    console.error('rule-based online start error:', e);
    res.status(500).send(e.message || 'Failed to start mmt_security');
  }
});

router.post('/rule-based/online/stop', async (req, res) => {
  try {
    if (!secState.running) return res.send({ ok: true, stopped: false });
    
    const stoppedPid = secState.pid;
    const child = secState.child;
    try {
      process.kill(stoppedPid, 'SIGINT');
    } catch (e) {
      console.warn('[SECURITY] Failed SIGINT by PID, trying pkill');
      execFile('pkill', ['-f', 'mmt_security'], (err) => {
        if (err) execFile('pkill', ['-f', 'mmt-security'], () => {});
      });
    }
    // Wait briefly for the process to exit so ruleVerdicts can be finalized
    if (child && typeof child.once === 'function') {
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    } else {
      // Fallback wait
      await new Promise((r) => setTimeout(r, 1000));
    }
    secState.running = false;
    secState.pid = null;
    const lastFile = findLatestSecurityCsv(secState.outputDir);
    if (lastFile) secState.outputFile = lastFile;
    
    // Update session manager
    if (secState.sessionId) {
      sessionManager.updateSession('attacks', secState.sessionId, {
        isRunning: false,
        outputFile: lastFile,
        pid: null
      });
    }
    
    res.send({ ok: true, stopped: true, ...secState });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to stop mmt_security');
  }
});

// Running shared (anonymous, sample pcap) rule-based jobs, so concurrent requests wait for one job
const sharedRuleRuns = new Map();

/** Waits up to 5 minutes for a queued rule-based job; returns its status (or { status: 'timeout' }). */
async function waitForRuleJob(jobId) {
  const maxWaitTime = 5 * 60 * 1000;
  const pollInterval = 2000;
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitTime) {
    const status = await getJobStatus(jobId, 'rule-based-detection');
    if (status.status === 'completed' || status.status === 'failed') return status;
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }
  return { status: 'timeout' };
}

/** Stores a finished rule-based job in its session and sends its alerts. */
function sendRuleJobResult(res, sessionId, jobId, status) {
  if (status.status === 'completed') {
    console.log('[SECURITY] Job completed:', jobId);
    sessionManager.updateSession('attacks', sessionId, {
      isRunning: false,
      outputDir: status.result?.outputDir,
      outputFile: status.result?.outputFile,
      ruleVerdicts: status.result?.ruleVerdicts
    });
    const file = status.result?.outputFile;
    const rawAlerts = file ? parseSecurityCsv(file, MAX_SESSION_ALERTS) : [];
    return res.send({
      ok: true,
      sessionId,
      file: fileName(file),
      ...alertsPayload(rawAlerts),
      ruleVerdicts: status.result?.ruleVerdicts || [],
      queued: true,
      jobId
    });
  }
  if (status.status === 'failed') {
    console.error('[SECURITY] Job failed:', jobId, status.failedReason);
    sessionManager.updateSession('attacks', sessionId, { isRunning: false, error: status.failedReason });
    return res.status(500).send(status.failedReason || 'Rule-based detection failed');
  }
  return res.status(408).send('Request timeout: Rule-based detection took too long');
}

router.post('/rule-based/offline', async (req, res) => {
  try {
    // Anonymous visitors run on a sample only (see accessPolicy) with the default options, so
    // one shared, cached result per sample answers every anonymous request
    const shared = !!req.isAnonymous;
    const body = shared ? { pcapFile: (req.body || {}).pcapFile } : (req.body || {});
    const { pcapFile, filePath, verbose = false, useQueue } = body;
    const userId = shared ? null : req.userId;
    const ownerId = shared ? null : req.userId;
    const opts = parseSecurityOptions(body);
    if (opts.error) return res.status(400).send(opts.error);
    const { excludeRules, cores } = opts;
    let inputPath = null;
    if (filePath) {
      // Online capture slices: admin-only, since it can point anywhere under the pcap folder
      if (!req.isAdmin) return res.status(403).send('Admin access required for filePath');
      inputPath = resolveInside(PCAP_PATH, String(filePath));
      if (!inputPath) return res.status(400).send('Invalid filePath');
    }
    if (!inputPath && pcapFile) {
      // Use unified resolver: checks user uploads -> samples -> legacy PCAP_PATH
      inputPath = resolvePcapPath(pcapFile, userId);
    }
    if (!inputPath) return res.status(400).send('Missing pcapFile or filePath');
    if (!fs.existsSync(inputPath)) return res.status(404).send(`PCAP not found: ${pcapFile || path.basename(inputPath)}`);

    // Generate unique session ID for this offline detection
    const sessionId = `security_offline_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    // Queue-based approach is ENABLED BY DEFAULT (always for shared anonymous runs)
    const shouldUseQueue = shared || (useQueue !== undefined ? useQueue : true);
    
    if (shouldUseQueue) {
      // Anonymous visitors: return the shared result of this sample, or wait for its running job
      if (shared) {
        const cached = getShared('rules', pcapFile);
        if (cached && cached.outputFile && fs.existsSync(cached.outputFile)) {
          if (!sessionManager.getSession('attacks', cached.sessionId)) {
            sessionManager.createSession('attacks', cached.sessionId, 'offline', {
              ownerId: null, pcapFile, outputDir: path.dirname(cached.outputFile), outputFile: cached.outputFile,
              ruleVerdicts: cached.ruleVerdicts || [], isRunning: false,
            });
          }
          const rawAlerts = parseSecurityCsv(cached.outputFile, MAX_SESSION_ALERTS);
          return res.send({
            ok: true, sessionId: cached.sessionId, file: fileName(cached.outputFile),
            ...alertsPayload(rawAlerts), ruleVerdicts: cached.ruleVerdicts || [], cached: true,
          });
        }
        const running = sharedRuleRuns.get(pcapFile);
        if (running) return sendRuleJobResult(res, running.sessionId, running.jobId, await waitForRuleJob(running.jobId));
      }

      console.log('[SECURITY][rule-based][offline] Using queue-based processing for session:', sessionId);
      
      // Queue the job
      const result = await queueRuleBasedDetection({
        ownerId,
        pcapFile,
        filePath: inputPath,
        sessionId,
        verbose,
        excludeRules,
        cores,
        priority: 5
      });
      
      const jobId = result.jobId;
      console.log('[SECURITY] Job queued:', jobId, 'Waiting for completion...');
      
      // Create session in session manager
      sessionManager.createSession('attacks', sessionId, 'offline', {
        ownerId,
        pcapFile,
        filePath: inputPath,
        outputDir: null, // Will be set by worker
        outputFile: null,
        excludeRules,
        cores,
        queued: true,
        jobId: jobId
      });

      if (shared) sharedRuleRuns.set(pcapFile, { sessionId, jobId });
      const status = await waitForRuleJob(jobId);
      if (shared) {
        sharedRuleRuns.delete(pcapFile);
        if (status.status === 'completed' && status.result?.outputFile) {
          setShared('rules', pcapFile, {
            sessionId, outputFile: status.result.outputFile, ruleVerdicts: status.result.ruleVerdicts || [],
          });
        }
      }
      return sendRuleJobResult(res, sessionId, jobId, status);
    }
    
    // OLD: Direct processing (blocking) - only if useQueue=false
    console.log('[SECURITY][rule-based][offline] Using direct processing (blocking) for session:', sessionId);
    
    const outDir = path.join(SECURITY_OUT_DIR, `offline-${sessionId}`);
    ensureDir(outDir);
    // mmt_security cannot inspect TCP/UDP in LINUX_SLL captures: convert them to Ethernet first
    const pcap = await ensureEthernetPcap(inputPath, outDir, '[SECURITY][pcap-preprocess]');
    const bin = resolveSecurityBin();

    const args = [];
    args.push('-t', pcap.path);
    if (verbose) args.push('-v');
    if (excludeRules) args.push('-x', String(excludeRules));
    if (cores) args.push('-c', String(cores));
    args.push('-f', `${outDir}/`);

    console.log('[SECURITY][rule-based][offline] Executing:', formatCommand(bin, args));

    // Create session in session manager
    sessionManager.createSession('attacks', sessionId, 'offline', {
      ownerId,
      pcapFile,
      filePath: inputPath,
      outputDir: outDir,
      outputFile: null,
      excludeRules,
      cores,
    });

    execFile(bin, args, { cwd: ruleManager.WORKSPACE, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      cleanupConvertedPcap(pcap);
      if (error) {
        console.error('mmt_security offline error:', stderr || error.message);
        sessionManager.updateSession('attacks', sessionId, {
          isRunning: false,
          error: stderr || error.message
        });
        return res.status(500).send(stderr || error.message);
      }
      const file = findLatestSecurityCsv(outDir);
      const payload = alertsPayload(parseSecurityCsv(file, MAX_SESSION_ALERTS));
      const ruleVerdicts = parseRuleVerdictsFromText(`${stdout}\n${stderr}`);
      
      sessionManager.updateSession('attacks', sessionId, {
        isRunning: false,
        outputFile: file,
        ruleVerdicts,
        alertCount: payload.count
      });
      
      res.send({ 
        ok: true, 
        sessionId, 
        file: fileName(file), 
        ...payload, 
        ruleVerdicts 
      });
    });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to run offline rule-based detection');
  }
});

module.exports = router;