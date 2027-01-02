/**
 * Shared analyses of the built-in sample pcaps for anonymous visitors.
 *
 * Anonymous visitors may run DPI / network analysis and offline rule-based detection on the
 * samples (see middleware/accessPolicy.js). Each sample is analysed at most once per kind:
 * later anonymous requests reuse the stored result, so the work stays bounded by the number
 * of samples whatever the traffic. Results have no owner, so every visitor can read them.
 */
const fs = require('fs');
const path = require('path');
const { PCAP_SAMPLES_PATH } = require('../constants');
const { isSafeName } = require('./safePath');

const STORE = process.env.SAMPLE_CACHE_FILE || path.join(__dirname, '..', 'data', 'sample-cache.json');

let cache = {};
try {
  cache = JSON.parse(fs.readFileSync(STORE, 'utf8')) || {};
} catch (e) {
  cache = {};
}

function save() {
  try {
    fs.mkdirSync(path.dirname(STORE), { recursive: true });
    fs.writeFileSync(STORE, JSON.stringify(cache, null, 2));
  } catch (e) {
    console.error('[sampleCache] Cannot save:', e.message);
  }
}

/** True for the name of a file in the samples folder (never an upload or a path). */
function isSamplePcap(name) {
  if (typeof name !== 'string' || !isSafeName(name)) return false;
  try {
    return fs.statSync(path.join(PCAP_SAMPLES_PATH, name)).isFile();
  } catch (e) {
    return false;
  }
}

function getShared(kind, sample) {
  return (cache[kind] && cache[kind][sample]) || null;
}

function setShared(kind, sample, value) {
  cache[kind] = { ...(cache[kind] || {}), [sample]: value };
  save();
}

/**
 * Session ids and output files of the shared results (kept by the retention of old outputs):
 * a value is a session id, or an object with sessionId / outputFile.
 */
function sharedItems() {
  const sessionIds = [];
  const files = [];
  for (const kind of Object.values(cache)) {
    for (const v of Object.values(kind || {})) {
      if (typeof v === 'string') sessionIds.push(v);
      else if (v && typeof v === 'object') {
        if (v.sessionId) sessionIds.push(String(v.sessionId));
        if (v.outputFile) files.push(String(v.outputFile));
      }
    }
  }
  return { sessionIds, files };
}

module.exports = { isSamplePcap, getShared, setShared, sharedItems };
