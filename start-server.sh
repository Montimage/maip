#!/bin/bash
# Start the MAIP API server. Used by the Docker image; also works on a local install.
set -e
cd "$(dirname "$0")"

mkdir -p src/server/deep-learning/{attacks,models,trainings,predictions,xai} src/server/mmt/outputs

# Live capture without sudo: give the capture binaries the network capabilities
SETCAP="setcap"
[ "$(id -u)" -ne 0 ] && SETCAP="sudo -n setcap"
for bin in /opt/mmt/security/bin/mmt_security /opt/mmt/probe/bin/probe "$(command -v tcpdump || true)"; do
    if [ -n "$bin" ] && [ -f "$bin" ]; then
        $SETCAP cap_net_raw,cap_net_admin+eip "$bin" 2>/dev/null || echo "Could not set capabilities on $bin (live capture may need USE_SUDO=true)"
    fi
done

export NODE_ENV=${NODE_ENV:-production}
exec npm start
