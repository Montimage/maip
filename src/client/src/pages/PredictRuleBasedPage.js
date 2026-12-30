import React, { Component } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import LayoutPage from './LayoutPage';
import { Form, Select, Button, Table, Divider, Tooltip, Upload, Spin, message, notification, Dropdown, Menu, Modal, Card, Row, Col, Statistic, Tag, Space, Alert, Typography, Input, Collapse, Popconfirm } from 'antd';
import { UploadOutlined, DeleteOutlined, EditOutlined, PlusOutlined, PlayCircleOutlined, StopOutlined, LockOutlined, FileTextOutlined, CheckCircleOutlined, WarningOutlined, UserOutlined, DatabaseOutlined } from '@ant-design/icons';
import { useUserRole } from '../hooks/useUserRole';
import { Line } from '@ant-design/plots';
import {
  FORM_LAYOUT,
  SERVER_URL,
  MAX_PCAP_SIZE_BYTES,
  MAX_PCAP_SIZE_MB,
} from '../constants';
import { getUserHeaders, fetchWithAuth } from '../utils/fetchWithAuth';
import {
  requestRuleStatus,
  requestRuleAlerts,
  requestRuleOnlineStart,
  requestRuleOnlineStop,
  requestRuleOffline,
  requestRuleList,
  requestRuleXml,
  requestRuleUpload,
  requestRuleUpdate,
  requestRuleDelete,
  requestAssistantExplainFlow,
} from '../api';
import { computeFlowDetails } from '../utils/flowDetails';

class PredictRuleBasedPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      mode: 'offline', // 'online' or 'offline'
      // Online
      interfacesOptions: [],
      iface: null,
      intervalSec: 5,
      onlineRunning: false,
      status: null,
      // Offline
      pcapFiles: [],
      pcapFile: null,
      wasUploaded: false, // Track if current PCAP was uploaded (vs selected from list)
      offlineLoading: false,
      uploadResetKey: 0,
      detectionComplete: false, // Track if detection has been run
      // Fallback per-rule counts (used notably for Offline when verdicts are not available)
      ruleCountsByCode: {},
      // Alerts
      alerts: [],
      polling: false,
      uploading: false,
      // Real-time alert distribution for Online mode
      alertSeries: [], // [{ time: number (ms), count: number }]
      alertSeriesByRule: [], // [{ time: number (ms, 5s bin), rule: string, count: number }]
      // Assistant modal
      assistantModalVisible: false,
      assistantText: '',
      assistantLoading: false,
      assistantTokenInfo: null,
      // Rule selection / management
      rules: [],
      rulesLoading: false,
      ruleEditingEnabled: false, // server flag ENABLE_RULE_EDITING
      enabledRuleIds: [], // checked = run; unchecked rules become -x exclude list
      useRulesInput: '', // include-spec mirror of enabledRuleIds, e.g. "110-117, 56" ('' = all)
      ruleXmlModal: { visible: false, id: null, xml: '', loading: false },
      addRuleModal: { visible: false, filename: '', xml: '', submitting: false },
      editRuleModal: { visible: false, id: null, xml: '', loading: false, submitting: false },
    };
  }

  // Load the rule catalog; enable all rules by default.
  fetchRules = async (refresh = false) => {
    this.setState({ rulesLoading: true });
    try {
      const { rules, editingEnabled } = await requestRuleList({ refresh });
      this.setState({
        rules: rules || [],
        ruleEditingEnabled: !!editingEnabled,
        enabledRuleIds: (rules || []).map(r => r.id),
        rulesLoading: false,
      });
    } catch (e) {
      this.setState({ rulesLoading: false });
      notification.error({ message: 'Failed to load rules', description: e.message, placement: 'topRight' });
    }
  }

  // Build the mmt-security -x argument from rules the user left unchecked.
  // No selection (or all selected) => run everything (no -x).
  computeExcludeRules = () => {
    const enabled = new Set(this.state.enabledRuleIds);
    if (enabled.size === 0) return '';
    return this.state.rules.filter(r => !enabled.has(r.id)).map(r => r.id).join(',');
  }

  // Parse an include spec like "110-117, 56, 90-93" into existing rule ids.
  parseRuleSpec = (spec) => {
    const valid = new Set(this.state.rules.map(r => r.id));
    const ids = new Set();
    String(spec || '').split(/[\s,;]+/).filter(Boolean).forEach(tok => {
      const range = tok.match(/^(\d+)-(\d+)$/);
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])].sort((x, y) => x - y);
        for (let i = a; i <= b; i++) if (valid.has(i)) ids.add(i);
      } else if (/^\d+$/.test(tok) && valid.has(Number(tok))) {
        ids.add(Number(tok));
      }
    });
    return [...ids].sort((a, b) => a - b);
  }

  // Compress a sorted id list into a compact spec, e.g. [1,4,5,6] -> "1,4-6". All ids -> ''.
  formatRuleSpec = (ids) => {
    if (ids.length === 0 || ids.length === this.state.rules.length) return '';
    const sorted = [...ids].sort((a, b) => a - b);
    const parts = [];
    let start = sorted[0], prev = sorted[0];
    for (let i = 1; i <= sorted.length; i++) {
      if (sorted[i] === prev + 1) { prev = sorted[i]; continue; }
      parts.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = prev = sorted[i];
    }
    return parts.join(',');
  }

  // Set enabled rules from the text box. Empty input => all rules; the table
  // then shows only the rules in use.
  applyUseRules = () => {
    const spec = this.state.useRulesInput.trim();
    if (!spec) { this.resetUseRules(); return; }
    const ids = this.parseRuleSpec(spec);
    if (ids.length === 0) {
      message.warning('No valid rule IDs in that range (e.g. 110-117, 56)');
      return;
    }
    this.setState({ enabledRuleIds: ids, useRulesInput: this.formatRuleSpec(ids) });
  }

  // Back to using every rule.
  resetUseRules = () => {
    this.setState({ enabledRuleIds: this.state.rules.map(r => r.id), useRulesInput: '' });
  }

  handleViewRuleXml = async (id) => {
    this.setState({ ruleXmlModal: { visible: true, id, xml: '', loading: true } });
    try {
      const xml = await requestRuleXml(id);
      this.setState({ ruleXmlModal: { visible: true, id, xml, loading: false } });
    } catch (e) {
      this.setState({ ruleXmlModal: { visible: true, id, xml: `Error: ${e.message}`, loading: false } });
    }
  }

  handleAddRule = async () => {
    const { filename, xml } = this.state.addRuleModal;
    if (!filename.trim() || !xml.trim()) {
      message.warning('Provide both a filename (e.g. 300.my_rule.xml) and XML content');
      return;
    }
    this.setState(p => ({ addRuleModal: { ...p.addRuleModal, submitting: true } }));
    try {
      const { rules } = await requestRuleUpload({ filename: filename.trim(), xml, userRole: this.props.userRole });
      this.setState(p => ({
        rules: rules || [],
        enabledRuleIds: [...new Set([...p.enabledRuleIds, ...(rules || []).map(r => r.id)])],
        addRuleModal: { visible: false, filename: '', xml: '', submitting: false },
      }));
      notification.success({ message: 'Rule added', description: `${filename} compiled and added`, placement: 'topRight' });
    } catch (e) {
      this.setState(p => ({ addRuleModal: { ...p.addRuleModal, submitting: false } }));
      notification.error({ message: 'Rule rejected', description: e.message, placement: 'topRight', duration: 8 });
    }
  }

  handleOpenEditRule = async (id) => {
    this.setState({ editRuleModal: { visible: true, id, xml: '', loading: true, submitting: false } });
    try {
      const xml = await requestRuleXml(id);
      this.setState(p => ({ editRuleModal: { ...p.editRuleModal, xml, loading: false } }));
    } catch (e) {
      this.setState(p => ({ editRuleModal: { ...p.editRuleModal, xml: `Error: ${e.message}`, loading: false } }));
    }
  }

  handleSaveEditRule = async () => {
    const { id, xml } = this.state.editRuleModal;
    this.setState(p => ({ editRuleModal: { ...p.editRuleModal, submitting: true } }));
    try {
      const { rules } = await requestRuleUpdate({ id, xml, userRole: this.props.userRole });
      this.setState({ rules: rules || [], editRuleModal: { visible: false, id: null, xml: '', loading: false, submitting: false } });
      notification.success({ message: 'Rule updated', description: `Rule ${id} recompiled and saved`, placement: 'topRight' });
    } catch (e) {
      this.setState(p => ({ editRuleModal: { ...p.editRuleModal, submitting: false } }));
      notification.error({ message: 'Update rejected', description: e.message, placement: 'topRight', duration: 8 });
    }
  }

  handleDeleteRule = async (id) => {
    try {
      const { rules } = await requestRuleDelete({ id, userRole: this.props.userRole });
      this.setState(p => ({
        rules: rules || [],
        enabledRuleIds: p.enabledRuleIds.filter(rid => rid !== id),
      }));
      notification.success({ message: 'Rule removed', description: `Rule ${id} deleted`, placement: 'topRight' });
    } catch (e) {
      notification.error({ message: 'Failed to remove rule', description: e.message, placement: 'topRight' });
    }
  }

  renderRuleSelection() {
    const { rules, rulesLoading, enabledRuleIds } = this.state;
    const disabled = this.state.onlineRunning || this.state.offlineLoading;
    const canEdit = this.props.isAdmin && this.state.ruleEditingEnabled;
    const usingAll = enabledRuleIds.length === 0 || enabledRuleIds.length === rules.length;
    const enabledSet = new Set(enabledRuleIds);
    const displayedRules = usingAll ? rules : rules.filter(r => enabledSet.has(r.id));
    const typeColor = (t) => ({ attack: 'red', evasion: 'orange', anomaly: 'gold' }[String(t).toLowerCase()] || 'blue');
    const columns = [
      { title: 'Rule ID', dataIndex: 'id', key: 'id', width: 90, sorter: (a, b) => a.id - b.id },
      { title: 'Type', dataIndex: 'type', key: 'type', width: 110,
        filters: [...new Set(rules.map(r => r.type))].filter(Boolean).map(t => ({ text: t, value: t })),
        onFilter: (v, r) => r.type === v,
        render: (t) => t ? <Tag color={typeColor(t)}>{t}</Tag> : '-' },
      { title: 'Description', dataIndex: 'description', key: 'description', ellipsis: true,
        render: (d) => <Tooltip title={d}>{d || '-'}</Tooltip> },
      { title: 'Action', key: 'action', width: 210,
        render: (_, r) => (
          <Space size={4}>
            {r.hasXml
              ? <Button size="small" icon={<FileTextOutlined />} onClick={() => this.handleViewRuleXml(r.id)}>XML</Button>
              : <Typography.Text type="secondary" style={{ fontSize: 12 }}>no source</Typography.Text>}
            {r.userAdded && canEdit && (
              <>
                <Button size="small" icon={<EditOutlined />} disabled={disabled} onClick={() => this.handleOpenEditRule(r.id)} />
                <Popconfirm title={`Remove rule ${r.id}?`} okText="Remove" okButtonProps={{ danger: true }}
                  onConfirm={() => this.handleDeleteRule(r.id)} disabled={disabled}>
                  <Button size="small" danger icon={<DeleteOutlined />} disabled={disabled} />
                </Popconfirm>
              </>
            )}
          </Space>
        ) },
    ];
    return (
      <Collapse style={{ marginTop: 16 }} items={[{
        key: 'rules',
        label: <span><strong>Rule Selection</strong> — {usingAll
          ? `all ${rules.length} rules run`
          : <span>using {displayedRules.length} of {rules.length} rules (others excluded via <code>-x</code>)</span>}</span>,
        extra: canEdit ? (
          <Button size="small" icon={<PlusOutlined />} disabled={disabled}
            onClick={(e) => { e.stopPropagation(); this.setState({ addRuleModal: { visible: true, filename: '', xml: '', submitting: false } }); }}>
            Add rule
          </Button>
        ) : null,
        children: (
          <>
            <Space style={{ marginBottom: 12 }} wrap>
              <Tooltip title="Run only these rule IDs. Accepts ranges and lists, e.g. 110-117, 56, 90-93. Leave empty to run all rules.">
                <strong style={{ fontSize: 14 }}>Use only rules:</strong>
              </Tooltip>
              <Input
                placeholder="e.g. 110-117, 56  (empty = all rules)"
                value={this.state.useRulesInput}
                onChange={(e) => {
                  const v = e.target.value;
                  // Emptying the box (incl. the clear "x") immediately shows all rules.
                  if (!v.trim()) this.resetUseRules();
                  else this.setState({ useRulesInput: v });
                }}
                onPressEnter={this.applyUseRules}
                disabled={disabled}
                style={{ width: 320 }}
                allowClear
              />
              <Button type="primary" onClick={this.applyUseRules} disabled={disabled}>Apply</Button>
              <Button onClick={this.resetUseRules} disabled={disabled || usingAll}>Show all</Button>
            </Space>
            <Table
              rowKey="id"
              size="small"
              loading={rulesLoading}
              columns={columns}
              dataSource={displayedRules}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `Total ${t} rules` }}
            />
          </>
        ),
      }]} />
    );
  }

  onAssistantExplain = (record) => {
    try {
      const { srcIp, dstIp, sessionId, dport, pktsRate, byteRate } = computeFlowDetails(record);
      const modelId = 'rule-based';
      const predictionId = '';
      const { userRole } = this.props;
      this.setState({ assistantModalVisible: true, assistantLoading: true, assistantText: '', assistantTokenInfo: null });
      requestAssistantExplainFlow({
        flowRecord: record,
        modelId,
        predictionId,
        extra: { srcIp, dstIp, sessionId, dport, pktsRate, byteRate },
        userId: userRole?.userId,
        isAdmin: userRole?.isAdmin,
      }).then((resp) => {
        this.setState({ assistantText: resp.text || '', assistantLoading: false, assistantTokenInfo: resp.tokenUsage });
        
        // Show token usage notification
        if (resp.tokenUsage) {
          const { thisRequest, remaining, limit, percentUsed } = resp.tokenUsage;
          if (limit === Infinity) {
            notification.success({
              message: 'AI Explanation Generated',
              description: `Tokens used: ${thisRequest} - Unlimited (Admin)`,
              placement: 'topRight',
              duration: 2,
            });
          } else {
            const color = percentUsed >= 90 ? 'warning' : 'success';
            const remainingStr = remaining != null && remaining !== Infinity ? remaining.toLocaleString() : '0';
            const limitStr = limit != null && limit !== Infinity ? limit.toLocaleString() : '0';
            notification[color]({
              message: 'AI Explanation Generated',
              description: `Tokens used: ${thisRequest} - Remaining: ${remainingStr}/${limitStr} (${percentUsed}% used)`,
              placement: 'topRight',
              duration: 5,
            });
          }
        }
      }).catch((e) => {
        this.setState({ assistantText: `Error: ${e.message || String(e)}`, assistantLoading: false });
        notification.error({
          message: 'AI Assistant Error',
          description: e.message || String(e),
          placement: 'topRight',
        });
      });
    } catch (e) {
      this.setState({ assistantModalVisible: true, assistantLoading: false, assistantText: `Error: ${e.message || String(e)}` });
      notification.error({
        message: 'AI Assistant Error',
        description: e.message || String(e),
        placement: 'topRight',
      });
    }
  }

  componentDidMount() {
    this.fetchInterfaces();
    this.fetchRules();
    // Load PCAP files only after auth is loaded so the session token is sent
    if (this.props.isAuthLoaded) {
      this.fetchPcapFiles();
    }
    
    // Check if there's an existing online session
    this.pollStatus().then(() => {
      if (this.state.onlineRunning) {
        console.log('[RuleBased] Found existing online session');
        this.pollAlerts();
      }
    });
    
    // Start a single conditional polling loop
    this.tick();
    this.timer = setInterval(this.tick, 3000);
  }

  componentDidUpdate(prevProps) {
    // When auth becomes loaded, refresh PCAP list with user headers
    if (!prevProps.isAuthLoaded && this.props.isAuthLoaded) {
      this.fetchPcapFiles();
    }
  }

  componentWillUnmount() {
    if (this.timer) clearInterval(this.timer);
  }

  fetchInterfaces = async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/predict/interfaces`);
      const data = await res.json();
      const interfaces = Array.isArray(data.interfaces) ? data.interfaces : [];
      const interfacesOptions = interfaces.map(i => {
        const dev = String(i).split(/\s*-\s*/)[0];
        return { label: i, value: dev };
      });
      this.setState({ interfacesOptions });
    } catch (e) {
      // ignore
    }
  }

  fetchPcapFiles = async () => {
    try {
      const res = await fetchWithAuth(`${SERVER_URL}/api/pcaps`, {}, this.props.userRole);
      if (!res.ok) return;
      const data = await res.json();
      this.setState({ pcapFiles: data.pcaps || [] });
    } catch (e) {
      // ignore
    }
  }

  pollStatus = async () => {
    try {
      const st = await requestRuleStatus({});
      const onlineRunning = !!(st.running || st.isRunning);
      this.setState({ status: st, onlineRunning });
    } catch (e) {
      console.error('[RuleBased] pollStatus error:', e);
    }
  }

  pollAlerts = async () => {
    try {
      const { alerts, total } = await requestRuleAlerts(500);
      const unique = this.dedupeAlerts(alerts || []);
      const alertCount = (a) => (a && Number.isFinite(a.count) ? a.count : 1);
      this.setState(prev => {
        const now = Date.now();
        const bin = Math.floor(now / 5000) * 5000; // 5-second bins
        // Total count series
        const totalNow = Number.isFinite(total) ? total : (unique || []).reduce((sum, a) => sum + alertCount(a), 0);
        const nextTotal = [...(prev.alertSeries || []), { time: now, count: totalNow }].slice(-100);
        // Per-rule counts
        const byRule = new Map();
        (unique || []).forEach((a) => {
          const code = String(a && typeof a.code !== 'undefined' ? a.code : '');
          if (!code) return;
          byRule.set(code, (byRule.get(code) || 0) + alertCount(a));
        });
        const prevSeries = Array.isArray(prev.alertSeriesByRule) ? prev.alertSeriesByRule : [];
        // Replace entries for this bin
        const filtered = prevSeries.filter(p => p.time !== bin);
        const appended = Array.from(byRule.entries()).map(([rule, count]) => ({ time: bin, rule: String(rule), count }));
        const nextByRule = [...filtered, ...appended].slice(-300);
        return { alerts: unique, alertSeries: nextTotal, alertSeriesByRule: nextByRule };
      });
    } catch (e) {
      // ignore
    }
  }

  // Collapse redundant alerts: group by stable identity (description+src+dst) and keep the newest
  dedupeAlerts = (list) => {
    // Server already aggregates alerts by signature (each entry has a count)
    if (Array.isArray(list) && list.length > 0 && list.every(a => a && Number.isFinite(a.count))) return list;
    try {
      const map = new Map();
      (Array.isArray(list) ? list : []).forEach((a) => {
        const desc = String((a && a.description) || '').trim().toLowerCase();
        const src = String((a && a.srcIp) || '').trim().toLowerCase();
        const dst = String((a && a.dstIp) || '').trim().toLowerCase();
        const key = [desc, src, dst].join('|');
        const ts = Number(a && a.timestamp);
        if (!map.has(key)) {
          map.set(key, a);
        } else {
          const prev = map.get(key);
          const prevTs = Number(prev && prev.timestamp);
          // Keep the most recent alert
          if (!isNaN(ts) && (isNaN(prevTs) || ts >= prevTs)) {
            map.set(key, a);
          }
        }
      });
      return Array.from(map.values());
    } catch {
      return Array.isArray(list) ? list : [];
    }
  }

  tick = () => {
    const { mode, onlineRunning } = this.state;
    console.log('[RuleBased] Tick - mode:', mode, 'running:', onlineRunning);
    if (mode === 'online' && onlineRunning) {
      this.pollStatus().catch(() => {});
      this.pollAlerts().catch(() => {});
    }
  }

  // After Stop, verdict lines may arrive as the process exits.
  // Retry status for a short period so the Verdicts column can populate.
  waitForVerdicts = async (timeoutMs = 4000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await this.pollStatus();
      const rvs = this.state.status?.ruleVerdicts;
      if (Array.isArray(rvs) && rvs.length > 0) return true;
      await new Promise(r => setTimeout(r, 300));
    }
    return false;
  }

  handleStartOnline = async () => {
    const { iface, intervalSec } = this.state;
    
    if (!iface) {
      notification.warning({
        message: 'No Interface Selected',
        description: 'Please select a network interface first',
        placement: 'topRight',
      });
      return;
    }
    
    try {
      // Clear previous alerts for a fresh run
      this.setState({ alerts: [], alertSeries: [], alertSeriesByRule: [], detectionComplete: true });
      const data = await requestRuleOnlineStart({ iface, intervalSec, excludeRules: this.computeExcludeRules() });
      
      this.setState({ onlineRunning: true, status: data }, () => {
        notification.success({
          message: 'Success',
          description: `Started rule-based detection on ${iface}`,
          placement: 'topRight',
        });
        this.pollStatus();
        this.pollAlerts();
      });
    } catch (e) {
      notification.error({
        message: 'Error',
        description: `Failed to start: ${e.message}`,
        placement: 'topRight',
      });
    }
  }

  handleStopOnline = async () => {
    try {
      await requestRuleOnlineStop();
      
      notification.success({
        message: 'Success',
        description: 'Stopped rule-based detection',
        placement: 'topRight',
      });
      this.setState({ onlineRunning: false });
      
      // Wait briefly for rule verdicts to be finalized, then refresh alerts
      await this.waitForVerdicts(5000);
      await this.pollAlerts();
    } catch (e) {
      notification.error({
        message: 'Error',
        description: `Failed to stop: ${e.message}`,
        placement: 'topRight',
      });
    }
  }

  beforeUploadPcap = (file) => {
    const hasValidExtension = file && (file.name.endsWith('.pcap') || file.name.endsWith('.pcapng') || file.name.endsWith('.cap'));
    if (!hasValidExtension) {
      notification.error({
        message: 'Invalid File Type',
        description: `${file?.name || 'File'} is not a valid PCAP file. Only .pcap, .pcapng, and .cap files are allowed.`,
        placement: 'topRight',
        duration: 2,
      });
      return Upload.LIST_IGNORE;
    }
    if (file.size > MAX_PCAP_SIZE_BYTES) {
      notification.error({
        message: 'File Too Large',
        description: `${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the maximum allowed size of ${MAX_PCAP_SIZE_MB} MB. Please use a smaller file.`,
        placement: 'topRight',
        duration: 2,
      });
      return Upload.LIST_IGNORE;
    }
    return true;
  }

  processUploadPcap = async ({ file, onSuccess, onError }) => {
    this.setState({ uploading: true });
    try {
      const formData = new FormData();
      formData.append('pcapFile', file);
      const headers = getUserHeaders(this.props.userRole);
      const response = await fetch(`${SERVER_URL}/api/pcaps`, { method: 'POST', body: formData, headers });
      if (!response.ok) {
        let errorText = await response.text();
        try { const j = JSON.parse(errorText); errorText = j.error || j.message || errorText; } catch {}
        throw new Error(errorText || 'Upload failed');
      }
      const data = await response.json();
      onSuccess(data, response);
      this.setState({ pcapFile: data.pcapFile, uploading: false, wasUploaded: true });
      const isDuplicate = data.alreadyExisted || false;
      notification.success({
        message: isDuplicate ? 'PCAP Already Exists' : 'PCAP Uploaded',
        description: isDuplicate 
          ? `File "${data.pcapFile}" already exists. Using existing file for detection.`
          : `File "${data.pcapFile}" uploaded successfully and ready for detection.`,
        placement: 'topRight',
      });
      // Refresh PCAP files list
      this.fetchPcapFiles();
    } catch (e) {
      this.setState({ uploading: false });
      onError(e);
      notification.error({
        message: 'Upload Failed',
        description: e.message || String(e),
        placement: 'topRight',
        duration: 2,
      });
    }
  }

  handleOfflineDetect = async () => {
    const { pcapFile } = this.state;
    if (!pcapFile) return;
    try {
      this.setState({ offlineLoading: true });
      
      notification.info({
        message: 'Rule-Based Detection Started',
        description: `Analyzing "${pcapFile}" with security rules...`,
        placement: 'topRight',
        duration: 2,
      });
      const data = await requestRuleOffline({ pcapFile, userRole: this.props.userRole, excludeRules: this.computeExcludeRules() });
      notification.success({
        message: 'Success',
        description: Number.isFinite(data.total) ? `Offline detection finished: ${data.total} alerts (${data.count} unique)` : `Offline detection finished: ${data.count} alerts`,
        placement: 'topRight',
      });
      const unique = this.dedupeAlerts(data.alerts || []);
      // Build per-rule counts: prefer server-provided ruleVerdicts, else derive a minimal fallback from alerts
      const mapCounts = new Map();
      if (Array.isArray(data.ruleVerdicts) && data.ruleVerdicts.length > 0) {
        data.ruleVerdicts.forEach(({ rule, verdicts }) => {
          const key = String(typeof rule !== 'undefined' ? rule : '');
          if (!key) return;
          mapCounts.set(key, Number(verdicts) || 0);
        });
      } else {
        (Array.isArray(data.alerts) ? data.alerts : []).forEach((a) => {
          const key = String(typeof a?.code !== 'undefined' ? a.code : '');
          if (!key) return;
          mapCounts.set(key, (mapCounts.get(key) || 0) + (Number.isFinite(a?.count) ? a.count : 1));
        });
      }
      const ruleCountsByCode = Object.fromEntries(mapCounts.entries());
      this.setState(prev => ({
        alerts: unique,
        offlineLoading: false,
        detectionComplete: true,
        ruleCountsByCode,
        // Populate ruleVerdicts into status so the Alerts summary can reflect offline runs too
        status: {
          ...(prev.status || {}),
          ruleVerdicts: Array.isArray(data.ruleVerdicts) ? data.ruleVerdicts : (prev.status?.ruleVerdicts || []),
        }
      }));
    } catch (e) {
      notification.error({
        message: 'Error',
        description: `Offline detection failed: ${e.message}`,
        placement: 'topRight',
      });
      this.setState({ offlineLoading: false });
    }
  }

  formatAlertTime = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? new Date(n * 1000).toLocaleString() : '';
  }

  columns = [
    { title: 'Rule', dataIndex: 'code', key: 'code', width: 80 },
    { title: 'Probe ID', dataIndex: 'probeId', key: 'probeId', width: 100 },
    { title: 'First seen', dataIndex: 'firstSeen', key: 'firstSeen', width: 180, render: (v, row) => this.formatAlertTime(v ?? row.timestamp) },
    { title: 'Last seen', dataIndex: 'lastSeen', key: 'lastSeen', width: 180, defaultSortOrder: 'descend',
      sorter: (a, b) => Number(a.lastSeen ?? a.timestamp) - Number(b.lastSeen ?? b.timestamp),
      render: (v, row) => this.formatAlertTime(v ?? row.timestamp) },
    { title: 'Category', dataIndex: 'category', key: 'category', width: 140, render: (v) => {
      const t = String(v || '');
      const isAttack = t.trim().toLowerCase() === 'attack';
      return <span style={isAttack ? { color: '#cf1322', fontWeight: 600 } : {}}>{t}</span>;
    }},
    { title: 'Status', dataIndex: 'status', key: 'status', width: 120 },
    { title: 'Description', dataIndex: 'description', key: 'description' },
    { title: 'Src IP', dataIndex: 'srcIp', key: 'srcIp', width: 140 },
    { title: 'Dst IP', dataIndex: 'dstIp', key: 'dstIp', width: 140 },
    { title: 'Count', dataIndex: 'count', key: 'count', width: 90, sorter: (a, b) => (a.count || 0) - (b.count || 0), render: (_, row) => {
      // Aggregated alerts: occurrences of this signature (rule + src + dst)
      if (Number.isFinite(row?.count)) return row.count;
      try {
        const verdicts = (this.state.status?.ruleVerdicts || []).find(r => Number(r.rule) === Number(row.code));
        const val = verdicts ? Number(verdicts.verdicts) : undefined;
        if (typeof val === 'number' && !isNaN(val) && val > 0) return val;
        // Fallback to per-rule counts (notably for Offline when server did not provide verdicts)
        const key = String(typeof row?.code !== 'undefined' ? row.code : '');
        const fb = key && this.state.ruleCountsByCode ? this.state.ruleCountsByCode[key] : undefined;
        return (typeof fb === 'number' && !isNaN(fb)) ? fb : '';
      } catch {
        return '';
      }
    }},
    { title: 'Targets', key: 'targets', width: 160, render: (_, row) => {
      const targets = Array.isArray(row?.targets) ? row.targets : [];
      if (targets.length === 0) return '';
      const n = row.distinctTargets || targets.length;
      const more = n > targets.length ? `\n… and ${n - targets.length} more` : '';
      return (
        <Tooltip title={<pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{targets.join('\n') + more}</pre>}>
          <span>{n === 1 ? targets[0] : `${n} distinct`}</span>
        </Tooltip>
      );
    }},
    { title: 'Actions', key: 'actions', width: 140, fixed: 'right', align: 'center', render: (_, row) => {
      try {
        const { userRole } = this.props;
        const assistantDisabled = !userRole?.isAdmin || userRole?.tokenLimitReached;
        const menu = (
          <Menu onClick={({ key }) => key === 'explain-gpt' && this.onAssistantExplain(row)}>
            <Menu.Item key="explain-gpt" disabled={assistantDisabled}>
              Ask Assistant
              {assistantDisabled && <LockOutlined style={{ marginLeft: 8, fontSize: '11px', color: '#ff4d4f' }} />}
            </Menu.Item>
          </Menu>
        );
        return (
          <Dropdown overlay={menu} trigger={["click"]} placement="bottomRight">
            <Button size="small">Actions</Button>
          </Dropdown>
        );
      } catch (_) {
        return null;
      }
    }},
  ];

  renderOnlineSelector() {
    const { interfacesOptions, iface, onlineRunning } = this.state;
    return (
      <Tooltip title="Select a network interface to run rule-based detection online.">
        <Select
          placeholder="Select a network interface ..."
          options={interfacesOptions}
          value={iface}
          onChange={(v) => {
            // Always clear existing alerts and charts when the interface changes or is cleared
            this.setState(prev => ({
              iface: v,
              alerts: [],
              alertSeries: [],
              alertSeriesByRule: [],
              detectionComplete: false,
              status: { ...(prev.status || {}), ruleVerdicts: [] },
            }));
          }}
          showSearch allowClear
          style={{ width: 300 }}
          disabled={onlineRunning}
        />
      </Tooltip>
    );
  }

  renderOnlineActions() {
    const { iface, onlineRunning } = this.state;
    return (
      <Space>
        <Button 
          type="primary" 
          icon={<PlayCircleOutlined />}
          onClick={this.handleStartOnline} 
          disabled={onlineRunning || !iface}
        >
          Start
        </Button>
        <Button 
          danger
          icon={<StopOutlined />}
          onClick={this.handleStopOnline} 
          disabled={!onlineRunning}
        >
          Stop
        </Button>
        <strong style={{ marginLeft: 12, marginRight: 4 }}>Status:</strong>
        <Tag color={onlineRunning ? 'green' : 'default'}>
          {onlineRunning ? 'Running' : 'Stopped'}
        </Tag>
      </Space>
    );
  }

  renderOfflineSelector() {
    const { uploading, pcapFile, pcapFiles, wasUploaded, offlineLoading } = this.state;
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {wasUploaded ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tag color="green" style={{ margin: 0, padding: '4px 12px', fontSize: '14px' }}>
              {pcapFile}
            </Tag>
            <Button 
              size="small"
              disabled={offlineLoading}
              onClick={() => {
                this.setState({
                  pcapFile: null,
                  wasUploaded: false,
                  alerts: [],
                  alertSeries: [],
                  alertSeriesByRule: [],
                  ruleCountsByCode: {},
                  detectionComplete: false,
                  status: { ...(this.state.status || {}), ruleVerdicts: [] },
                  uploadResetKey: (this.state.uploadResetKey || 0) + 1,
                });
              }}
            >
              Clear Upload
            </Button>
          </div>
        ) : (
          <Select
            placeholder="Select a PCAP file..."
            value={pcapFile}
            disabled={offlineLoading}
            onChange={(value) => this.setState({ 
              pcapFile: value,
              wasUploaded: false,
              alerts: [],
              alertSeries: [],
              alertSeriesByRule: [],
              ruleCountsByCode: {},
              detectionComplete: false,
              status: { ...(this.state.status || {}), ruleVerdicts: [] },
            })}
            showSearch allowClear
            style={{ width: 280 }}
          >
            {(() => {
              const entries = Array.isArray(pcapFiles) ? pcapFiles : [];
              const byName = new Map();
              for (const item of entries) {
                const f = typeof item === 'string' ? { name: item, type: 'sample', path: 'samples' } : item;
                const existing = byName.get(f.name);
                if (!existing || (existing.type !== 'user' && f.type === 'user')) {
                  byName.set(f.name, f);
                }
              }
              const users = [];
              const samples = [];
              for (const f of byName.values()) {
                if (f.type === 'user') users.push(f); else samples.push(f);
              }
              users.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
              samples.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
              const renderOption = (f) => (
                <Select.Option key={f.name} value={f.name}>
                  <span>
                    {f.type === 'user' && <UserOutlined style={{ marginRight: 8, color: '#1890ff' }} />}
                    {f.type === 'sample' && <DatabaseOutlined style={{ marginRight: 8, color: '#52c41a' }} />}
                    {f.name}
                  </span>
                </Select.Option>
              );
              return [
                ...users.map(renderOption),
                ...samples.map(renderOption),
              ];
            })()}
          </Select>
        )}
        {!wasUploaded && this.props.isSignedIn && (
          <Upload
            key={this.state.uploadResetKey}
            beforeUpload={this.beforeUploadPcap}
            action={`${SERVER_URL}/api/pcaps`}
            customRequest={this.processUploadPcap}
            showUploadList={false}
            disabled={offlineLoading}
          >
            <Button icon={<UploadOutlined />} loading={uploading} disabled={uploading || offlineLoading}>
              Upload PCAP
            </Button>
          </Upload>
        )}
        {!wasUploaded && !this.props.isSignedIn && (
          <Tooltip title="Sign in required">
            <Button icon={<LockOutlined />} disabled>
              Upload PCAP
            </Button>
          </Tooltip>
        )}
        <Button 
          type="primary" 
          onClick={this.handleOfflineDetect} 
          loading={offlineLoading} 
          disabled={!pcapFile || offlineLoading}
        >
          Detect
        </Button>
      </div>
    );
  }

  renderOfflineActions() {
    // Detect button now integrated into renderOfflineSelector
    return null;
  }


  render() {
    const { alerts, mode, onlineRunning } = this.state;
    const ruleVerdicts = Array.isArray(this.state.status?.ruleVerdicts) ? this.state.status.ruleVerdicts : [];
    let rulesCount = ruleVerdicts.length;
    let verdictsTotal = ruleVerdicts.reduce((sum, r) => sum + Number(r && r.verdicts ? r.verdicts : 0), 0);
    // Fallback for offline mode where ruleVerdicts may be unavailable: derive from alerts
    if ((rulesCount === 0 || isNaN(rulesCount)) && Array.isArray(alerts) && alerts.length > 0) {
      const uniqueRules = new Set((alerts || []).map(a => String(a && typeof a.code !== 'undefined' ? a.code : '')));
      uniqueRules.delete('');
      rulesCount = uniqueRules.size;
    }
    if ((verdictsTotal === 0 || isNaN(verdictsTotal)) && Array.isArray(alerts)) {
      verdictsTotal = alerts.reduce((sum, a) => sum + (Number.isFinite(a?.count) ? a.count : 1), 0);
    }
    const timesArr = (this.state.alertSeries || []).map(p => Number(p.time) || 0);
    const minTime = timesArr.length ? timesArr.reduce((a, b) => (b < a ? b : a)) : null;
    const maxTime = timesArr.length ? timesArr.reduce((a, b) => (b > a ? b : a)) : null;
    const spanMs = (minTime !== null && maxTime !== null) ? Math.max(1, maxTime - minTime) : 60000;
    // Choose a dynamic tick count based on span (aim for 6-12 ticks)
    let dynamicTickCount = 6;
    if (spanMs <= 15000) dynamicTickCount = 6;        // <= 15s
    else if (spanMs <= 30000) dynamicTickCount = 8;   // <= 30s
    else if (spanMs <= 60000) dynamicTickCount = 10;  // <= 60s
    else dynamicTickCount = 12;                        // > 60s
    const chartData = (this.state.alertSeries || []).map(p => ({
      time: p.time, // ms timestamp; plotted as time axis
      count: p.count,
    }));
    
    const isRunning = mode === 'online' ? onlineRunning : this.state.offlineLoading;
    
    return (
      <LayoutPage pageTitle="Rule-based Detection" pageSubTitle="Detect anomalies using predefined rules using mmt-security">
        
        <Divider orientation="left">
          <h2 style={{ fontSize: '20px' }}>Configuration</h2>
        </Divider>
        
        <Card style={{ marginBottom: 16 }}>
          <Row gutter={16} align="middle">
            <Col flex="none">
              <strong style={{ fontSize: '14px' }}>Mode:</strong>
            </Col>
            <Col flex="none">
              <Select
                value={this.state.mode}
                onChange={(value) => {
                  // Prevent switching to online if user doesn't have permission
                  if (value === 'online' && !this.props.canPerformOnlineActions) {
                    message.warning('Administrator privileges required for online rule-based detection');
                    return;
                  }
                  this.setState(prev => ({ 
                    mode: value,
                    alerts: [],
                    alertSeries: [],
                    alertSeriesByRule: [],
                    ruleCountsByCode: {},
                    detectionComplete: false,
                    status: { ...(prev.status || {}), ruleVerdicts: [] },
                    ...(value === 'online' ? { pcapFile: null, uploading: false, offlineLoading: false, uploadResetKey: (prev.uploadResetKey || 0) + 1 } : {}),
                    ...(value === 'offline' ? { iface: null, onlineRunning: false } : {}),
                  }));
                }}
                style={{ width: 180 }}
                disabled={this.state.onlineRunning || this.state.offlineLoading}
              >
                <Select.Option value="offline">Offline (PCAP)</Select.Option>
                <Select.Option value="online" disabled={!this.props.canPerformOnlineActions}>
                  <Tooltip title={!this.props.canPerformOnlineActions ? "Admin access required" : ""}>
                    Online (Interface) {!this.props.canPerformOnlineActions && <LockOutlined />}
                  </Tooltip>
                </Select.Option>
              </Select>
            </Col>
            
            <Divider type="vertical" style={{ height: 32, margin: '0 16px' }} />
            
            <Col flex="none">
              <strong style={{ fontSize: '14px' }}><span style={{ color: 'red' }}>* </span>{this.state.mode === 'offline' ? 'PCAP File:' : 'Interface:'}</strong>
            </Col>
            <Col flex="auto">
              {this.state.mode === 'offline' ? this.renderOfflineSelector() : this.renderOnlineSelector()}
            </Col>
            
            {this.state.mode === 'online' && (
              <Col flex="none" style={{ marginLeft: 12 }}>
                {this.renderOnlineActions()}
              </Col>
            )}
          </Row>

          {this.renderRuleSelection()}
        </Card>

        <Divider orientation="left">
          <h2 style={{ fontSize: '20px' }}>Rule-based Alerts</h2>
        </Divider>

        {this.state.detectionComplete && (
          <Card style={{ marginBottom: 24 }}>
            <div style={{ textAlign: 'center', marginBottom: 12 }}>
              <strong style={{ fontSize: 16 }}>Detection Statistics</strong>
            </div>
            <Row gutter={16}>
              <Col span={8}>
                <Card hoverable size="small" style={{ textAlign: 'center', backgroundColor: '#fff' }}>
                  <Statistic
                    title={mode === 'offline' ? 'PCAP File' : 'Interface'}
                    value={mode === 'offline' ? (this.state.pcapFile || 'N/A') : (this.state.iface || 'N/A')}
                    prefix={<FileTextOutlined style={{ color: '#722ed1' }} />}
                    valueStyle={{ fontSize: 16, fontWeight: 'bold', color: '#722ed1' }}
                  />
                </Card>
              </Col>
              <Col span={8}>
                <Card hoverable size="small" style={{ textAlign: 'center', backgroundColor: '#fff' }}>
                  <Statistic
                    title="Rules Triggered"
                    value={rulesCount}
                    prefix={<WarningOutlined style={{ color: rulesCount > 0 ? '#cf1322' : '#52c41a' }} />}
                    valueStyle={{ fontSize: 16, fontWeight: 'bold', color: rulesCount > 0 ? '#cf1322' : '#52c41a' }}
                  />
                </Card>
              </Col>
              <Col span={8}>
                <Card hoverable size="small" style={{ textAlign: 'center', backgroundColor: '#fff' }}>
                  <Statistic
                    title="Total Alerts"
                    value={verdictsTotal}
                    prefix={<CheckCircleOutlined style={{ color: verdictsTotal > 0 ? '#cf1322' : '#52c41a' }} />}
                    valueStyle={{ fontSize: 16, fontWeight: 'bold', color: verdictsTotal > 0 ? '#cf1322' : '#52c41a' }}
                  />
                </Card>
              </Col>
            </Row>
          </Card>
        )}

        {(this.state.mode === 'online') && (chartData && chartData.length > 0) && (
          <Card style={{ marginBottom: 16 }}>
            <h3 style={{ fontSize: '16px', marginBottom: 16, fontWeight: 600 }}>Real-time Alert Distribution</h3>
            <Line
              data={chartData}
              xField="time"
              yField="count"
              height={260}
              smooth
              padding={[16, 24, 40, 48]}
              xAxis={{ type: 'time', tickCount: dynamicTickCount, label: { autoHide: true } }}
              yAxis={{ label: { formatter: v => String(v) }, title: { text: 'Number of alerts' } }}
              tooltip={{ showMarkers: true }}
              meta={{ time: { type: 'time', mask: 'HH:mm:ss' } }}
              point={{ size: 3 }}
              animation
            />
          </Card>
        )}
        
        <Card style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 600, margin: 0 }}>Detected Alerts</h3>
          </div>
          <Table
            dataSource={(alerts || []).map((a, idx) => ({ key: idx + 1, ...a }))}
            columns={this.columns}
            size="small"
            style={{ width: '100%' }}
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 10, showSizeChanger: true }}
          />
        </Card>
        <Modal
          title="Assistant Explanation"
          open={this.state.assistantModalVisible}
          onCancel={() => this.setState({ assistantModalVisible: false })}
          footer={<Button onClick={() => this.setState({ assistantModalVisible: false })}>Close</Button>}
          width={800}
        >
          {this.state.assistantLoading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
              <Spin size="large" />
            </div>
          ) : (
            <>
              <div className="assistant-markdown" style={{ maxHeight: 500, overflowY: 'auto' }}>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {this.state.assistantText || ''}
                </ReactMarkdown>
              </div>
              {this.state.assistantTokenInfo && (
                <div style={{ marginTop: 16, padding: '12px', backgroundColor: '#f6f8fa', borderRadius: '4px' }}>
                  <Typography.Text type="secondary" style={{ fontSize: '12px' }}>
                    <strong>Token Usage:</strong> {this.state.assistantTokenInfo.thisRequest} tokens used this request
                    {this.state.assistantTokenInfo.limit !== Infinity && this.state.assistantTokenInfo.limit != null && (
                      <> - <strong>Total:</strong> {(this.state.assistantTokenInfo.totalUsed || 0).toLocaleString()}/{this.state.assistantTokenInfo.limit.toLocaleString()} 
                      ({this.state.assistantTokenInfo.percentUsed}% used) - <strong>Remaining:</strong> {(this.state.assistantTokenInfo.remaining || 0).toLocaleString()} tokens</>
                    )}
                    {(this.state.assistantTokenInfo.limit === Infinity || this.state.assistantTokenInfo.limit == null) && <> - <strong>Unlimited</strong> (Admin)</>}
                  </Typography.Text>
                </div>
              )}
            </>
          )}
        </Modal>

        {/* View rule XML */}
        <Modal
          title={`Rule ${this.state.ruleXmlModal.id} — XML source`}
          open={this.state.ruleXmlModal.visible}
          onCancel={() => this.setState({ ruleXmlModal: { visible: false, id: null, xml: '', loading: false } })}
          footer={[
            <Button key="copy" onClick={() => navigator.clipboard?.writeText(this.state.ruleXmlModal.xml)}>Copy</Button>,
            <Button key="close" type="primary" onClick={() => this.setState({ ruleXmlModal: { visible: false, id: null, xml: '', loading: false } })}>Close</Button>,
          ]}
          width={760}
        >
          {this.state.ruleXmlModal.loading
            ? <Spin />
            : <pre style={{ maxHeight: 460, overflow: 'auto', background: '#f6f6f6', padding: 12, whiteSpace: 'pre-wrap', fontSize: 12 }}>{this.state.ruleXmlModal.xml}</pre>}
        </Modal>

        {/* Add a new rule (admin) */}
        <Modal
          title="Add rule"
          open={this.state.addRuleModal.visible}
          onCancel={() => this.setState({ addRuleModal: { visible: false, filename: '', xml: '', submitting: false } })}
          onOk={this.handleAddRule}
          okText="Compile & add"
          confirmLoading={this.state.addRuleModal.submitting}
          width={760}
        >
          <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
            The XML is compiled with <code>compile_rule</code> on the server; it is only added if compilation succeeds.
            Filename must be <code>&lt;id&gt;.&lt;name&gt;.xml</code> (e.g. <code>300.my_rule.xml</code>).
          </Typography.Paragraph>
          <Input
            placeholder="300.my_rule.xml"
            value={this.state.addRuleModal.filename}
            onChange={(e) => this.setState(p => ({ addRuleModal: { ...p.addRuleModal, filename: e.target.value } }))}
            style={{ marginBottom: 8 }}
          />
          <Input.TextArea
            placeholder="<beginning> ... </beginning>"
            value={this.state.addRuleModal.xml}
            onChange={(e) => this.setState(p => ({ addRuleModal: { ...p.addRuleModal, xml: e.target.value } }))}
            rows={14}
            style={{ fontFamily: 'monospace', fontSize: 12 }}
          />
        </Modal>

        {/* Edit a user-added rule (admin) */}
        <Modal
          title={`Edit rule ${this.state.editRuleModal.id}`}
          open={this.state.editRuleModal.visible}
          onCancel={() => this.setState({ editRuleModal: { visible: false, id: null, xml: '', loading: false, submitting: false } })}
          onOk={this.handleSaveEditRule}
          okText="Recompile & save"
          okButtonProps={{ disabled: this.state.editRuleModal.loading }}
          confirmLoading={this.state.editRuleModal.submitting}
          width={760}
        >
          <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
            Keep <code>property_id="{this.state.editRuleModal.id}"</code> unchanged. The rule is recompiled on save; if it fails to compile, the previous version is kept.
          </Typography.Paragraph>
          {this.state.editRuleModal.loading
            ? <Spin />
            : <Input.TextArea
                value={this.state.editRuleModal.xml}
                onChange={(e) => this.setState(p => ({ editRuleModal: { ...p.editRuleModal, xml: e.target.value } }))}
                rows={16}
                style={{ fontFamily: 'monospace', fontSize: 12 }}
              />}
        </Modal>
      </LayoutPage>
    );
  }
}

// Wrap with role check
const PredictRuleBasedPageWithRole = (props) => {
  const userRole = useUserRole();
  return <PredictRuleBasedPage {...props} userRole={userRole} canPerformOnlineActions={userRole.canPerformOnlineActions} isAdmin={userRole.isAdmin} isSignedIn={userRole.isSignedIn} isAuthLoaded={userRole.isLoaded} />;
};

export default PredictRuleBasedPageWithRole;
