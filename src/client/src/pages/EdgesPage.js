import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Button, Form, Input, InputNumber, Modal, Popconfirm, Radio, Select, Space, Table, Tag,
  Tooltip, Typography,
} from 'antd';
import {
  CloudServerOutlined, PlusOutlined, ReloadOutlined, SafetyCertificateOutlined,
} from '@ant-design/icons';
import PageLayout from '../components/PageLayout';
import { SERVER_URL } from '../constants';
import { apiError } from '../api';
import { EmptyState, ModelSelect, Panel, SectionTitle, StatusTag } from '../components/ui';
import notify from '../utils/notify';
import { isAbort, pollUntil } from '../utils/jobs';

const { Text, Paragraph } = Typography;
const API = `${SERVER_URL}/api/edges`;

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const fail = (title) => (e) => notify.error(e, title);
const when = (ms) => (ms ? new Date(ms).toLocaleString() : '-');
const POLL_MS = 5000;
// Auto-refresh stops after this long (e.g. an analysis stuck in "preparing"); Resume restarts it
const MAX_FOLLOW_MS = 30 * 60 * 1000;
const ANALYSING = ['preparing', 'predicting'];
/** Short form of an SSH host key fingerprint ("SHA256:abcdef..." -> "abcdef123456…"). */
const shortKey = (k) => {
  const body = String(k || '').replace(/^SHA256:/i, '');
  return body.length > 12 ? `${body.slice(0, 12)}…` : body;
};

/** Runs `fn` with a per-key busy flag (button loading states). */
function useBusy() {
  const [busy, setBusy] = useState({});
  const run = useCallback(async (key, fn) => {
    setBusy((b) => ({ ...b, [key]: true }));
    try {
      return await fn();
    } finally {
      setBusy((b) => { const next = { ...b }; delete next[key]; return next; });
    }
  }, []);
  return [busy, run];
}

