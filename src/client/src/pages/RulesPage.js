import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { Select, Button, Table, Tooltip, message, Flex, Space } from 'antd';
import { PlayCircleOutlined, StopOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { useUserRole } from '../hooks/useUserRole';
import usePcapList from '../hooks/usePcapList';
import { Line } from '../components/charts';
import { Field, GatedButton, ModeSwitch, Panel, SectionTitle, StatTiles, StatusTag } from '../components/ui';
import { colors } from '../theme';
import notify from '../utils/notify';
import { SERVER_URL } from '../constants';
import { requestRuleStatus, requestRuleAlerts, requestRuleOnlineStart, requestRuleOnlineStop, requestRuleOffline, requestRuleList, requestRuleXml, requestRuleUpload, requestRuleUpdate, requestRuleDelete, requestAssistantExplainFlow } from '../api';
import { computeFlowDetails } from '../utils/flowDetails';
import { isAbort, pollUntil, watchJob, QUEUES } from '../utils/jobs';
import PcapPicker from '../components/PcapPicker';
import RulesDrawer from './rules/RulesDrawer';
import alertColumns from './rules/alertColumns';
import { AssistantModal, RuleXmlModal, AddRuleModal, EditRuleModal, CLOSED_XML, CLOSED_ADD, CLOSED_EDIT } from './rules/RuleModals';

const POLL_MS = 3000;
const alertCount = (a) => (a && Number.isFinite(a.count) ? a.count : 1);
/** Table rows with a stable key, built once per alerts update (not on every render). */
const withKeys = (alerts) => (alerts || []).map((a, idx) => ({ key: idx + 1, ...a }));

class RulesPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      mode: 'offline', // 'online' or 'offline'
      // Online
      interfacesOptions: [],
      iface: null,
      intervalSec: 5,
      onlineRunning: false,
      starting: false,
      stopping: false,
      status: null,
      // Offline
      pcapFile: null,
      wasUploaded: false, // Track if current PCAP was uploaded (vs selected from list)
      offlineLoading: false,
      detectionComplete: false, // Track if detection has been run
      // Fallback per-rule counts (used notably for Offline when verdicts are not available)
      ruleCountsByCode: {},
      // Alerts (rows with keys, see withKeys)
      alerts: [],
      // Real-time alert count for Online mode
      alertSeries: [], // [{ time: number (ms), count: number }]
      // Assistant modal
      assistantModalVisible: false,
      assistantText: '',
      assistantLoading: false,
      // Rule selection / management
      rules: [],
      rulesLoading: false,
      rulesDrawerOpen: false,
      ruleEditingEnabled: false, // true for admins (from the server)
      enabledRuleIds: [], // checked = run; unchecked rules become -x exclude list
      useRulesInput: '', // include-spec mirror of enabledRuleIds, e.g. "110-117, 56" ('' = all)
      ruleXmlModal: CLOSED_XML,
      addRuleModal: CLOSED_ADD,
      editRuleModal: CLOSED_EDIT,
    };
    this.poll = null; // AbortController of the live poll loop
    this.columnsCache = { canAsk: null, columns: null };
  }

  componentDidMount() {
    // Listing the server's interfaces is admin-only (live capture)
    if (this.props.canPerformOnlineActions) this.fetchInterfaces();
    this.fetchRules();
    this.restoreLiveSession();
  }

  componentDidUpdate(prevProps) {
    if (!prevProps.canPerformOnlineActions && this.props.canPerformOnlineActions) {
      this.fetchInterfaces();
      if (!this.state.onlineRunning) this.restoreLiveSession();
    }
  }

  componentWillUnmount() {
    this.unmounted = true;
    this.stopPolling();
    if (this.offlineAbort) this.offlineAbort.abort();
  }

  // ---------------------------------------------------------------- rules catalog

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
      notify.error(e, 'Failed to load rules');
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

  // Set enabled rules from the text box. Empty input => all rules.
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
        addRuleModal: CLOSED_ADD,
      }));
      notify.success('Rule added', `${filename} compiled and added`);
    } catch (e) {
      this.setState(p => ({ addRuleModal: { ...p.addRuleModal, submitting: false } }));
      notify.error(e, 'Rule rejected');
    }
  }

  handleOpenEditRule = async (id) => {
    this.setState({ editRuleModal: { ...CLOSED_EDIT, visible: true, id, loading: true } });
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
      this.setState({ rules: rules || [], editRuleModal: CLOSED_EDIT });
      notify.success('Rule updated', `Rule ${id} recompiled and saved`);
    } catch (e) {
      this.setState(p => ({ editRuleModal: { ...p.editRuleModal, submitting: false } }));
      notify.error(e, 'Update rejected');
    }
  }

  handleDeleteRule = async (id) => {
    try {
      const { rules } = await requestRuleDelete({ id, userRole: this.props.userRole });
      this.setState(p => ({
        rules: rules || [],
        enabledRuleIds: p.enabledRuleIds.filter(rid => rid !== id),
      }));
      notify.success('Rule removed', `Rule ${id} deleted`);
    } catch (e) {
      notify.error(e, 'Failed to remove rule');
    }
  }

  // ---------------------------------------------------------------- assistant

  onAssistantExplain = (record) => {
    try {
      const { srcIp, dstIp, sessionId, dport, pktsRate, byteRate } = computeFlowDetails(record);
      const { userRole } = this.props;
      this.setState({ assistantModalVisible: true, assistantLoading: true, assistantText: '' });
      requestAssistantExplainFlow({
        flowRecord: record,
        modelId: 'rule-based',
        predictionId: '',
        extra: { srcIp, dstIp, sessionId, dport, pktsRate, byteRate },
        userId: userRole?.userId,
        isAdmin: userRole?.isAdmin,
      }).then((resp) => {
        this.setState({ assistantText: resp.text || '', assistantLoading: false });
      }).catch((e) => {
        this.setState({ assistantText: `Error: ${e.message || String(e)}`, assistantLoading: false });
        notify.error(e, 'AI Assistant Error');
      });
    } catch (e) {
      this.setState({ assistantModalVisible: true, assistantLoading: false, assistantText: `Error: ${e.message || String(e)}` });
      notify.error(e, 'AI Assistant Error');
    }
  }

  // ---------------------------------------------------------------- online

  fetchInterfaces = async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/predict/interfaces`);
      if (!res.ok) return;
      const data = await res.json();
      const interfaces = Array.isArray(data && data.interfaces) ? data.interfaces : [];
      this.setState({
        interfacesOptions: interfaces.map(i => ({ label: i, value: String(i).split(/\s*-\s*/)[0] })),
      });
    } catch (e) {
      // ignore
    }
  }

  /** Reads the live capture status; never rejects. */
  pollStatus = async () => {
    try {
      const st = (await requestRuleStatus({})) || {};
      if (this.unmounted) return st;
      this.setState({ status: st, onlineRunning: !!(st.running || st.isRunning) && st.mode !== 'offline' });
      return st;
    } catch (e) {
      console.error('[RuleBased] pollStatus error:', e);
      return null;
    }
  }

  /** Reads the live alerts and appends a point to the alert count series; never rejects. */
  pollAlerts = async () => {
    try {
      const { alerts, total } = (await requestRuleAlerts(500)) || {};
      if (this.unmounted) return;
      const unique = this.dedupeAlerts(alerts || []);
      this.setState(prev => {
        const totalNow = Number.isFinite(total) ? total : unique.reduce((sum, a) => sum + alertCount(a), 0);
        return {
          alerts: withKeys(unique),
          alertSeries: [...prev.alertSeries, { time: Date.now(), count: totalNow }].slice(-100),
        };
      });
    } catch (e) {
      // ignore: next tick retries
    }
  }

  /**
   * Admins: a live capture already running (started earlier or in another tab) is shown in
   * online mode with its interface, so Stop is reachable and its alerts go to the live view.
   */
  restoreLiveSession = async () => {
    const st = await this.pollStatus();
    if (!st || !this.state.onlineRunning || this.state.offlineLoading) return;
    this.setState({
      mode: 'online',
      iface: st.iface || this.state.iface,
      pcapFile: null,
      detectionComplete: true,
    }, this.startPolling); // the loop reads mode / onlineRunning: start it once applied
    await this.pollAlerts();
  }

  /** One poll loop while the live capture runs (paused while the tab is hidden); stopped by Stop. */
  startPolling = () => {
    this.stopPolling();
    this.poll = new AbortController();
    const { signal } = this.poll;
    pollUntil(async () => {
      if (this.state.mode !== 'online' || !this.state.onlineRunning) return true;
      await Promise.all([this.pollStatus(), this.pollAlerts()]);
      return !this.state.onlineRunning;
    }, { intervalMs: POLL_MS, maxIntervalMs: POLL_MS, backoff: 1, timeoutMs: Infinity, signal })
      .catch((e) => { if (!isAbort(e)) console.error('[RuleBased] poll stopped:', e); });
  }

  stopPolling = () => {
    if (this.poll) this.poll.abort();
    this.poll = null;
  }

  // Collapse redundant alerts: group by stable identity (description+src+dst) and keep the newest
  dedupeAlerts = (list) => {
    const items = Array.isArray(list) ? list : [];
    // Server already aggregates alerts by signature (each entry has a count)
    if (items.length > 0 && items.every(a => a && Number.isFinite(a.count))) return items;
    const map = new Map();
    items.forEach((a) => {
      const key = [a && a.description, a && a.srcIp, a && a.dstIp].map(v => String(v || '').trim().toLowerCase()).join('|');
      const prev = map.get(key);
      const ts = Number(a && a.timestamp);
      const prevTs = Number(prev && prev.timestamp);
      if (!prev || (!isNaN(ts) && (isNaN(prevTs) || ts >= prevTs))) map.set(key, a);
    });
    return Array.from(map.values());
  }

  // After Stop, verdict lines may arrive as the process exits.
  // Retry status for a short period so the Verdicts column can populate.
  waitForVerdicts = async (timeoutMs = 4000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs && !this.unmounted) {
      const st = await this.pollStatus();
      if (st && Array.isArray(st.ruleVerdicts) && st.ruleVerdicts.length > 0) return true;
      await new Promise(r => setTimeout(r, 300));
    }
    return false;
  }

  handleStartOnline = async () => {
    const { iface, intervalSec } = this.state;
    if (!iface) {
      notify.warning('No Interface Selected', 'Please select a network interface first');
      return;
    }
    // Clear previous alerts for a fresh run
    this.setState({ alerts: [], alertSeries: [], detectionComplete: true, starting: true });
    try {
      const data = await requestRuleOnlineStart({ iface, intervalSec, excludeRules: this.computeExcludeRules() });
      this.setState({ onlineRunning: true, status: data, starting: false }, this.startPolling);
      notify.success('Success', `Started rule-based detection on ${iface}`);
    } catch (e) {
      this.setState({ detectionComplete: false, starting: false });
      notify.error(`Failed to start: ${e.message}`, 'Error');
    }
  }

  handleStopOnline = async () => {
    this.stopPolling();
    this.setState({ stopping: true });
    try {
      await requestRuleOnlineStop();
      notify.success('Success', 'Stopped rule-based detection');
      this.setState({ onlineRunning: false });
      // Wait briefly for rule verdicts to be finalized, then refresh alerts
      await this.waitForVerdicts(5000);
      await this.pollAlerts();
    } catch (e) {
      notify.error(`Failed to stop: ${e.message}`, 'Error');
      if (this.state.onlineRunning) this.startPolling(); // still running: keep following it
    } finally {
      if (!this.unmounted) this.setState({ stopping: false });
    }
  }

  // ---------------------------------------------------------------- offline

  /** Results of a previous detection, cleared whenever the PCAP changes */
  emptyDetection = () => ({
    alerts: [],
    alertSeries: [],
    ruleCountsByCode: {},
    detectionComplete: false,
    status: { ...(this.state.status || {}), ruleVerdicts: [] },
  });

  handleOfflineDetect = async () => {
    const { pcapFile } = this.state;
    if (!pcapFile) return;
    try {
      this.setState({ offlineLoading: true });
      notify.info('Rule-Based Detection Started', `Analyzing "${pcapFile}" with security rules...`);
      const data = await this.runOfflineDetection(pcapFile);
      if (this.unmounted) return;
      if (!data || this.state.pcapFile !== pcapFile) { // another PCAP meanwhile
        this.setState({ offlineLoading: false });
        return;
      }
      notify.success('Success', Number.isFinite(data.total) ? `Offline detection finished: ${data.total} alerts (${data.count} unique)` : `Offline detection finished: ${data.count} alerts`);
      const unique = this.dedupeAlerts(data.alerts || []);
      // Per-rule counts: prefer server-provided ruleVerdicts, else derive a minimal fallback from alerts
      const mapCounts = new Map();
      if (Array.isArray(data.ruleVerdicts) && data.ruleVerdicts.length > 0) {
        data.ruleVerdicts.forEach(({ rule, verdicts }) => {
          const key = String(typeof rule !== 'undefined' ? rule : '');
          if (key) mapCounts.set(key, Number(verdicts) || 0);
        });
      } else {
        (Array.isArray(data.alerts) ? data.alerts : []).forEach((a) => {
          const key = String(typeof a?.code !== 'undefined' ? a.code : '');
          if (key) mapCounts.set(key, (mapCounts.get(key) || 0) + alertCount(a));
        });
      }
      this.setState(prev => ({
        alerts: withKeys(unique),
        offlineLoading: false,
        detectionComplete: true,
        ruleCountsByCode: Object.fromEntries(mapCounts.entries()),
        // ruleVerdicts in status so the summary reflects offline runs too
        status: {
          ...(prev.status || {}),
          ruleVerdicts: Array.isArray(data.ruleVerdicts) ? data.ruleVerdicts : (prev.status?.ruleVerdicts || []),
        },
      }));
    } catch (e) {
      if (isAbort(e)) return;
      notify.error(`Offline detection failed: ${e.message}`, 'Error');
      this.setState({ offlineLoading: false });
    }
  }

  /**
   * Queues the detection, follows its job, then reads the alerts of its session:
   * resolves to { alerts, count, total?, ruleVerdicts } (the reply itself when it was cached).
   */
  runOfflineDetection = async (pcapFile) => {
    if (this.offlineAbort) this.offlineAbort.abort();
    this.offlineAbort = new AbortController();
    const { signal } = this.offlineAbort;
    const started = await requestRuleOffline({
      pcapFile, wait: false, userRole: this.props.userRole, excludeRules: this.computeExcludeRules(),
    });
    if (!started.queued) return started; // shared result of a sample
    const job = await watchJob(QUEUES.rules, started.jobId, { signal });
    if (signal.aborted) return null;
    const alerts = await requestRuleAlerts(500, started.sessionId);
    return { ...alerts, ruleVerdicts: (job.result && job.result.ruleVerdicts) || [] };
  }

  // ---------------------------------------------------------------- render

  /** Occurrences of a non-aggregated alert: its rule's verdicts, else the per-rule count. */
  countOf = (row) => {
    const verdicts = (this.state.status?.ruleVerdicts || []).find(r => Number(r.rule) === Number(row.code));
    const val = verdicts ? Number(verdicts.verdicts) : NaN;
    if (val > 0) return val;
    const key = String(typeof row?.code !== 'undefined' ? row.code : '');
    const fb = key ? this.state.ruleCountsByCode[key] : undefined;
    return (typeof fb === 'number' && !isNaN(fb)) ? fb : '';
  }

  getColumns = () => {
    const canAsk = !!this.props.userRole?.isAdmin;
    if (this.columnsCache.canAsk !== canAsk) {
      this.columnsCache = { canAsk, columns: alertColumns({ countOf: this.countOf, canAsk, onAsk: this.onAssistantExplain }) };
    }
    return this.columnsCache.columns;
  }

  handleModeChange = (value) => {
    if (value === 'online' && !this.props.canPerformOnlineActions) {
      message.warning('Administrator privileges required for online rule-based detection');
      return;
    }
    this.setState(prev => ({
      mode: value,
      alerts: [],
      alertSeries: [],
      ruleCountsByCode: {},
      detectionComplete: false,
      status: { ...(prev.status || {}), ruleVerdicts: [] },
      ...(value === 'online' ? { pcapFile: null, offlineLoading: false } : { iface: null }),
    }));
  }

  renderOnlineSelector() {
    const { interfacesOptions, iface, onlineRunning } = this.state;
    return (
      <Field label="Interface" required>
        <Tooltip title="Select a network interface to run rule-based detection online.">
          <Select
            data-testid="rules-interface"
            placeholder="Select a network interface ..."
            options={interfacesOptions}
            value={iface}
            onChange={(v) => {
              // Always clear existing alerts and charts when the interface changes or is cleared
              this.setState(prev => ({
                iface: v,
                alerts: [],
                alertSeries: [],
                detectionComplete: false,
                status: { ...(prev.status || {}), ruleVerdicts: [] },
              }));
            }}
            showSearch allowClear
            style={{ width: 300 }}
            disabled={onlineRunning}
          />
        </Tooltip>
      </Field>
    );
  }

  renderOnlineActions() {
    const { iface, onlineRunning, starting, stopping } = this.state;
    return (
      <Space>
        <GatedButton need="admin"
          data-testid="rules-start"
          type="primary"
          icon={<PlayCircleOutlined />}
          onClick={this.handleStartOnline}
          loading={starting}
          disabled={onlineRunning || !iface}
        >
          Start
        </GatedButton>
        <Button
          data-testid="rules-stop"
          icon={<StopOutlined />}
          onClick={this.handleStopOnline}
          loading={stopping}
          disabled={!onlineRunning}
        >
          Stop
        </Button>
        <StatusTag status={onlineRunning ? 'running' : 'stopped'} />
      </Space>
    );
  }

  renderOfflineSelector() {
    const { pcapFile, wasUploaded, offlineLoading } = this.state;
    const { pcapFiles, reloadPcaps } = this.props;
    return (
      <>
        <Field label="PCAP file" required>
          <PcapPicker
            testId="rules-pcap-picker"
            pcaps={pcapFiles}
            value={pcapFile}
            uploaded={wasUploaded}
            canUpload={this.props.isSignedIn}
            disabled={offlineLoading}
            purpose="detection"
            onChange={(value) => this.setState({ ...this.emptyDetection(), pcapFile: value, wasUploaded: false })}
            onClear={() => this.setState({ ...this.emptyDetection(), pcapFile: null, wasUploaded: false })}
            onUploaded={(name) => {
              this.setState({ ...this.emptyDetection(), pcapFile: name, wasUploaded: true });
              reloadPcaps();
            }}
          />
        </Field>
        <Button
          data-testid="rules-detect"
          type="primary"
          icon={<PlayCircleOutlined />}
          onClick={this.handleOfflineDetect}
          loading={offlineLoading}
          disabled={!pcapFile || offlineLoading}
        >
          Detect
        </Button>
      </>
    );
  }

  renderRulesButton() {
    const { rules, enabledRuleIds } = this.state;
    const usingAll = enabledRuleIds.length === 0 || enabledRuleIds.length === rules.length;
    return (
      <Button data-testid="rules-open-drawer" icon={<UnorderedListOutlined />} onClick={() => this.setState({ rulesDrawerOpen: true })}>
        {usingAll ? `Rules: all ${rules.length}` : `Rules: ${enabledRuleIds.length} of ${rules.length}`}
      </Button>
    );
  }

  renderAlertChart() {
    const series = this.state.alertSeries;
    if (this.state.mode !== 'online' || series.length === 0) return null;
    const times = series.map(p => Number(p.time) || 0);
    const spanMs = Math.max(1, Math.max(...times) - Math.min(...times));
    // aim for 6-12 ticks depending on the span
    const tickCount = spanMs <= 15000 ? 6 : spanMs <= 30000 ? 8 : spanMs <= 60000 ? 10 : 12;
    return (
      <Panel title="Real-time Alert Distribution" description="Number of alerts over time">
        <Line
          data={series}
          xField="time"
          yField="count"
          height={260}
          smooth
          padding={[16, 24, 40, 48]}
          xAxis={{ type: 'time', tickCount, label: { autoHide: true } }}
          yAxis={{ label: { formatter: v => String(v) }, title: { text: 'Number of alerts' } }}
          tooltip={{ showMarkers: true }}
          meta={{ time: { type: 'time', mask: 'HH:mm:ss' } }}
          point={{ size: 3 }}
          animation
        />
      </Panel>
    );
  }

  render() {
    const { alerts, mode, onlineRunning, offlineLoading } = this.state;
    const ruleVerdicts = Array.isArray(this.state.status?.ruleVerdicts) ? this.state.status.ruleVerdicts : [];
    let rulesCount = ruleVerdicts.length;
    let verdictsTotal = ruleVerdicts.reduce((sum, r) => sum + Number(r && r.verdicts ? r.verdicts : 0), 0);
    // Fallback where ruleVerdicts are unavailable: derive from alerts
    if (!rulesCount && alerts.length > 0) {
      const uniqueRules = new Set(alerts.map(a => String(a && typeof a.code !== 'undefined' ? a.code : '')));
      uniqueRules.delete('');
      rulesCount = uniqueRules.size;
    }
    if (!verdictsTotal) verdictsTotal = alerts.reduce((sum, a) => sum + alertCount(a), 0);
    const busy = onlineRunning || offlineLoading;

    return (
      <PageLayout pageTitle="Rule-based Detection" pageSubTitle="Detect anomalies using predefined rules using mmt-security">

        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Flex gap={16} wrap="wrap" align="center">
            <Field label="Mode">
              <ModeSwitch
                testId="rules-mode"
                value={mode}
                canOnline={this.props.canPerformOnlineActions}
                onChange={this.handleModeChange}
                disabled={busy}
              />
            </Field>
            {mode === 'offline' ? this.renderOfflineSelector() : this.renderOnlineSelector()}
            {mode === 'online' && this.renderOnlineActions()}
            {this.renderRulesButton()}
          </Flex>
          <RulesDrawer
            open={this.state.rulesDrawerOpen}
            onClose={() => this.setState({ rulesDrawerOpen: false })}
            rules={this.state.rules}
            rulesLoading={this.state.rulesLoading}
            enabledRuleIds={this.state.enabledRuleIds}
            disabled={busy}
            canEdit={this.props.isAdmin && this.state.ruleEditingEnabled}
            editingEnabled={this.state.ruleEditingEnabled}
            isSignedIn={this.props.isSignedIn}
            useRulesInput={this.state.useRulesInput}
            onUseRulesInputChange={(v) => {
              // Emptying the box (incl. the clear "x") immediately shows all rules.
              if (!v.trim()) this.resetUseRules();
              else this.setState({ useRulesInput: v });
            }}
            onApply={this.applyUseRules}
            onReset={this.resetUseRules}
            onViewXml={this.handleViewRuleXml}
            onEdit={this.handleOpenEditRule}
            onDelete={this.handleDeleteRule}
            onAdd={() => this.setState({ addRuleModal: { ...CLOSED_ADD, visible: true } })}
          />
        </Panel>

        <SectionTitle>Rule-based Alerts</SectionTitle>

        {this.state.detectionComplete && (
          <Panel
            title="Detection Statistics"
            description={mode === 'offline' ? `PCAP file ${this.state.pcapFile || 'N/A'}` : `Interface ${this.state.iface || 'N/A'}`}
          >
            <StatTiles testId="rules-stats" style={{ marginBottom: 0 }} items={[
              { label: 'Rules Triggered', value: rulesCount, color: rulesCount > 0 ? colors.error : colors.success, testId: 'rules-stat-triggered' },
              { label: 'Total Alerts', value: verdictsTotal, color: verdictsTotal > 0 ? colors.error : colors.success, testId: 'rules-stat-alerts' },
            ]} />
          </Panel>
        )}

        {this.renderAlertChart()}

        <Panel>
          <div data-testid="rules-alerts">
            <Table
              dataSource={alerts}
              columns={this.getColumns()}
              size="small"
              style={{ width: '100%' }}
              scroll={{ x: 'max-content' }}
              pagination={{ pageSize: 10, showSizeChanger: true }}
            />
          </div>
        </Panel>

        <AssistantModal
          open={this.state.assistantModalVisible}
          loading={this.state.assistantLoading}
          text={this.state.assistantText}
          onClose={() => this.setState({ assistantModalVisible: false })}
        />
        <RuleXmlModal modal={this.state.ruleXmlModal} onClose={() => this.setState({ ruleXmlModal: CLOSED_XML })} />
        <AddRuleModal
          modal={this.state.addRuleModal}
          onChange={(patch) => this.setState(p => ({ addRuleModal: { ...p.addRuleModal, ...patch } }))}
          onCancel={() => this.setState({ addRuleModal: CLOSED_ADD })}
          onOk={this.handleAddRule}
        />
        <EditRuleModal
          modal={this.state.editRuleModal}
          onChange={(patch) => this.setState(p => ({ editRuleModal: { ...p.editRuleModal, ...patch } }))}
          onCancel={() => this.setState({ editRuleModal: CLOSED_EDIT })}
          onOk={this.handleSaveEditRule}
        />
      </PageLayout>
    );
  }
}

// Wrap with role check
const RulesPageWithRole = (props) => {
  const userRole = useUserRole();
  const { pcaps, reload } = usePcapList(userRole.isLoaded);
  return (
    <RulesPage
      {...props}
      userRole={userRole}
      canPerformOnlineActions={userRole.canPerformOnlineActions}
      isAdmin={userRole.isAdmin}
      isSignedIn={userRole.isSignedIn}
      pcapFiles={pcaps}
      reloadPcaps={reload}
    />
  );
};

export default RulesPageWithRole;
