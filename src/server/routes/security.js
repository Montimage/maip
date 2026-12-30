const express = require('express');
const router = express.Router();
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const { USE_SUDO } = process.env;

const { PCAP_PATH } = require('../constants');
const { identifyUser, requireAdmin } = require('../middleware/userAuth');
const ruleManager = require('../utils/ruleManager');

// Compile rule XMLs in the background at startup
ruleManager.bootstrap().catch((e) => console.error('[ruleManager] bootstrap error:', e.message));
const { resolvePcapPath } = require('../utils/pcapResolver');
const { resolveInside } = require('../utils/safePath');
const { ensureEthernetPcap, cleanupConvertedPcap } = require('../utils/pcapConverter');
const {
  privileged, formatCommand, runFile,
  isValidIface, normalizeExcludeRules, parseIntInRange,
} = require('../utils/safeExec');
// Output folder for mmt_security CSVs
const SECURITY_OUT_DIR = path.join(__dirname, '../mmt/outputs');
// Import unified session manager
const sessionManager = require('../utils/sessionManager');
// Import queue functions
const { queueRuleBasedDetection, getJobStatus } = require('../queue/job-queue');

// Default to sudo unless explicitly disabled; use non-interactive to avoid blocking
const SUDO_ENABLED = USE_SUDO !== 'false';
const sudoCmd = (bin, args) => privileged(bin, args, SUDO_ENABLED);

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

function resolveSecurityBin() {
  const candidates = [
    '/opt/mmt/security/bin/mmt_security',
    '/opt/mmt/security/bin/mmt-security',
    'mmt_security',
    'mmt-security',
  ];
  for (const p of candidates) {
    try {
      if (p.includes('/') && fs.existsSync(p)) return p;
    } catch (e) {}
  }
  // Fallback to first candidate; spawn will fail and we report error
  return candidates[0];
}

function findLatestSecurityCsv(dir) {
  try {
    if (!dir || !fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir)
      .filter(f => f.endsWith('.csv'))
      .map(f => ({ f, full: path.join(dir, f), st: fs.statSync(path.join(dir, f)) }))
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    return files.length > 0 ? files[0].full : null;
  } catch (e) {
    return null;
  }
}

function parseSecurityCsvLine(line) {
  // Example line:
  // 10,0,"",1758916808,56,"detected","attack","Probable SYN flooding attack (Half TCP handshake without TCP RST)",{"event_1":{...}}
  // We'll parse basic CSV fields until JSON blob, then parse JSON.
  if (!line || !line.trim()) return null;
  // Split by commas but preserve JSON at the end; do a naive split by first 8 commas
  const parts = [];
  let current = '';
  let inQuotes = false;
  let commas = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes && commas < 8) {
      parts.push(current);
      current = '';
      commas++;
    } else {
      current += ch;
    }
  }
  parts.push(current);

  if (parts.length < 9) return null;
  const [sev, unknown0, emptyQ, ts, code, status, category, desc, jsonStr] = parts;
  let details = null;
  try { details = JSON.parse(jsonStr); } catch (e) { details = null; }

  // Try to derive src/dst from details
  const attrs = [];
  function scanAttrs(obj) {
    try {
      const events = Object.values(obj || {});
      for (const ev of events) {
        const kv = ev && ev.attributes;
        if (Array.isArray(kv)) {
          for (const [k, v] of kv) {
            attrs.push({ k: String(k), v });
          }
        }
      }
    } catch (e) {}
  }
  if (details) scanAttrs(details);
  const attrMap = new Map(attrs.map(x => [x.k, x.v]));
  const srcIp = attrMap.get('ip.src') || null;
  const dstIp = attrMap.get('ip.dst') || null;
  // Distinguishing target for HTTP/app rules (probed path or response code)
  const target = attrMap.get('http.uri') || attrMap.get('http.response') || null;

  return {
    probeId: Number(sev),
    timestamp: Number(ts),
    code: Number(code),
    status: (status || '').replace(/"/g, ''),
    category: (category || '').replace(/"/g, ''),
    description: (desc || '').replace(/"/g, ''),
    srcIp,
    dstIp,
    target,
    raw: line,
    details,
  };
}

function parseSecurityCsv(filePath, limit = 500) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return [];
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/).filter(Boolean);
    const out = [];
    for (const line of lines.slice(-limit)) {
      const obj = parseSecurityCsvLine(line);
      if (obj) out.push(obj);
    }
    return out;
  } catch (e) {
    return [];
  }
}

function parseRuleVerdictsFromText(text) {
  try {
    const map = new Map();
    String(text || '')
      .split(/\r?\n/)
      .forEach((line) => {
        const m = line.match(/-\s*rule\s+(\d+)\s+generated\s+(\d+)\s+verdicts/i);
        if (m) {
          const rule = Number(m[1]);
          const verdicts = Number(m[2]);
          map.set(rule, verdicts);
        }
      });
    return Array.from(map.entries()).map(([rule, verdicts]) => ({ rule, verdicts }));
  } catch {
    return [];
  }
}

