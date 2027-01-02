/** Pure helpers of the Predict page (flows, statistics, PCAP -> report cache). */

/** Strict IPv4 (each octet 0-255). */
export function isValidIPv4(ip) {
  if (typeof ip !== 'string') return false;
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  return m.slice(1).every((o) => {
    const n = Number(o);
    return n >= 0 && n <= 255 && String(n) === String(Number(o));
  });
}

/** [src, dst] from a Python list string "['10.0.0.1', '10.0.0.2']" (the `ip` column of predictions). */
const ipPair = (text) => {
  if (!text || typeof text !== 'string') return [null, null];
  const m = text.match(/\['([^']+)',\s*'([^']+)'\]/);
  return m ? [m[1], m[2]] : [null, null];
};

/** IPs, session, port and rates of a flow row of attacks.csv. */
export function computeFlowDetails(record) {
  const keyList = Object.keys(record).filter((k) => k !== 'key');
  let [srcIp, dstIp] = ipPair(record['ip.pkts_per_flow'] || record.ip);

  if (!srcIp || !dstIp) {
    const findKey = (patterns) => keyList.find((k) => patterns.some((p) => p.test(k)));
    const srcKey = findKey([/src.*ip/i, /source.*ip/i, /^ip[_-]?src$/i, /^src[_-]?ip$/i, /(src|source).*addr/i, /^saddr$/i]);
    const dstKey = findKey([/dst.*ip/i, /dest.*ip/i, /destination.*ip/i, /^ip[_-]?dst$/i, /^dst[_-]?ip$/i, /(dst|dest|destination).*addr/i, /^daddr$/i]);
    const combinedIpKey = (!srcKey && !dstKey) ? findKey([/^ip$/i, /ip.*pair/i, /ip.*addr/i, /address/i]) : null;
    if (srcKey && !srcIp) srcIp = record[srcKey];
    if (dstKey && !dstIp) dstIp = record[dstKey];
    if (combinedIpKey && (!srcIp || !dstIp)) {
      const ipv4s = String(record[combinedIpKey] || '').match(/(?:\d{1,3}\.){3}\d{1,3}/g) || [];
      if (!srcIp) srcIp = ipv4s[0] || null;
      if (!dstIp) dstIp = ipv4s[1] || null;
    }
  }

  return {
    srcIp,
    dstIp,
    sessionId: record['ip.session_id'] || record.session_id || null,
    dport: record.dport_g ?? record.dport_le ?? record.dport ?? null,
    pktsRate: record.pkts_rate ?? null,
    byteRate: record.byte_rate ?? null,
  };
}

/** {normal, malicious, total} from stats.csv ("0,1,2" header, then one row). */
export function parseStats(statsCsv) {
  const lines = String(statsCsv || '').trim().split('\n');
  const values = (lines[1] || '').split(',');
  const normal = parseInt(values[0], 10) || 0;
  const malicious = parseInt(values[1], 10) || 0;
  const total = parseInt(values[2], 10) || (normal + malicious);
  return { normal, malicious, total };
}

const topOf = (counts) => Object.entries(counts)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 10)
  .map(([ip, count]) => ({ name: ip, value: count }));

let lastRows = null;
let lastTop = [];
/** Top 10 source IPs of the malicious flows (destinations if no source is known); memoized on the rows array. */
export function topSourceIPs(rows) {
  if (rows === lastRows) return lastTop;
  const src = {};
  const dst = {};
  (rows || []).forEach((row) => {
    const [s, d] = ipPair(row['ip.pkts_per_flow'] || row.ip);
    if (isValidIPv4(s)) src[s] = (src[s] || 0) + 1;
    if (isValidIPv4(d)) dst[d] = (dst[d] || 0) + 1;
  });
  const top = topOf(src);
  lastRows = rows;
  lastTop = top.length > 0 ? top : topOf(dst);
  return lastTop;
}

// PCAP file -> report id of its analysis, kept in localStorage to avoid analysing it again
const CACHE_KEY = 'pcapToReport';
const readCache = () => {
  try {
    const map = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    return (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
  } catch (e) {
    return {};
  }
};
export const getCachedReport = (pcapName) => readCache()[pcapName] || null;
export const setCachedReport = (pcapName, reportId) => {
  try {
    const map = readCache();
    if (reportId) map[pcapName] = reportId; else delete map[pcapName];
    localStorage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch (e) { /* storage full or disabled */ }
};
