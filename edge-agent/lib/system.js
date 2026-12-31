// What the edge can do: MMT versions, capture capabilities and network interfaces.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { SECURITY_BIN } = require('./config');

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  } catch (e) {
    return null;
  }
}

function versions() {
  const out = {};
  for (const pkg of ['mmt-dpi', 'mmt-probe', 'mmt-security']) {
    out[pkg] = run('dpkg-query', ['-W', '-f=${Version}', pkg]);
  }
  return out;
}

/** True when both capture binaries carry the raw-socket capability. */
function captureCapable() {
  const real = (bin) => { try { return fs.realpathSync(bin); } catch (e) { return null; } };
  const caps = [run('which', ['mmt-probe']), SECURITY_BIN].filter(Boolean).map(real).filter(Boolean)
    .map((bin) => run('getcap', [bin]) || '');
  return caps.length === 2 && caps.every((c) => /cap_net_raw/.test(c));
}

function interfaces() {
  try {
    return fs.readdirSync('/sys/class/net').sort().map((name) => {
      let state = 'unknown';
      try { state = fs.readFileSync(`/sys/class/net/${name}/operstate`, 'utf8').trim(); } catch (e) { /* ignore */ }
      return { name, state };
    });
  } catch (e) {
    return [];
  }
}

module.exports = { versions, captureCapable, interfaces };