function AddEdgeModal({ open, onClose, onAdded }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const submit = async (values) => {
    setSaving(true);
    try {
      await api('', { method: 'POST', body: values });
      form.resetFields();
      onAdded();
      onClose();
    } catch (e) {
      fail('Could not register the edge')(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="Register an edge device" open={open} onCancel={onClose} onOk={() => form.submit()} okText="Register" confirmLoading={saving} destroyOnClose>
      <Form form={form} layout="vertical" onFinish={submit} initialValues={{ sshPort: 22, agentPort: 8443 }}>
        <Form.Item name="name" label="Name" rules={[{ required: true, message: 'Give the edge a name' }]}>
          <Input placeholder="gateway-paris" maxLength={64} />
        </Form.Item>
        <Form.Item name="host" label="IP address or host name" rules={[{ required: true }]}>
          <Input placeholder="192.168.1.20" />
        </Form.Item>
        <Space size="large">
          <Form.Item name="sshUser" label="SSH user" rules={[{ required: true }]}><Input placeholder="ubuntu" /></Form.Item>
          <Form.Item name="sshPort" label="SSH port"><InputNumber min={1} max={65535} /></Form.Item>
          <Form.Item name="agentPort" label="Agent port" tooltip="The agent listens on this port; open it to the MAIP server only">
            <InputNumber min={1} max={65535} />
          </Form.Item>
        </Space>
        <Form.Item
          name="hostKey"
          label="SSH host key fingerprint (recommended)"
          tooltip="Run on the edge: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub. Without it, the key seen at the first setup is trusted and checked afterwards."
        >
          <Input placeholder="SHA256:..." />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** SSH credentials for one setup or uninstall call. They are sent once and never stored. */
function CredentialsModal({ target, onClose, onDone }) {
  const [form] = Form.useForm();
  const [method, setMethod] = useState('password');
  const [running, setRunning] = useState(false);
  if (!target) return null;
  const { edge, action } = target;
  const submit = async (values) => {
    setRunning(true);
    try {
      const body = { sudoPassword: values.sudoPassword };
      if (method === 'password') body.password = values.password;
      else Object.assign(body, { privateKey: values.privateKey, passphrase: values.passphrase });
      const r = await api(`/${edge.id}/${action}`, { method: 'POST', body });
      form.resetFields();
      onClose();
      onDone();
      if (action === 'provision') {
        Modal[r.reachable ? 'success' : 'warning']({
          title: r.reachable ? `Agent ready on ${edge.name}` : `Agent started on ${edge.name}, but not reachable`,
          width: 640,
          content: (
            <>
              {r.warning && <Alert type="warning" showIcon message={r.warning} style={{ marginBottom: 12 }} />}
              <Paragraph>Steps: {(r.steps || []).join(', ')}.</Paragraph>
              {r.sync && <Paragraph>Rules compiled on the edge: {r.sync.rules.compiled} ({r.sync.rules.failed} failed).</Paragraph>}
              <Paragraph>SSH host key: <Text code copyable>{r.hostKey}</Text></Paragraph>
              <Paragraph>Agent certificate (pinned): <Text code style={{ fontSize: 11 }}>{r.agentFingerprint}</Text></Paragraph>
            </>
          ),
        });
      } else {
        notify.success(`Agent removed from ${edge.name}`);
      }
    } catch (e) {
      fail(action === 'provision' ? 'Setup failed' : 'Uninstall failed')(e);
    } finally {
      setRunning(false);
    }
  };
  return (
    <Modal
      title={`${action === 'provision' ? 'Set up the agent on' : 'Remove the agent from'} ${edge.name} (${edge.sshUser}@${edge.host})`}
      open
      onCancel={running ? undefined : onClose}
      onOk={() => form.submit()}
      okText={action === 'provision' ? 'Set up' : 'Remove agent'}
      okButtonProps={{ danger: action !== 'provision' }}
      confirmLoading={running}
      maskClosable={false}
      closable={!running}
      destroyOnClose
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="Credentials are used for this operation only and are never stored."
        description={edge.hostKey
          ? <>The SSH host key must match <Text code>{edge.hostKey}</Text>.</>
          : 'No host key is recorded yet: the key seen now will be trusted and checked on later connections.'}
      />
      <Form form={form} layout="vertical" onFinish={submit} autoComplete="off">
        <Radio.Group value={method} onChange={(e) => setMethod(e.target.value)} style={{ marginBottom: 16 }}>
          <Radio.Button value="password">Password</Radio.Button>
          <Radio.Button value="key">Private key</Radio.Button>
        </Radio.Group>
        {method === 'password' ? (
          <Form.Item name="password" label="SSH password" rules={[{ required: true }]}>
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        ) : (
          <>
            <Form.Item name="privateKey" label="Private key" rules={[{ required: true }]}>
              <Input.TextArea rows={5} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" style={{ fontFamily: 'monospace', fontSize: 12 }} />
            </Form.Item>
            <Form.Item name="passphrase" label="Key passphrase (if any)"><Input.Password autoComplete="new-password" /></Form.Item>
          </>
        )}
        <Form.Item
          name="sudoPassword"
          label="sudo password (optional)"
          tooltip="Only needed if the SSH user is not in the docker group and has no passwordless sudo. Defaults to the SSH password."
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {running && action === 'provision' && (
          <Alert type="warning" showIcon message="Building the agent on the edge: the first setup can take several minutes." />
        )}
      </Form>
    </Modal>
  );
}

function AlertsModal({ target, onClose }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!target) return;
    setData(null);
    api(`/${target.edge.id}/sessions/${target.session.sessionId}/alerts`)
      .then(setData)
      .catch((e) => { setData({ alerts: [] }); fail('Could not load the alerts')(e); });
  }, [target]);
  if (!target) return null;
  const columns = [
    { title: 'Rule', dataIndex: 'code', width: 70 },
    { title: 'Description', dataIndex: 'description' },
    { title: 'Source', dataIndex: 'srcIp', width: 140 },
    { title: 'Destination', dataIndex: 'dstIp', width: 140 },
    { title: 'Count', dataIndex: 'count', width: 80 },
    { title: 'Last seen', dataIndex: 'lastSeen', width: 180, render: (t) => (t ? new Date(t * 1000).toLocaleString() : '-') },
  ];
  return (
    <Modal title={`Rule-based alerts: ${target.session.reportId}`} open onCancel={onClose} footer={null} width={1000}>
      <Table
        size="small"
        rowKey={(a, i) => `${a.code}-${a.srcIp}-${a.dstIp}-${i}`}
        loading={!data}
        dataSource={data && Array.isArray(data.alerts) ? data.alerts : []}
        columns={columns}
        pagination={{ pageSize: 10 }}
        locale={{ emptyText: 'No alerts yet. During a capture, alerts arrive a few seconds after they are detected.' }}
      />
    </Modal>
  );
}

/** Pick a model and start an anomaly prediction on everything the capture pulled so far. */
function AnalyseModal({ target, onClose, onStarted }) {
  const [models, setModels] = useState([]);
  const [modelId, setModelId] = useState();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!target) return;
    fetch(`${SERVER_URL}/api/models`)
      .then(async (r) => { if (!r.ok) throw await apiError(r); return r.json(); })
      .then((d) => setModels(Array.isArray(d && d.models) ? d.models : []))
      .catch(fail('Could not load the models'));
  }, [target]);
  if (!target) return null;

  const start = async () => {
    setBusy(true);
    try {
      await api(`/${target.edge.id}/sessions/${target.session.sessionId}/analyse`, { method: 'POST', body: { modelId } });
      notify.info('Analysis started', `Predicting with ${modelId}. The result shows in the Anomalies column.`);
      onStarted();
      onClose();
    } catch (e) {
      fail('Could not start the analysis')(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Analyse capture ${target.session.reportId}`}
      open
      onCancel={onClose}
      onOk={start}
      okText="Analyse"
      okButtonProps={{ disabled: !modelId, loading: busy }}
    >
      <Paragraph type="secondary">
        Runs anomaly prediction on the traffic pulled so far
        {target.session.stoppedAt ? '' : ' (the capture is still running: analyse again later for newer traffic)'}.
      </Paragraph>
      <ModelSelect models={models} value={modelId} onChange={setModelId} />
    </Modal>
  );
}

/** Result of the last analysis of a capture. */
function AnalysisStatus({ analysis }) {
  if (!analysis) return <Text type="secondary">-</Text>;
  const { status, modelId, anomalies, flows, error, finishedAt } = analysis;
  if (status === 'preparing' || status === 'predicting') return <StatusTag status="running">Analysing</StatusTag>;
  if (status === 'failed') {
    return <Tooltip title={error}><StatusTag status="error">Analysis failed</StatusTag></Tooltip>;
  }
  return (
    <Tooltip title={`${modelId}, ${when(finishedAt)}`}>
      <Tag color={anomalies > 0 ? 'error' : 'success'} style={{ margin: 0 }}>
        {anomalies} {anomalies === 1 ? 'anomaly' : 'anomalies'} / {flows} flows
      </Tag>
    </Tooltip>
  );
}

/** Interfaces, capture form and sessions of one edge (expanded row). */
function EdgeDetail({ edge, onChanged, onAlerts, onAnalyse }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [iface, setIface] = useState();
  const [engine, setEngine] = useState('both');
  const [busy, setBusy] = useState(false);
  const [stopping, runStop] = useBusy();

  const load = useCallback(() => {
    if (!edge.agentPinned) return;
    setError(null);
    api(`/${edge.id}/status`).then((s) => {
      const interfaces = Array.isArray(s && s.interfaces) ? s.interfaces : [];
      setStatus({ ...s, interfaces, versions: (s && s.versions) || {} });
      setIface((cur) => cur || (interfaces.find((i) => i.state === 'up' && !/^(lo|docker|br-|veth)/.test(i.name)) || {}).name);
    }).catch((e) => setError(e.message));
  }, [edge.id, edge.agentPinned]);
  useEffect(() => { load(); }, [load]);

  const start = async () => {
    setBusy(true);
    try {
      await api(`/${edge.id}/sessions`, { method: 'POST', body: { iface, engine } });
      onChanged();
    } catch (e) {
      fail('Could not start the capture')(e);
    } finally {
      setBusy(false);
    }
  };
  const stop = (s) => runStop(s.sessionId, () => api(`/${edge.id}/sessions/${s.sessionId}`, { method: 'DELETE' })
    .then((r) => { notify.success('Capture stopped', `Files are in report ${r.reportId}.`); onChanged(); })
    .catch(fail('Could not stop the capture')));

  if (!edge.agentPinned) return <Text type="secondary">Set up the agent to capture on this edge.</Text>;
  const sessionColumns = [
    { title: 'Started', dataIndex: 'startedAt', render: when, width: 170 },
    { title: 'Interface', dataIndex: 'iface', width: 90 },
    { title: 'Engine', dataIndex: 'engine', width: 90, render: (e) => ({ probe: 'Features', security: 'Rules', both: 'Both' }[e]) },
    {
      title: 'Status',
      width: 200,
      render: (_, s) => (s.stoppedAt
        ? <Tooltip title={`Stopped ${when(s.stoppedAt)}`}><StatusTag status="stopped">Stopped</StatusTag></Tooltip>
        : <Space><StatusTag status="capturing" />{s.files || 0} files pulled{s.lastError && <Tooltip title={s.lastError}><StatusTag status="error">pull error</StatusTag></Tooltip>}</Space>),
    },
    {
      title: 'Report',
      dataIndex: 'reportId',
      render: (r) => <Tooltip title="Open it in Deep Packet Inspection or Anomaly Prediction (offline)"><Text copyable style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{r}</Text></Tooltip>,
    },
    { title: 'Anomalies', render: (_, s) => <AnalysisStatus analysis={s.analysis} /> },
    {
      title: 'Actions',
      render: (_, s) => (
        <Space>
          {s.engine !== 'probe' && <Button size="small" onClick={() => onAlerts({ edge, session: s })}>Alerts</Button>}
          {s.engine !== 'security' && (
            <Button
              size="small"
              disabled={ANALYSING.includes(s.analysis && s.analysis.status)}
              onClick={() => onAnalyse({ edge, session: s })}
            >
              Analyse
            </Button>
          )}
          {!s.stoppedAt && (
            <Popconfirm title="Stop this capture?" onConfirm={() => stop(s)}>
              <Button size="small" danger loading={!!stopping[s.sessionId]} data-testid="edge-capture-stop">Stop</Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      {error && <Alert type="error" showIcon message={`Agent unreachable: ${error}`} action={<Button size="small" onClick={load}>Retry</Button>} />}
      {status && !status.captureCapable && <Alert type="warning" showIcon message="The agent cannot capture packets (missing capabilities)." />}
      <Space wrap>
        <Select
          style={{ width: 220 }}
          placeholder="Interface"
          value={iface}
          onChange={setIface}
          loading={!status && !error}
          options={(status ? status.interfaces : []).map((i) => ({ value: i.name, label: `${i.name} (${i.state})` }))}
        />
        <Select
          style={{ width: 260 }}
          value={engine}
          onChange={setEngine}
          options={[
            { value: 'both', label: 'Features and rule-based alerts' },
            { value: 'probe', label: 'Features only (mmt-probe)' },
            { value: 'security', label: 'Rule-based alerts only (mmt-security)' },
          ]}
        />
        <Button type="primary" onClick={start} loading={busy} disabled={!iface} data-testid="edge-capture-start">Start capture</Button>
        <Button icon={<ReloadOutlined />} onClick={load}>Refresh</Button>
        {status && <Text type="secondary">MMT: probe {status.versions['mmt-probe'] || '?'}, security {status.versions['mmt-security'] || '?'}, dpi {status.versions['mmt-dpi'] || '?'}</Text>}
      </Space>
      <Table size="small" rowKey="sessionId" dataSource={edge.sessions || []} columns={sessionColumns} scroll={{ x: 'max-content' }} pagination={{ pageSize: 5, hideOnSinglePage: true }} />
    </Space>
  );
}

export default function EdgesPage() {
  const [edges, setEdges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [credentials, setCredentials] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [analyse, setAnalyse] = useState(null);
  const [busy, runBusy] = useBusy();
  const [followPaused, setFollowPaused] = useState(false);
  const [followRun, setFollowRun] = useState(0); // bumped by Resume

  // silent: background refresh, errors only in the console (no notification every 5 s)
  const load = useCallback(({ silent = false } = {}) => api('')
    .then((r) => setEdges(Array.isArray(r.edges) ? r.edges : []))
    .catch((e) => (silent ? console.warn('[edges] refresh failed:', e.message) : fail('Could not load the edges')(e)))
    .finally(() => setLoading(false)), []);
  const reload = useCallback(() => load(), [load]);
  useEffect(() => { load(); }, [load]);
  // Follow running captures and analyses: every 5 s while the tab is visible, for at most MAX_FOLLOW_MS
  const active = edges.some((e) => (e.sessions || []).some((s) => !s.stoppedAt
    || ANALYSING.includes(s.analysis && s.analysis.status)));
  useEffect(() => {
    if (!active) return undefined;
    const ctl = new AbortController();
    setFollowPaused(false);
    let first = true; // the list was just loaded
    pollUntil(async () => {
      if (!first) await load({ silent: true });
      first = false;
      return false;
    }, { intervalMs: POLL_MS, maxIntervalMs: POLL_MS, backoff: 1, timeoutMs: MAX_FOLLOW_MS, signal: ctl.signal })
      .catch((e) => { if (!isAbort(e)) setFollowPaused(true); });
    return () => ctl.abort();
  }, [active, load, followRun]);

  const sync = (edge) => runBusy(`sync-${edge.id}`, () => api(`/${edge.id}/sync`, { method: 'POST' })
    .then((r) => {
      const rules = (r && r.rules) || {};
      notify.success(`Rules sent to ${edge.name}`, `${rules.compiled ?? 0} compiled, ${rules.failed ?? 0} failed.`);
    })
    .catch(fail('Could not sync the rules')));
  const remove = (edge) => runBusy(`remove-${edge.id}`, () => api(`/${edge.id}`, { method: 'DELETE' })
    .then(reload)
    .catch(fail('Could not remove the edge')));

  const columns = [
    { title: 'Name', dataIndex: 'name', render: (n) => <Space><CloudServerOutlined />{n}</Space> },
    { title: 'SSH', render: (_, e) => <Text code style={{ whiteSpace: 'nowrap' }}>{`${e.sshUser}@${e.host}:${e.sshPort}`}</Text> },
    { title: 'Agent', render: (_, e) => (e.agentPinned ? <StatusTag status="ready">Ready (port {e.agentPort})</StatusTag> : <Tag>Not set up</Tag>) },
    {
      title: 'SSH host key',
      dataIndex: 'hostKey',
      render: (k) => (k
        ? <Tooltip title={k}><Text copyable={{ text: String(k) }} style={{ fontSize: 12, whiteSpace: 'nowrap' }}><SafetyCertificateOutlined /> {shortKey(k)}</Text></Tooltip>
        : <Text type="secondary">recorded at first setup</Text>),
    },
    { title: 'Set up', dataIndex: 'provisionedAt', render: when },
    {
      title: 'Actions',
      render: (_, e) => (
        <Space wrap>
          <Button size="small" type={e.agentPinned ? 'default' : 'primary'} onClick={() => setCredentials({ edge: e, action: 'provision' })}>
            {e.agentPinned ? 'Update agent' : 'Set up agent'}
          </Button>
          {e.agentPinned && <Button size="small" loading={!!busy[`sync-${e.id}`]} onClick={() => sync(e)}>Sync rules</Button>}
          {e.agentPinned && <Button size="small" onClick={() => setCredentials({ edge: e, action: 'uninstall' })}>Uninstall</Button>}
          <Popconfirm title="Forget this edge?" description="Running captures are stopped. The agent stays on the edge unless you uninstall it first." onConfirm={() => remove(e)}>
            <Button size="small" danger loading={!!busy[`remove-${e.id}`]} data-testid={`edge-remove-${e.name}`}>Remove</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const capturing = edges.filter((e) => (e.sessions || []).some((s) => !s.stoppedAt)).length;
  const empty = !loading && edges.length === 0;

  return (
    <PageLayout
      pageTitle="Edge Monitoring"
      pageSubTitle="Capture traffic on remote devices and analyse it in MAIP"
      pageHelp="Register a device reachable over SSH, then set up the MAIP agent on it (Docker is installed if needed). Captures run on the device and their CSV files are pulled into a new report every 5 seconds, ready for Deep Packet Inspection, Anomaly Prediction and rule-based alerts. Analyse runs a model on a capture and shows how many flows look anomalous. The agent port must be reachable from this server. On a nearly idle interface, results can take a while to appear."
    >
      <SectionTitle>Devices</SectionTitle>
      <Panel
        title={empty ? undefined : `${edges.length} device${edges.length === 1 ? '' : 's'}`}
        description={empty ? undefined : `${capturing} capturing`}
        extra={empty ? undefined : [
          <Button key="add" type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)} data-testid="edges-register">Register edge</Button>,
          <Button key="refresh" icon={<ReloadOutlined />} onClick={reload} data-testid="edges-refresh">Refresh</Button>,
        ]}
      >
        {empty ? (
          <EmptyState
            description="No edge devices yet"
            action={<Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)} data-testid="edges-register">Register your first edge</Button>}
          />
        ) : (
          <>
          {followPaused && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message="Auto-refresh paused after 30 minutes."
              action={<Button size="small" onClick={() => setFollowRun((n) => n + 1)}>Resume</Button>}
            />
          )}
          <Table
            data-testid="edges-table"
            rowKey="id"
            loading={loading}
            dataSource={edges}
            columns={columns}
            pagination={false}
            expandable={{ expandedRowRender: (e) => <EdgeDetail edge={e} onChanged={reload} onAlerts={setAlerts} onAnalyse={setAnalyse} />, rowExpandable: () => true }}
          />
          </>
        )}
      </Panel>
      <AddEdgeModal open={adding} onClose={() => setAdding(false)} onAdded={reload} />
      {/* Keyed per target: each edge / capture starts with a fresh form and state */}
      {credentials && (
        <CredentialsModal key={`${credentials.edge.id}-${credentials.action}`} target={credentials} onClose={() => setCredentials(null)} onDone={reload} />
      )}
      {alerts && <AlertsModal key={`${alerts.edge.id}-${alerts.session.sessionId}`} target={alerts} onClose={() => setAlerts(null)} />}
      {analyse && (
        <AnalyseModal key={`${analyse.edge.id}-${analyse.session.sessionId}`} target={analyse} onClose={() => setAnalyse(null)} onStarted={reload} />
      )}
    </PageLayout>
  );
}
