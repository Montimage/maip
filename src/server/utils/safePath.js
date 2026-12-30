/**
 * Helpers to keep user-supplied names and paths inside server directories.
 */
const path = require('path');

const UNSAFE_NAME = /[\/\\\0]|^\.\.?$/;

/** True if `name` is a single, non-empty path segment (no separators, no `..`). */
const isSafeName = (name) => typeof name === 'string' && name.length > 0 && name.length <= 255 && !UNSAFE_NAME.test(name);

/** Returns `name` if safe, otherwise throws an error with status 400. */
const safeName = (name, label = 'name') => {
  if (!isSafeName(name)) {
    const err = new Error(`Invalid ${label}`);
    err.status = 400;
    throw err;
  }
  return name;
};

/** Resolves `target` and returns it only if it lies inside `baseDir`, otherwise null. */
const resolveInside = (baseDir, target) => {
  if (typeof target !== 'string' || !target || target.includes('\0')) return null;
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, target);
  return resolved === base || resolved.startsWith(base + path.sep) ? resolved : null;
};

// Body fields that must be plain file/dir names, never paths.
const NAME_FIELDS = [
  'modelId', 'newModelId', 'reportId', 'reportFileName', 'pcapFile', 'fileName',
  'datasetId', 'buildId', 'retrainId', 'sessionId', 'outputSessionId',
  'trainingDataset', 'testingDataset',
];

/**
 * Express middleware: rejects requests whose decoded URL path segments or
 * well-known body name fields contain separators, `..` or NUL bytes.
 */
const rejectUnsafePaths = (req, res, next) => {
  const segments = req.path.split('/').slice(1);
  for (const raw of segments) {
    let seg;
    try {
      seg = decodeURIComponent(raw);
    } catch (e) {
      return res.status(400).json({ error: 'Malformed URL' });
    }
    if (seg === '..' || /[\/\\\0]/.test(seg)) {
      return res.status(400).json({ error: 'Invalid path parameter' });
    }
  }
  for (const src of [req.body, req.query]) {
    if (!src || typeof src !== 'object') continue;
    for (const field of NAME_FIELDS) {
      const v = src[field];
      if (v !== undefined && v !== null && v !== '' && !isSafeName(String(v))) {
        return res.status(400).json({ error: `Invalid ${field}` });
      }
    }
  }
  next();
};

module.exports = {
  isSafeName,
  safeName,
  resolveInside,
  rejectUnsafePaths,
};