const TARGET_CAP = 20; // max distinct targets listed per aggregated alert
const MAX_SESSION_ALERTS = 200000; // safety cap on raw alerts read per session

/**
 * Aggregate raw alerts into one entry per signature: (code, category, srcIp, dstIp).
 * The target (path / response code) is not part of the key, otherwise scans and
 * brute force would explode into thousands of rows; each entry instead carries
 * count, firstSeen/lastSeen and a capped list of distinct targets.
 */
function aggregateAlerts(list) {
  const groups = new Map();
  for (const a of list || []) {
    if (!a) continue;
    const key = [
      typeof a.code !== 'undefined' ? String(a.code) : '',
      String(a.category || '').trim().toLowerCase(),
      String(a.srcIp || '').trim().toLowerCase(),
      String(a.dstIp || '').trim().toLowerCase(),
    ].join('|');
    let g = groups.get(key);
    if (!g) {
      // Seed from the first alert (keeps a representative raw/details sample)
      g = {
        probeId: a.probeId, code: a.code, status: a.status, category: a.category,
        description: a.description, srcIp: a.srcIp, dstIp: a.dstIp,
        timestamp: a.timestamp, count: 0, firstSeen: a.timestamp, lastSeen: a.timestamp,
        targets: [], distinctTargets: 0, raw: a.raw, details: a.details,
        seenTargets: new Set(),
      };
      groups.set(key, g);
    }
    g.count += 1;
    if (Number.isFinite(a.timestamp)) {
      if (!Number.isFinite(g.firstSeen) || a.timestamp < g.firstSeen) g.firstSeen = a.timestamp;
      if (!Number.isFinite(g.lastSeen) || a.timestamp > g.lastSeen) g.lastSeen = a.timestamp;
    }
    if (a.target && !g.seenTargets.has(a.target)) {
      g.seenTargets.add(a.target);
      if (g.targets.length < TARGET_CAP) g.targets.push(a.target);
    }
  }
  return [...groups.values()].map(({ seenTargets, ...g }) => ({ ...g, distinctTargets: seenTargets.size }));
}

/** Raw alerts from every CSV in a session dir (oldest first), or from a single file. */
function readSessionAlerts(outputDir, file, limit = MAX_SESSION_ALERTS) {
  let files = [];
  if (outputDir && fs.existsSync(outputDir)) {
    files = fs.readdirSync(outputDir)
      .filter((f) => f.endsWith('.csv'))
      .map((f) => ({ full: path.join(outputDir, f), mtime: fs.statSync(path.join(outputDir, f)).mtimeMs }))
      .sort((a, b) => a.mtime - b.mtime)
      .map((x) => x.full);
  }
  if (files.length === 0 && file) files = [file];
  // Newest files first so the cap keeps the most recent alerts; no spread (large arrays)
  let all = [];
  for (const f of files.reverse()) {
    all = parseSecurityCsv(f, MAX_SESSION_ALERTS).concat(all);
    if (all.length >= limit) break;
  }
  return all.slice(-limit);
}

/** Response payload: aggregated signatures by default, individual alerts when raw. */
function alertsPayload(rawAlerts, raw = false, rawLimit = 500) {
  const alerts = raw ? rawAlerts.slice(-rawLimit) : aggregateAlerts(rawAlerts);
  return { count: alerts.length, total: rawAlerts.length, aggregated: !raw, alerts };
}

