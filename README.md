# Montimage AI Platform (MAIP)
MAIP enables security operators to protect network infrastructures using rule-based detection and advanced machine learning models to detect and respond to network threats and anomalies in (near) real time. It also provides capabilities for performing adversarial attacks and mechanisms to assess the robustness and accountability of AI models. By integrating widely used Explainable AI (XAI) techniques, such as SHAP and LIME, as well as Large Language Models (LLMs), the tool helps security operators better understand alerts, identify malicious traffic flows, and receive recommended mitigation actions.

## Features
- **Rule-based detection** with [mmt-security](https://github.com/Montimage/mmt-security) 1.2.19, offline (pcap) or online (live interface). The 106 rule XMLs in `src/server/mmt-rules/xml` are compiled at server startup. Alerts are grouped by signature (rule, category, source, destination) with counts and targets.
- **Security rules management**: browse rules and their XML, select which rules run. Admins can add, edit and remove custom rules.
- **Deep packet inspection** and **network topology** views from [mmt-probe](https://github.com/Montimage/mmt-probe) / mmt-dpi.
- **ML anomaly detection**: feature extraction, model building, prediction and retraining (TensorFlow SAE-CNN).
- **XAI** (SHAP, LIME), **adversarial attacks**, and **accountability / resilience metrics** for the models.
- **AI assistant** (OpenAI, admins only) to explain flows and XAI results.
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

`node scripts/check-queue-status.js` prints the state of the job queues.

