#!/bin/bash
# End-to-end test of edge monitoring against a throwaway "edge": an sshd container that uses
# this machine's Docker daemon, so the agent it sets up runs on this machine (host network).
#   usage: src/server/scripts/edge-e2e.sh <MAIP base URL> <address MAIP uses to reach this machine> <interface> [HTTP target]
#   e.g.   src/server/scripts/edge-e2e.sh http://localhost:31057 127.0.0.1 enp0s3
# The test traffic (HTTP requests that trigger rules, then volume) goes to the HTTP target, a plain-HTTP
# MAIP server whose traffic crosses <interface> (CI: the server container over its Docker bridge).
# Without it, public sites are used and <interface> must carry internet traffic.
# Needs a MAIP server without Clerk keys (every request is admin), Docker, curl and python3.
set -euo pipefail
BASE=${1:?MAIP base URL}; EDGE_HOST=${2:?edge address}; IFACE=${3:?interface}; TARGET=${4:-}
SIM=maip-edge-sim-e2e; PORT=2222; PW="e2e-$RANDOM-$RANDOM"
J='Content-Type: application/json'
api() { curl -fsSk "$@"; }
field() { python3 -c "import sys,json; d=json.load(sys.stdin)
for k in sys.argv[1:]: d = d[k]
print(d)" "$@"; }
cleanup() {
  [ -n "${ID:-}" ] && api -X POST -H "$J" -d "{\"password\":\"$PW\"}" "$BASE/api/edges/$ID/uninstall" >/dev/null 2>&1 || true
  [ -n "${ID:-}" ] && api -X DELETE "$BASE/api/edges/$ID" >/dev/null 2>&1 || true
  docker rm -f "$SIM" >/dev/null 2>&1 || true
  docker image rm "$SIM" >/dev/null 2>&1 || true
}
trap cleanup EXIT

GID=$(stat -c %g /var/run/docker.sock)
docker build -q -t "$SIM" - >/dev/null <<EOF
FROM alpine:latest
RUN apk add --no-cache openssh docker-cli && ssh-keygen -A && \
    (addgroup -g $GID hostdocker 2>/dev/null || true) && adduser -D edge && \
    addgroup edge "\$(getent group $GID | cut -d: -f1)" && echo "edge:$PW" | chpasswd && \
    sed -i 's/^#*PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config
CMD ["/usr/sbin/sshd", "-D", "-e"]
EOF
docker run -d --name "$SIM" -p "$PORT:22" -v /var/run/docker.sock:/var/run/docker.sock "$SIM" >/dev/null
sleep 2
HOSTKEY=$(docker exec "$SIM" ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $2}')

echo "== register (expected host key $HOSTKEY)"
ID=$(api -X POST -H "$J" -d "{\"name\":\"e2e-$RANDOM\",\"host\":\"$EDGE_HOST\",\"sshUser\":\"edge\",\"sshPort\":$PORT,\"hostKey\":\"$HOSTKEY\"}" "$BASE/api/edges" | field edge id)

echo "== wrong password is refused"
! api -X POST -H "$J" -d '{"password":"wrong"}' "$BASE/api/edges/$ID/provision" >/dev/null 2>&1

echo "== set up the agent over SSH"
api -m 1800 -X POST -H "$J" -d "{\"password\":\"$PW\"}" "$BASE/api/edges/$ID/provision" > /tmp/edge-e2e-provision.json
python3 - <<'EOF'
import json; d = json.load(open('/tmp/edge-e2e-provision.json'))
print({k: d.get(k) for k in ('steps', 'reachable', 'sync', 'warning')})
assert d['reachable'] and d['sync']['rules']['compiled'] > 100, d
EOF
api "$BASE/api/edges/$ID/status" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['versions']); assert d['captureCapable'], d"
# The token, SSH password and agent certificate never come back from the API
! api "$BASE/api/edges" | grep -q -e "$PW" -e 'BEGIN CERTIFICATE' -e '"token"'

echo "== capture on $IFACE, with traffic that triggers HTTP rules"
SID=$(api -X POST -H "$J" -d "{\"iface\":\"$IFACE\",\"engine\":\"both\"}" "$BASE/api/edges/$ID/sessions" | field session sessionId)
sleep 10 # mmt_security loads its rules first
# MMT tools process packets once their capture buffer fills: add volume on a quiet interface
if [ -n "$TARGET" ]; then
  for i in $(seq 1 30); do curl -s -o /dev/null -m 3 -A "Nikto/2.1.6" "$TARGET/admin/$i" || true; done
  for i in $(seq 1 10); do curl -s -o /dev/null -m 30 "$TARGET/docs/swagger-ui-bundle.js" || true; done
else
  for i in $(seq 1 30); do curl -s -o /dev/null -m 3 -A "Nikto/2.1.6" "http://neverssl.com/admin/$i" || true; done
  curl -s -o /dev/null -m 60 http://ipv4.download.thinkbroadband.com/10MB.zip || curl -s -o /dev/null -m 60 http://speedtest.tele2.net/10MB.zip || true
fi
sleep 8
api -X DELETE "$BASE/api/edges/$ID/sessions/$SID" > /tmp/edge-e2e-stop.json
REPORT=$(field reportId < /tmp/edge-e2e-stop.json)

echo "== results in report $REPORT"
api "$BASE/api/reports/$REPORT" | python3 -c "import sys,json; f=json.load(sys.stdin)['csvFiles']; print(len(f), 'mmt-probe files'); assert f"
api "$BASE/api/edges/$ID/sessions/$SID/alerts" | python3 -c "
import sys,json; d=json.load(sys.stdin); print(d['total'], 'alerts:', sorted({a['code'] for a in d['alerts']}))
assert d['total'] > 0, d"
echo "== edge monitoring end-to-end test passed"
