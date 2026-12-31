# Montimage AI Platform (MAIP)
MAIP enables security operators to protect network infrastructures using rule-based detection and advanced machine learning models to detect and respond to network threats and anomalies in (near) real time. It also provides capabilities for performing adversarial attacks and mechanisms to assess the robustness and accountability of AI models. By integrating widely used Explainable AI (XAI) techniques, such as SHAP and LIME, as well as Large Language Models (LLMs), the tool helps security operators better understand alerts, identify malicious traffic flows, and receive recommended mitigation actions.

## Features
- **Rule-based detection** with [mmt-security](https://github.com/Montimage/mmt-security) 1.2.19, offline (pcap) or online (live interface). The 106 rule XMLs in `src/server/mmt-rules/xml` are compiled at server startup. Alerts are grouped by signature (rule, category, source, destination) with counts and targets.
- **Security rules management**: browse rules and their XML, select which rules run. Admins can add, edit and remove custom rules.
- **Deep packet inspection** and **network topology** views from [mmt-probe](https://github.com/Montimage/mmt-probe) / mmt-dpi.
- **ML anomaly detection**: feature extraction, model building, prediction and retraining (TensorFlow SAE-CNN).
- **XAI** (SHAP, LIME), **adversarial attacks**, and **accountability / resilience metrics** for the models.
- **AI assistant** (OpenAI, admins only) to explain flows and XAI results.
- **Edge monitoring** (admins only): set up the MAIP agent on remote devices over SSH, capture their traffic and pull the results into reports (see below).
- Long-running jobs run in Bull queues backed by Redis. Linux cooked (SLL) captures are converted to Ethernet automatically.

## Installation
### Docker
```bash
git clone https://github.com/Montimage/maip.git
cd maip
cp env.example .env   # all settings, with defaults and comments
docker compose build
docker compose up -d
```
The client is on http://localhost:3000, the API on http://localhost:31057 and the API docs (Swagger) on http://localhost:31057/api-docs.
For HTTPS on a public server, either set `COMPOSE_PROFILES=caddy` and `MAIP_DOMAIN` (Caddy gets the certificate), or put your own reverse proxy in front of the client and API ports.

### Local development
Requirements: Node.js 24, Redis, Python 3.10 and the MMT packages in `src/server/mmt-packages` (mmt-dpi, mmt-probe, mmt-security), plus `tcpreplay` (for `tcprewrite`) and `tcpdump`.
```bash
sudo dpkg -i src/server/mmt-packages/*.deb
python3.10 -m venv venv && . venv/bin/activate
pip install -r src/server/deep-learning/requirements.txt

cp env.example .env   # set PYTHON_CMD=$PWD/venv/bin/python3
npm install
npm run dev           # server with auto-reload on :31057 (npm start for production)

cd src/client
npm install
npm start             # client dev server on :3000
```

`node src/server/scripts/check-queue-status.js` prints the state of the job queues.

## Edge monitoring
Admins can monitor remote devices from the **Edge Monitoring** page (or the `/api/edges` endpoints, documented in Swagger):
1. **Register** the device: address, SSH user and port, agent port (default 8443) and, ideally, its SSH host key fingerprint (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the device).
2. **Set up the agent** with the SSH password or a private key. MAIP installs `docker.io` if Docker is missing (apt-based systems), builds the agent image on the device from `src/edge-agent/` and the MMT packages, starts it, then sends its rules and mmt-probe config.
3. **Capture** on one of the device's interfaces: mmt-probe features, mmt-security alerts, or both. Every 5 seconds MAIP pulls the CSV files into a new report `report-edge-<name>-<id>`, which works in Deep Packet Inspection and Anomaly Prediction like any other report. Alerts appear on the page.

Requirements on the device: Linux with an SSH server, Docker (or apt to install it), and an SSH user in the `docker` group or allowed to use sudo. The agent port must be reachable from the MAIP server; allow only the MAIP server's address on it.

Security:
- SSH credentials are sent with each setup or uninstall request and never stored or logged.
- The SSH host key is checked on every connection (the fingerprint given at registration, otherwise the one seen at the first setup).
- The agent only speaks HTTPS. Its self-signed certificate is pinned by MAIP at setup, and every request needs a random token that changes with each setup. The token is stored in `src/server/data/edges.json` (mode 600) and never returned by the API.
- An edge's address can't be edited (register it again instead), so the token can't be redirected to another machine.
- On the device, the agent runs as an unprivileged user. Only the two capture binaries have raw-socket capabilities, and remote commands are built from fixed values, never from user input.

The MMT tools process packets once their capture buffer fills, so on a nearly idle interface results can take a while to appear. `src/server/scripts/edge-e2e.sh` runs the whole flow against a throwaway SSH container (it is also run in CI).