router.get('/rule-based/status', async (req, res) => {
  try {
    const { sessionId, ownerToken } = req.query;
    const isAdmin = req.isAdmin || false;
    
    if (sessionId) {
      // Get specific session status
      const session = sessionManager.getSession('attacks', sessionId);
      if (!session) {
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
    
    // Legacy: return global secState (for backward compatibility)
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
      if (!session) {
        return res.status(404).json({ error: 'Session not found', sessionId });
      }
      file = session.outputFile || findLatestSecurityCsv(session.outputDir);
      outputDir = session.outputDir;
    } else {
      // Legacy: use global secState
      file = secState.outputFile || findLatestSecurityCsv(secState.outputDir);
      outputDir = secState.outputDir;
    }
    
    // Covers every rotated CSV of the session. ?raw=true returns individual alerts.
    const raw = req.query.raw === 'true';
    const rawAlerts = readSessionAlerts(outputDir, file);
    if (rawAlerts.length === 0) return res.send({ ok: true, count: 0, total: 0, aggregated: !raw, alerts: [] });
    res.send({ ok: true, file, ...alertsPayload(rawAlerts, raw, limit) });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to read alerts');
  }
});

// ------------------------------
// Rule catalog and management
// ------------------------------

// Rule editing is off unless ENABLE_RULE_EDITING=true (and the caller is an admin)
function requireRuleEditing(req, res, next) {
  if (!ruleManager.isEditingEnabled()) return res.status(403).send('Rule editing is disabled on this server');
  return requireAdmin(req, res, next);
}

// List available rules (catalog for the selection table)
router.get('/rule-based/rules', async (req, res) => {
  try {
    const refresh = req.query.refresh === 'true';
    res.json({ ok: true, editingEnabled: ruleManager.isEditingEnabled(), rules: await ruleManager.listRules({ refresh }) });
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
router.post('/rule-based/rules', requireRuleEditing, async (req, res) => {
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
router.put('/rule-based/rules/:id', requireRuleEditing, async (req, res) => {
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
router.delete('/rule-based/rules/:id', requireRuleEditing, async (req, res) => {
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

    // If sudo is enabled, verify non-interactive sudo works; otherwise return guidance
    if (SUDO_ENABLED) {
      try {
        await runFile('sudo', ['-n', '-v']);
      } catch (e) {
        return res.status(403).send(
          'sudo is configured but requires a password. Either set USE_SUDO=false and grant capabilities to mmt_security (setcap cap_net_raw,cap_net_admin+eip), or configure sudoers NOPASSWD for the binary.'
        );
      }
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

    const [runCmd, runArgs] = sudoCmd(bin, args);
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
      execFile(...sudoCmd('pkill', ['-f', 'mmt_security']), (err) => {
        if (err) execFile(...sudoCmd('pkill', ['-f', 'mmt-security']), () => {});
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

router.post('/rule-based/offline', async (req, res) => {
  try {
    const { pcapFile, filePath, verbose = false, useQueue } = req.body || {};
    const userId = req.userId;
    const opts = parseSecurityOptions(req.body || {});
    if (opts.error) return res.status(400).send(opts.error);
    const { excludeRules, cores } = opts;
    let inputPath = null;
    if (filePath) {
      // Only files under the pcap directory (e.g. online capture slices)
      inputPath = resolveInside(PCAP_PATH, String(filePath));
      if (!inputPath) return res.status(400).send('Invalid filePath');
    }
    if (!inputPath && pcapFile) {
      // Use unified resolver: checks user uploads -> samples -> legacy PCAP_PATH
      inputPath = resolvePcapPath(pcapFile, userId);
    }
    if (!inputPath) return res.status(400).send('Missing pcapFile or filePath');
    if (!fs.existsSync(inputPath)) return res.status(404).send(`PCAP not found: ${inputPath}`);

    // Generate unique session ID for this offline detection
    const sessionId = `security_offline_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    // Queue-based approach is ENABLED BY DEFAULT
    const useQueueDefault = process.env.USE_QUEUE_BY_DEFAULT !== 'false';
    const shouldUseQueue = useQueue !== undefined ? useQueue : useQueueDefault;
    
    if (shouldUseQueue) {
      console.log('[SECURITY][rule-based][offline] Using queue-based processing for session:', sessionId);
      
      // Queue the job
      const result = await queueRuleBasedDetection({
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
        pcapFile,
        filePath: inputPath,
        outputDir: null, // Will be set by worker
        outputFile: null,
        excludeRules,
        cores,
        queued: true,
        jobId: jobId
      });
      
      // Poll for job completion
      const maxWaitTime = 5 * 60 * 1000; // 5 minutes max
      const pollInterval = 2000; // 2 seconds
      const startTime = Date.now();
      
      while (Date.now() - startTime < maxWaitTime) {
        const status = await getJobStatus(jobId, 'rule-based-detection');
        
        if (status.status === 'completed') {
          console.log('[SECURITY] Job completed:', jobId);
          
          // Update session with results
          sessionManager.updateSession('attacks', sessionId, {
            isRunning: false,
            outputDir: status.result?.outputDir,
            outputFile: status.result?.outputFile,
            ruleVerdicts: status.result?.ruleVerdicts
          });
          
          // Parse and return alerts
          const file = status.result?.outputFile;
          const rawAlerts = file ? parseSecurityCsv(file, MAX_SESSION_ALERTS) : [];
          
          return res.send({ 
            ok: true, 
            sessionId, 
            file, 
            ...alertsPayload(rawAlerts), 
            ruleVerdicts: status.result?.ruleVerdicts || [],
            queued: true,
            jobId: jobId
          });
        } else if (status.status === 'failed') {
          console.error('[SECURITY] Job failed:', jobId, status.failedReason);
          sessionManager.updateSession('attacks', sessionId, {
            isRunning: false,
            error: status.failedReason
          });
          return res.status(500).send(status.failedReason || 'Rule-based detection failed');
        }
        
        // Still processing, wait and check again
        await new Promise(resolve => setTimeout(resolve, pollInterval));
      }
      
      // Timeout
      return res.status(408).send('Request timeout: Rule-based detection took too long');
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
        file, 
        ...payload, 
        ruleVerdicts 
      });
    });
  } catch (e) {
    res.status(500).send(e.message || 'Failed to run offline rule-based detection');
  }
});

module.exports = router;