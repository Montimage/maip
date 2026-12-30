/**
 * Run external commands without a shell, plus validators for user-supplied arguments.
 */
const { execFile } = require('child_process');

const useSudo = () => process.env.USE_SUDO !== 'false';

/** Returns [command, args] prefixed with non-interactive sudo when enabled. */
const privileged = (bin, args = [], sudo = useSudo()) => (sudo ? ['sudo', ['-n', bin, ...args]] : [bin, args]);

/** Human-readable form of a command, for logs only. */
const formatCommand = (cmd, args) => [cmd, ...args].join(' ');

/** execFile wrapped in a promise; rejects with an Error carrying stdout/stderr. */
const runFile = (cmd, args, options = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
    if (error) {
      error.stdout = stdout;
      error.stderr = stderr;
      return reject(error);
    }
    resolve({ stdout, stderr });
  });
});

const isValidIface = (iface) => typeof iface === 'string' && /^[A-Za-z0-9_.:-]{1,32}$/.test(iface);

/** Accepts "1,2, 3" or [1,2,3]; returns normalized "1,2,3", '' when empty, or null when invalid. */
const normalizeExcludeRules = (value) => {
  if (value === undefined || value === null || value === '') return '';
  const s = (Array.isArray(value) ? value.join(',') : String(value)).replace(/\s+/g, '');
  if (!s) return '';
  return /^[0-9,]{1,2048}$/.test(s) ? s : null;
};

/** Integer in [min, max], `undefined` when empty, or null when invalid. */
const parseIntInRange = (value, min, max) => {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

module.exports = {
  useSudo,
  privileged,
  formatCommand,
  runFile,
  isValidIface,
  normalizeExcludeRules,
  parseIntInRange,
};
