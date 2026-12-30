# Montimage AI Platform (MAIP)
MAIP enables security operators to protect network infrastructures using rule-based detection and advanced machine learning models to detect and respond to network threats and anomalies in (near) real time. It also provides capabilities for performing adversarial attacks and mechanisms to assess the robustness and accountability of AI models. By integrating widely used Explainable AI (XAI) techniques, such as SHAP and LIME, as well as Large Language Models (LLMs), the tool helps security operators better understand alerts, identify malicious traffic flows, and receive recommended mitigation actions.

## Features
- **Rule-based detection** with [mmt-security](https://github.com/Montimage/mmt-security) 1.2.19, offline (pcap) or online (live interface). The 106 rule XMLs in `src/server/mmt-rules/xml` are compiled at server startup. Alerts are grouped by signature (rule, category, source, destination) with counts and targets.
- **Security rules management**: browse rules and their XML, select which rules run. Admins can add, edit and remove custom rules when `ENABLE_RULE_EDITING=true`.
- **Deep packet inspection** and **network topology** views from [mmt-probe](https://github.com/Montimage/mmt-probe) / mmt-dpi.
- **ML anomaly detection**: feature extraction, model building, prediction and retraining (TensorFlow SAE-CNN).
- **XAI** (SHAP, LIME), **adversarial attacks**, and **accountability / resilience metrics** for the models.
- **AI assistant** (OpenAI or Ollama) to explain flows and XAI results.
- Long-running jobs run in Bull queues backed by Redis. Linux cooked (SLL) captures are converted to Ethernet automatically.

## Installation
### Docker
```bash
git clone https://github.com/Montimage/maip.git
cd maip
cp env.example .env   # adjust if needed, see Configuration
docker compose build
docker compose up -d
```
The client is on http://localhost:3000, the API on http://localhost:31057 and the API docs (Swagger) on http://localhost:31057/api-docs.

### Local development
Requirements: Node.js 22, Redis, Python 3.8 and the MMT packages in `src/server/mmt-packages` (mmt-dpi, mmt-probe, mmt-security), plus `tcpreplay` (for `tcprewrite`) and `tcpdump`.
```bash
sudo dpkg -i src/server/mmt-packages/*.deb
python3.8 -m venv venv && . venv/bin/activate
pip install -r src/server/deep-learning/requirements.txt

cp env.example .env   # defaults work locally
npm install
npm run dev           # server with auto-reload on :31057 (npm start for production)

cd src/client
npm install
npm start             # client dev server on :3000
```

`node scripts/check-queue-status.js` prints the state of the job queues.

## Configuration
Settings are read from `.env`. `env.example` lists the ones you usually set; all others have the defaults below.

| Variable | Default | Description |
| --- | --- | --- |
| `MAIP_DOMAIN` | `localhost` | Domain served by Caddy, which obtains the HTTPS certificate |
| `REACT_APP_API_URL` | `http://localhost:31057` | API URL used by the browser (client build time); its origin is also allowed by CORS |
| `REACT_APP_CLERK_PUBLISHABLE_KEY` | | Clerk key for the client build. Setting it enables sign-in |
| `CLERK_SECRET_KEY` / `CLERK_JWT_KEY` | | Server-side verification of Clerk session tokens (secret key, or PEM public key for offline verification) |
| `REACT_APP_ADMIN_EMAILS`, `REACT_APP_ADMIN_USER_IDS`, `REACT_APP_ADMIN_ORG_ID` | | Who is admin; read by both client and server (emails need `CLERK_SECRET_KEY`) |
| `AUTH_MODE` | auto | Empty: `clerk` if a Clerk key is set, else `none`. `none`: no login, everyone is admin (local installs). `clerk`: verified Clerk sign-in, see [Access control](#access-control) |
| `CLERK_AUTHORIZED_PARTIES` | | Allowed token origins (`azp`), comma separated |
| `SWAGGER_TRY_IT_OUT` | `true` | Allow "Try it out" in the API docs; set `false` on public servers for read-only docs |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | `gpt-4o-mini` | AI assistant via OpenAI |
| `OLLAMA_URL`, `OLLAMA_MODEL` | `http://localhost:11434`, `llama3.1` | AI assistant via Ollama, used when no OpenAI key is set |
| `USER_TOKEN_LIMIT` | `30000` | AI assistant tokens per user |
| `SERVER_HOST` / `SERVER_PORT` | `0.0.0.0` / `31057` | API listen address |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis used by the job queues (`redis://redis:6379` in Docker, set by `docker-compose.yml`) |
| `USE_QUEUE_BY_DEFAULT` | `true` | Run long tasks through the queues |
| `FEATURE_WORKERS`, `PREDICTION_WORKERS`, `RULEBASED_WORKERS`, `XAI_WORKERS`, `ATTACK_WORKERS`, `RETRAIN_WORKERS` | `3`, `2`, `2`, `1`, `1`, `1` | Concurrency per queue (sized for 4 cores) |
| `RATE_LIMIT_API` / `RATE_LIMIT_JOBS` | `3000` / `30` | Requests / analysis jobs and uploads per 15 min per user or IP (admins are not limited) |
| `TRUST_PROXY` | `loopback, linklocal, uniquelocal` | Proxies whose `X-Forwarded-For` is trusted |
| `CORS_ALLOWED_ORIGINS` | | Extra allowed origins, comma separated |
| `MAX_PCAP_SIZE` | `52428800` | Max pcap upload size in bytes (50 MB) |
| `REACT_APP_MAX_PCAP_SIZE_MB` | `50` | Same limit for the client build; keep it in sync with `MAX_PCAP_SIZE` |
| `STRICT_PCAP_VALIDATION` | `false` | Reject uploads containing script/exploit patterns (off because real attack captures contain them) |
| `ENABLE_RULE_EDITING` | `false` | Let admins add, edit and remove custom mmt-security rules |
| `USE_SUDO` | `false` | Run MMT tools with `sudo -n`; needed for live capture when the binaries lack capabilities |
| `PYTHON_CMD` | `python3` | Python interpreter for the ML scripts |

## Access control
With `AUTH_MODE=clerk` the client sends its Clerk session token (`Authorization: Bearer ...`) and the server verifies it; user identity and admin rights are never taken from request headers.

| Who | Can do |
| --- | --- |
| Anonymous visitor | Read-only: browse models, sample pcaps, demo reports and metrics |
| Signed-in user | Upload pcaps; run offline DPI, network analysis, rule-based detection, feature extraction, prediction and XAI. Results are private to the user (and admins) |
| Admin | Everything: adversarial attacks, build/retrain/rename/delete models, live capture on server interfaces, rule editing (`ENABLE_RULE_EDITING`), AI assistant, queue stats, analysing server-side file paths |

The rules are in `src/server/middleware/accessPolicy.js`. Local installs use `AUTH_MODE=none`, where everyone is admin.

