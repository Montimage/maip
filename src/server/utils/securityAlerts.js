// mmt_security helpers: binary lookup, CSV alert parsing and aggregation
const fs = require('fs');
const path = require('path');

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

module.exports = {
  MAX_SESSION_ALERTS,
  resolveSecurityBin,
  findLatestSecurityCsv,
  parseSecurityCsvLine,
  parseSecurityCsv,
  parseRuleVerdictsFromText,
  aggregateAlerts,
  readSessionAlerts,
  alertsPayload,
};
