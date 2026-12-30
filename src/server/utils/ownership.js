/**
 * Who created which report / prediction, so users only see their own results.
 *
 * Items without a recorded owner (e.g. the demo reports shipped in the repo) are visible
 * to everyone. Items created by a user are visible to that user and to admins.
 * With AUTH_MODE=none every request is the same "anonymous" admin, so nothing changes.
 */
const fs = require('fs');
const path = require('path');

const STORE = process.env.OWNERSHIP_FILE || path.join(__dirname, '..', 'data', 'ownership.json');
let owners = {};
try {
  owners = JSON.parse(fs.readFileSync(STORE, 'utf8')) || {};
} catch (e) {
  owners = {};
}

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(STORE), { recursive: true });
      const tmp = `${STORE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(owners));
      fs.renameSync(tmp, STORE);
    } catch (e) {
      console.error('[ownership] Failed to save:', e.message);
    }
  }, 500);
}

const key = (kind, id) => `${kind}:${id}`;

/** Record the owner of a new item (no-op without a user id). */
function setOwner(kind, id, userId) {
  if (!id || !userId) return;
  owners[key(kind, String(id))] = userId;
  save();
}

function getOwner(kind, id) {
  return owners[key(kind, String(id))] || null;
}

/** True when the requester may read this item. */
function canAccess(req, kind, id) {
  if (req.isAdmin) return true;
  const owner = getOwner(kind, id);
  return !owner || owner === req.userId;
}

/** Keep only the items the requester may see. */
function filterAccessible(req, kind, ids, idOf = (x) => x) {
  if (req.isAdmin) return ids;
  return ids.filter((x) => canAccess(req, kind, idOf(x)));
}

/** True when a session (sessionManager entry or job data) belongs to the requester. */
function ownsSession(req, session) {
  if (req.isAdmin) return true;
  if (!session) return false;
  return !session.ownerId || session.ownerId === req.userId;
}

/**
 * Job status safe to return: drops the job's input data and, for non-admins,
 * any absolute server paths in the worker result.
 */
function publicJobStatus(req, status) {
  const { data, ...pub } = status || {};
  if (!req.isAdmin && pub.result && typeof pub.result === 'object') {
    pub.result = Object.fromEntries(Object.entries(pub.result)
      .filter(([, v]) => !(typeof v === 'string' && path.isAbsolute(v))));
  }
  return pub;
}

module.exports = { setOwner, getOwner, canAccess, filterAccessible, ownsSession, publicJobStatus };
