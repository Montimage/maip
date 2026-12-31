#!/bin/sh
# Create the agent's self-signed TLS certificate once (kept in the data volume, so MAIP's pin stays valid)
set -e
TLS_DIR="${AGENT_WORK_DIR:-/var/lib/maip-agent}/tls"
if [ ! -f "$TLS_DIR/cert.pem" ]; then
  mkdir -p "$TLS_DIR" && chmod 700 "$TLS_DIR"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -keyout "$TLS_DIR/key.pem" -out "$TLS_DIR/cert.pem" -subj "/CN=maip-edge-agent" >/dev/null 2>&1
  chmod 600 "$TLS_DIR/key.pem"
fi
exec node /opt/maip-agent/server.js
