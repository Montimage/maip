/**
 * Edge monitoring (admins only, see middleware/accessPolicy.js): register edge devices,
 * set up the MAIP agent on them over SSH, run live captures there and pull the results
 * into MAIP's reports.
 *
 *   GET    /api/edges                                  list edges and their sessions
 *   POST   /api/edges                                  register an edge
 *   DELETE /api/edges/:id                              forget an edge (stops its captures)
 *   POST   /api/edges/:id/provision                    set up / update the agent (SSH credentials)
 *   POST   /api/edges/:id/uninstall                    remove the agent (SSH credentials)
 *   GET    /api/edges/:id/status                       agent versions, capture capability, interfaces
 *   POST   /api/edges/:id/sync                         push MAIP's rules and mmt-probe config
 *   POST   /api/edges/:id/sessions                     start a capture
 *   DELETE /api/edges/:id/sessions/:sessionId          stop a capture
 *   GET    /api/edges/:id/sessions/:sessionId/alerts   rule-based alerts of a capture
 *   POST   /api/edges/:id/sessions/:sessionId/analyse  anomaly prediction on a capture ({ modelId });
 *                                                      progress shows on the session (analysis)
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const registry = require('../edge/registry');
const agent = require('../edge/agentClient');
const provisioner = require('../edge/provisioner');
const puller = require('../edge/puller');
const analysis = require('../edge/analysis');
const ruleManager = require('../utils/ruleManager');
const { readSessionAlerts, alertsPayload } = require('../utils/securityAlerts');
const { setOwner } = require('../utils/ownership');
const { MMT_PROBE_CONFIG_PATH } = require('../constants');

const router = express.Router();
const MAX_HISTORY = 50;

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  const status = e.status >= 400 && e.status < 600 ? e.status : 500;
  if (status === 500) console.error('[edges]', e);
  res.status(status).json({ error: status === 500 ? 'edge operation failed' : e.message });
});

function edgeOr404(req, res) {
  const edge = registry.get(req.params.id);
  if (!edge) res.status(404).json({ error: 'edge not found' });
  return edge;
}

function sessionOr404(edge, req, res) {
  const s = (edge.sessions || []).find((x) => x.sessionId === req.params.sessionId);
  if (!s) res.status(404).json({ error: 'session not found' });
  return s;
}

/** Push MAIP's rule XMLs and mmt-probe config so the edge reports like the server. */
async function syncAssets(edge) {
  const dir = ruleManager.XML_DIR;
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.xml')).map((name) => ({ name, xml: fs.readFileSync(path.join(dir, name), 'utf8') }))
    : [];
  const rules = await agent.syncRules(edge, files);
  await agent.syncProbeConfig(edge, fs.readFileSync(MMT_PROBE_CONFIG_PATH, 'utf8'));
  return { rules };
}

/** End the edge's running captures: last pull, then mark them stopped (stopAgent: also stop the tools first). */
async function closeSessions(edge, { stopAgent }) {
  for (const s of edge.sessions || []) {
    if (s.stoppedAt) continue;
    if (stopAgent) await agent.stop(edge, s.sessionId).catch(() => {});
    await puller.stop(edge.id, s);
    if (stopAgent) await agent.stop(edge, s.sessionId, true).catch(() => {});
    registry.update(edge.id, (e) => {
      const x = (e.sessions || []).find((y) => y.sessionId === s.sessionId);
      if (x) x.stoppedAt = Date.now();
    });
  }
}

const withPullStatus = (edge) => ({
  ...edge,
  sessions: (edge.sessions || []).map((s) => ({ ...s, ...puller.status(s.sessionId) })),
});

router.get('/', (req, res) => {
  res.json({ edges: registry.list().map(withPullStatus) });
});

router.post('/', wrap(async (req, res) => {
  const { name, host, sshUser, sshPort, agentPort, hostKey } = req.body || {};
  res.status(201).json({ edge: registry.add({ name, host, sshUser, sshPort, agentPort, hostKey }) });
}));

