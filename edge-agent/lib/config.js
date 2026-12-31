// Agent settings, all from the environment set by `docker run` on the edge.
const path = require('path');

const WORK_DIR = process.env.AGENT_WORK_DIR || '/var/lib/maip-agent';

module.exports = {
  PORT: Number(process.env.AGENT_PORT) || 8443,
  // Bearer token MAIP sends with every request (required)
  TOKEN: process.env.MAIP_AGENT_TOKEN || '',
  TLS_CERT: process.env.AGENT_TLS_CERT || path.join(WORK_DIR, 'tls', 'cert.pem'),
  TLS_KEY: process.env.AGENT_TLS_KEY || path.join(WORK_DIR, 'tls', 'key.pem'),
  WORK_DIR,
  SESSIONS_DIR: path.join(WORK_DIR, 'sessions'),
  RULES_DIR: path.join(WORK_DIR, 'mmt-rules'),
  // mmt-probe config pushed by MAIP (same report format as the server), else the package default
  SYNCED_PROBE_CONF: path.join(WORK_DIR, 'mmt-probe.conf'),
  DEFAULT_PROBE_CONF: '/opt/mmt/probe/mmt-probe.conf',
  SECURITY_BIN: '/opt/mmt/security/bin/mmt_security',
  COMPILE_BIN: '/opt/mmt/security/bin/compile_rule',
  MAX_SESSIONS: 4,
  MAX_BODY_BYTES: 20 * 1024 * 1024, // rule XMLs and the probe config
};