router.delete('/:id', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  await closeSessions(edge, { stopAgent: true });
  registry.remove(edge.id);
  res.json({ ok: true });
}));

router.post('/:id/provision', wrap(async (req, res) => {
  if (!edgeOr404(req, res)) return;
  const result = await provisioner.provision(req.params.id, req.body || {});
  const edge = registry.get(req.params.id);
  // The agent runs on the edge; now check MAIP can reach it through the network
  // (retry for a few seconds: a restarted agent may not be listening yet)
  const reach = async (tries = 10) => {
    try {
      return await agent.info(edge);
    } catch (e) {
      if (tries <= 1) throw e;
      await new Promise((ok) => setTimeout(ok, 1500));
      return reach(tries - 1);
    }
  };
  try {
    const info = await reach();
    registry.update(edge.id, (e) => { e.versions = info.versions; });
    result.sync = await syncAssets(edge);
    result.reachable = true;
  } catch (e) {
    result.reachable = false;
    result.warning = `The agent runs, but MAIP cannot reach it on ${edge.host}:${edge.agentPort} (${e.message}). Open this port to the MAIP server.`;
  }
  // Replacing the container ended the captures that were running: pull what they wrote
  await closeSessions(registry.get(edge.id), { stopAgent: false });
  res.json({ ok: true, ...result, edge: registry.publicView(registry.get(edge.id)) });
}));

router.post('/:id/uninstall', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  provisioner.checkCredentials(req.body || {}); // before ending captures, not after
  await closeSessions(edge, { stopAgent: true });
  const result = await provisioner.uninstall(req.params.id, req.body || {});
  res.json({ ok: true, ...result, edge: registry.publicView(registry.get(req.params.id)) });
}));

router.get('/:id/status', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  const [info, { sessions }] = await Promise.all([agent.info(edge), agent.sessions(edge)]);
  registry.update(edge.id, (e) => { e.versions = info.versions; });
  res.json({ ...info, sessions });
}));

router.post('/:id/sync', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  res.json({ ok: true, ...(await syncAssets(edge)) });
}));

router.post('/:id/sessions', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  const { iface, engine = 'both' } = req.body || {};
  const sessionId = crypto.randomBytes(6).toString('hex');
  const reportId = `report-edge-${edge.name.replace(/[^\w-]+/g, '-')}-${sessionId}`;
  await agent.start(edge, { sessionId, iface, engine });
  const session = { sessionId, reportId, iface, engine, startedAt: Date.now(), stoppedAt: null, startedBy: req.userId };
  registry.update(edge.id, (e) => {
    e.sessions = [session, ...(e.sessions || [])].slice(0, MAX_HISTORY);
  });
  setOwner('report', reportId, req.userId);
  puller.start(edge.id, session);
  res.status(201).json({ session });
}));

router.delete('/:id/sessions/:sessionId', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  const session = sessionOr404(edge, req, res);
  if (!session) return;
  await agent.stop(edge, session.sessionId); // returns once the tools have written their last files
  await puller.stop(edge.id, session);
  await agent.stop(edge, session.sessionId, true).catch(() => {});
  registry.update(edge.id, (e) => {
    const s = e.sessions.find((x) => x.sessionId === session.sessionId);
    if (s) s.stoppedAt = Date.now();
  });
  res.json({ ok: true, reportId: session.reportId });
}));

router.get('/:id/sessions/:sessionId/alerts', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  const session = sessionOr404(edge, req, res);
  if (!session) return;
  const raw = req.query.raw === 'true';
  const alerts = readSessionAlerts(path.join(puller.reportDir(session.reportId), 'security'));
  res.json({ ok: true, reportId: session.reportId, ...alertsPayload(alerts, raw, 500) });
}));

router.post('/:id/sessions/:sessionId/analyse', wrap(async (req, res) => {
  const edge = edgeOr404(req, res);
  if (!edge) return;
  const session = sessionOr404(edge, req, res);
  if (!session) return;
  res.status(202).json({ ok: true, analysis: analysis.start(edge, session, (req.body || {}).modelId, req.userId) });
}));

module.exports = router;
