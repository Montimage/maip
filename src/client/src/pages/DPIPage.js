import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { Button, Select, Row, Col, Flex, Space, Tabs, Typography, message } from 'antd';
import { StopOutlined, FolderOpenOutlined, ApartmentOutlined, ApiOutlined } from '@ant-design/icons';
import { SERVER_URL } from '../constants';
import { apiError } from '../api';
import { useUserRole } from '../hooks/useUserRole';
import usePcapList from '../hooks/usePcapList';
import { EmptyState, ErrorAlert, Field, GatedButton, ModeSwitch, Panel, SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { formatBytes } from '../utils';
import { isAbort, pollUntil } from '../utils/jobs';
import { startOfflineDpi, waitForDpiRun } from '../utils/dpi';
import { KEYS, getMap, setItem, takeItem } from '../utils/storage';
import { goTo } from "../utils/navigation";
import PcapPicker from "../components/PcapPicker";
import * as protocolsSections from "./dpi/protocols";
import * as conversationsSections from "./dpi/conversations";
import * as trafficSections from "./dpi/traffic";

const { Option } = Select;

// Results of an analysis, cleared when the traffic source changes or a new run starts
const EMPTY_DATA = {
  hierarchyData: [],
  trafficData: [],
  statistics: null,
  conversations: [],
  packetSizes: [],
  selectedProtocols: ['ETHERNET'],
  lastUpdate: null,
};

const ONLINE_POLL_MS = 3000;
// 404 answers of GET /api/dpi/data while a live capture has not written its first report yet
const WAITING_RE = /waiting|empty|No CSV|Output directory/i;

const toTree = (hierarchy) => (hierarchy || []).map((node) => ({
  title: node.name,
  key: node.name,
  packets: node.packets,
  dataVolume: node.dataVolume,
  children: node.children && node.children.length > 0 ? toTree(node.children) : undefined,
}));

/** GET /api/dpi/data of a session (the live capture without sessionId). Rejects with err.httpStatus. */
async function fetchDpiData(sessionId, signal) {
  const url = sessionId
    ? `${SERVER_URL}/api/dpi/data?sessionId=${encodeURIComponent(sessionId)}`
    : `${SERVER_URL}/api/dpi/data`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw await apiError(res);
  return res.json();
}

/** Next state from a /data answer. Online: the server sends new traffic windows only (appended). */
const mergeData = (prev, data, mode) => {
  const tree = toTree(data.hierarchy);
  const incoming = Array.isArray(data.trafficData) ? data.trafficData : [];
  let trafficData = prev.trafficData;
  if (mode === 'online') {
    if (incoming.length > 0) trafficData = prev.trafficData.length === 0 ? incoming : [...prev.trafficData, ...incoming];
  } else if (Array.isArray(data.trafficData)) {
    trafficData = incoming;
  }
  let lastUpdate = data.lastUpdate || null;
  const maxTs = trafficData.reduce((m, d) => Math.max(m, d.time || d.timestamp || 0), 0);
  if (maxTs > 0) lastUpdate = new Date(maxTs * 1000).toISOString();
  const keep = (next, current) => (Array.isArray(next) && next.length > 0 ? next : current);
  return {
    hierarchyData: tree.length > 0 ? tree : prev.hierarchyData,
    trafficData,
    statistics: data.statistics || null,
    conversations: keep(data.conversations, prev.conversations),
    packetSizes: keep(data.packetSizes, prev.packetSizes),
    lastUpdate,
  };
};

class DPIPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      mode: 'offline', // 'offline' or 'online'
      interfaces: [],
      selectedPcap: null,
      selectedInterface: null,
      uploadedPcapName: null,
      ...EMPTY_DATA,
      metricType: 'dataVolume',
      showDirectional: false, // In/Out flow view
      // Status
      isRunning: false, // offline: run queued/in progress; online: live capture running
      sessionId: null,
      loading: false, // a request started by the user is in flight (start, restore)
      progress: null, // % of the offline run
      waitingForData: false, // live capture started, no report yet
      error: null,
    };
    this.controller = new AbortController(); // page lifetime
    this.run = null; // AbortController of the current run / live poll loop
  }

  componentDidMount() {
    if (this.props.canPerformOnlineActions) this.loadInterfaces();
    const pendingPcap = takeItem(KEYS.dpiPcap);
    const fromNetwork = takeItem(KEYS.dpiFromNetwork) === 'true';
    const task = pendingPcap ? this.restorePcap(pendingPcap, fromNetwork) : this.restoreLiveSession();
    task.catch((e) => { if (!isAbort(e)) console.error('[DPI] restore failed:', e); });
  }

  componentDidUpdate(prevProps) {
    if (!prevProps.canPerformOnlineActions && this.props.canPerformOnlineActions) {
      this.loadInterfaces();
      if (!this.state.isRunning && !this.state.selectedPcap) {
        this.restoreLiveSession().catch((e) => { if (!isAbort(e)) console.error('[DPI] restore failed:', e); });
      }
    }
  }

  componentWillUnmount() {
    this.controller.abort();
    if (this.run) this.run.abort();
  }

  /** New run scope: aborts the previous run / poll loop; aborted with the page too. */
  newRun = () => {
    if (this.run) this.run.abort();
    this.run = new AbortController();
    if (this.controller.signal.aborted) this.run.abort(); // page already left (componentWillUnmount aborts this.run)
    return this.run.signal;
  };

  formatBytes = formatBytes; // used by the sections

  getDataVolumeScale = (data) => {
    if (!data || data.length === 0) return { scale: 1, unit: 'B' };
    const maxValue = data.reduce((m, d) => Math.max(m, d.value || 0), -Infinity);
    const k = 1024;
    if (maxValue >= k * k * k) return { scale: k * k * k, unit: 'GB' };
    if (maxValue >= k * k) return { scale: k * k, unit: 'MB' };
    if (maxValue >= k) return { scale: k, unit: 'KB' };
    return { scale: 1, unit: 'B' };
  };

  loadInterfaces = async () => {
    try {
      const response = await fetch(`${SERVER_URL}/api/dpi/interfaces`, { signal: this.controller.signal });
      if (!response.ok) return;
      const data = await response.json();
      const interfaces = Array.isArray(data && data.interfaces) ? data.interfaces : [];
      this.setState((prev) => ({
        interfaces,
        selectedInterface: prev.selectedInterface || interfaces[0] || null,
      }));
    } catch (error) {
      if (!isAbort(error)) console.error('[DPI] Error loading interfaces:', error);
    }
  };

  /** Admins: a live capture already running (started earlier or by another admin) is shown and can be stopped. */
  restoreLiveSession = async () => {
    const response = await fetch(`${SERVER_URL}/api/dpi/status`, { signal: this.controller.signal });
    if (!response.ok) return;
    const data = (await response.json()) || {};
    // Non-admins always get mmtRunning:false (other users' runs are not reported)
    if (data.mode !== 'online' || !(data.isRunning && data.mmtRunning)) return;
    if (this.state.isRunning || this.state.selectedPcap) return; // the user started something meanwhile
    this.setState({
      ...EMPTY_DATA,
      mode: 'online',
      isRunning: true,
      sessionId: data.sessionId || null,
      selectedInterface: data.interface || this.state.selectedInterface,
    }, this.pollOnline);
    notify.info('DPI Session Active', 'Online DPI analysis is running.');
  };

  /**
   * PCAP handed over by the Network or Features page: show its previous analysis if this
   * browser ran one that the server still has, otherwise analyse it.
   */
  restorePcap = async (pcap, fromNetwork) => {
    this.setState({ ...EMPTY_DATA, mode: 'offline', selectedPcap: pcap, uploadedPcapName: null, error: null });
    const savedSessionId = getMap(KEYS.dpiSessions)[pcap];
    if (savedSessionId) {
      const signal = this.newRun();
      this.setState({ loading: true, sessionId: savedSessionId });
      try {
        const res = await fetch(`${SERVER_URL}/api/dpi/status?sessionId=${encodeURIComponent(savedSessionId)}`, { signal });
        const status = res.ok ? await res.json() : null;
        if (status && !status.failed) {
          if (status.isRunning) {
            this.setState({ isRunning: true });
            await waitForDpiRun({ sessionId: savedSessionId }, { signal });
          }
          const data = await fetchDpiData(savedSessionId, signal);
          this.setState((prev) => ({ ...mergeData(prev, data, 'offline'), isRunning: false, loading: false }));
          notify.success('DPI Results Restored', `Showing previous DPI analysis for "${pcap}"`);
          return;
        }
      } catch (e) {
        if (isAbort(e)) return;
        console.warn('[DPI] previous session unavailable:', e.message);
      }
      this.setState({ loading: false, isRunning: false, sessionId: null });
    }
    if (!fromNetwork) notify.info('Auto-starting DPI Analysis', `Automatically analyzing "${pcap}" with DPI...`);
    await this.startOffline(pcap); // explicit: the state above may not be applied yet
  };

  toggleProtocolSelection = (protocol) => {
    const { selectedProtocols } = this.state;
    if (selectedProtocols.includes(protocol)) {
      this.setState({ selectedProtocols: selectedProtocols.filter((p) => p !== protocol) });
    } else if (selectedProtocols.length >= 5) {
      message.warning('Maximum 5 protocols can be selected');
    } else {
      this.setState({ selectedProtocols: [...selectedProtocols, protocol] });
    }
  };

  startAnalysis = async () => {
    const { mode } = this.state;
    if (mode === 'online' && !this.props.canPerformOnlineActions) {
      message.error('Administrator privileges required for online DPI analysis');
      this.setState({ mode: 'offline' });
      return;
    }
    if (mode === 'offline') await this.startOffline(this.state.selectedPcap);
    else await this.startOnline();
  };

  /** Offline: queue the run, follow it, then fetch its results once. */
  startOffline = async (selectedPcap) => {
    if (!selectedPcap) return;
    const signal = this.newRun();
    this.setState({ ...EMPTY_DATA, loading: true, isRunning: true, error: null, progress: 0, sessionId: null });
    try {
      const started = await startOfflineDpi(selectedPcap, { signal });
      this.setState({ sessionId: started.sessionId });
      notify.info('DPI Analysis Started', `Analyzing "${selectedPcap}"...`, { duration: 2 });
      await waitForDpiRun(started, { signal, onProgress: (progress) => this.setState({ progress }) });
      const data = await fetchDpiData(started.sessionId, signal);
      this.setState((prev) => ({ ...mergeData(prev, data, 'offline'), isRunning: false, loading: false, progress: null }));
    } catch (error) {
      if (isAbort(error)) return;
      console.error('[DPI] offline analysis failed:', error);
      this.setState({ error: error.message || 'DPI analysis failed', isRunning: false, loading: false, progress: null });
    }
  };

  startOnline = async () => {
    const { selectedInterface } = this.state;
    if (!selectedInterface) return;
    if (this.run) this.run.abort();
    this.setState({ ...EMPTY_DATA, loading: true, error: null });
    try {
      const response = await fetch(`${SERVER_URL}/api/dpi/start/online`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interface: selectedInterface }),
        signal: this.controller.signal,
      });
      if (!response.ok) throw await apiError(response);
      const data = await response.json();
      // the poll loop reads isRunning / sessionId: start it once they are applied
      this.setState({ isRunning: true, sessionId: data.sessionId || null, loading: false, waitingForData: true }, this.pollOnline);
      notify.info('DPI Analysis Started', `Analyzing traffic on interface "${selectedInterface}"...`, { duration: 2 });
    } catch (error) {
      if (isAbort(error)) return;
      console.error('[DPI] online start failed:', error);
      this.setState({ error: error.message || 'Failed to start analysis', loading: false });
    }
  };

  /** One poll loop for the live capture: every 3 s while running and the tab is visible; stopped by Stop. */
  pollOnline = () => {
    const signal = this.newRun();
    pollUntil(async () => {
      if (!this.state.isRunning) return true;
      return this.refreshOnline(signal);
    }, { intervalMs: ONLINE_POLL_MS, maxIntervalMs: ONLINE_POLL_MS, backoff: 1, timeoutMs: Infinity, signal })
      .catch((e) => { if (!isAbort(e)) console.error('[DPI] live poll stopped:', e); });
  };

  /** One live refresh; true once the capture is over. Never rejects except on abort. */
  refreshOnline = async (signal) => {
    try {
      const data = await fetchDpiData(this.state.sessionId, signal);
      const ended = !data.isRunning;
      this.setState((prev) => ({ ...mergeData(prev, data, 'online'), isRunning: !ended, waitingForData: false, error: null }));
      if (ended) notify.success('DPI Session Ended', 'The DPI analysis has been stopped.');
      return ended;
    } catch (error) {
      if (isAbort(error)) throw error;
      if (error.httpStatus === 404 && WAITING_RE.test(error.message)) {
        this.setState({ waitingForData: true });
        return false;
      }
      if (error.httpStatus === 404) { // session gone (stopped elsewhere, server restart)
        this.setState({ isRunning: false, waitingForData: false, error: error.message });
        return true;
      }
      this.setState({ error: error.message }); // transient: keep polling
      return false;
    }
  };

  stopAnalysis = async () => {
    if (this.run) this.run.abort();
    this.setState({ loading: true });
    try {
      const response = await fetch(`${SERVER_URL}/api/dpi/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: this.controller.signal,
      });
      if (!response.ok) throw await apiError(response);
      this.setState({ isRunning: false, waitingForData: false, loading: false, error: null });
      notify.success('DPI Stopped', 'The DPI analysis has been stopped successfully.');
    } catch (error) {
      if (isAbort(error)) return;
      console.error('[DPI] stop failed:', error);
      this.setState({ error: error.message || 'Failed to stop analysis', loading: false });
      if (this.state.isRunning && this.state.mode === 'online') this.pollOnline(); // still running: keep following it
    }
  };

  handOver = (path, pcapKey, fromKey, label) => {
    const { mode, selectedPcap } = this.state;
    if (mode !== 'offline') return;
    if (!selectedPcap) {
      message.warning('Please select a PCAP file first');
      return;
    }
    setItem(pcapKey, selectedPcap);
    setItem(fromKey, 'true');
    notify.success(`Navigating to ${label}`, `PCAP file "${selectedPcap}" will be loaded for ${label.toLowerCase()}.`);
    goTo(path);
  };

  handleExtractFeatures = () => this.handOver('/features', KEYS.featuresPcap, KEYS.featuresFromDPI, 'Feature Extraction');

  handleViewNetwork = () => this.handOver('/network', KEYS.networkPcap, KEYS.networkFromDPI, 'Network Analysis');

  renderStatusLine() {
    const { mode, isRunning, progress, waitingForData, lastUpdate } = this.state;
    if (mode === 'offline' && isRunning) {
      return (
        <Typography.Text type="secondary" data-testid="dpi-status">
          Analysing{progress ? ` (${progress}%)` : ''}...
        </Typography.Text>
      );
    }
    if (mode === 'online' && isRunning && waitingForData) {
      return <Typography.Text type="secondary" data-testid="dpi-status">Waiting for the first report...</Typography.Text>;
    }
    if (mode === 'online' && lastUpdate) {
      return <Typography.Text type="secondary" data-testid="dpi-status">Last update {new Date(lastUpdate).toLocaleTimeString()}</Typography.Text>;
    }
    return null;
  }

  render() {
    const {
      mode, interfaces, selectedPcap, selectedInterface, isRunning, loading,
      hierarchyData, trafficData, metricType, uploadedPcapName, statistics, error,
    } = this.state;
    const { pcapFiles, reloadPcaps, canPerformOnlineActions } = this.props;
    const hasData = hierarchyData.length > 0 || trafficData.length > 0 || !!statistics;
    const offlineOnly = (what) => (mode === 'online' ? `${what} is only available for offline PCAP analysis` : (isRunning ? 'Please wait for DPI analysis to complete' : ''));

    return (
      <PageLayout
        pageTitle="Deep Packet Inspection"
        pageSubTitle="Analyze network traffic with protocol hierarchy, statistics, and flow patterns using mmt-probe"
      >
          <SectionTitle>Configuration</SectionTitle>

          <Panel>
            <Flex gap={16} wrap="wrap" align="center">
              <Field label="Mode">
                <ModeSwitch
                  testId="dpi-mode"
                  value={mode}
                  canOnline={canPerformOnlineActions}
                  disabled={isRunning}
                  onChange={(value) => {
                    if (value === 'online' && !canPerformOnlineActions) {
                      message.warning('Administrator privileges required for online DPI analysis');
                      return;
                    }
                    this.setState({ mode: value, ...EMPTY_DATA, sessionId: null, error: null });
                  }}
                />
              </Field>
              <Field label={mode === 'offline' ? 'PCAP file' : 'Interface'} required>
                {mode === 'offline' ? (
                  <PcapPicker
                    testId="dpi-pcap-picker"
                    pcaps={pcapFiles}
                    value={selectedPcap}
                    uploaded={!!uploadedPcapName}
                    canUpload={this.props.isSignedIn}
                    disabled={isRunning}
                    purpose="DPI analysis"
                    selectStyle={{ width: 250 }}
                    onChange={(value) => this.setState({ selectedPcap: value, uploadedPcapName: null, sessionId: null, ...EMPTY_DATA })}
                    onClear={() => this.setState({ uploadedPcapName: null, selectedPcap: null, sessionId: null, ...EMPTY_DATA })}
                    onUploaded={(name) => {
                      this.setState({ uploadedPcapName: name, selectedPcap: name, sessionId: null, ...EMPTY_DATA });
                      reloadPcaps();
                    }}
                  />
                ) : (
                  <Select
                    data-testid="dpi-interface"
                    value={selectedInterface}
                    onChange={(value) => this.setState({ selectedInterface: value, ...EMPTY_DATA })}
                    style={{ width: 280 }}
                    disabled={isRunning}
                    allowClear
                    placeholder="Select a network interface..."
                  >
                    {interfaces.map(iface => (
                      <Option key={iface} value={iface}>{iface}</Option>
                    ))}
                  </Select>
                )}
              </Field>
              <Space size="small" wrap>
                <Button
                  data-testid="dpi-start"
                  type="primary"
                  icon={<ApartmentOutlined />}
                  onClick={this.startAnalysis}
                  loading={loading && !isRunning}
                  disabled={isRunning || (mode === 'offline' ? !selectedPcap : !selectedInterface)}
                >
                  View DPI
                </Button>
                {isRunning && mode === 'online' && (
                  <Button data-testid="dpi-stop" danger icon={<StopOutlined />} onClick={this.stopAnalysis} loading={loading}>
                    Stop
                  </Button>
                )}
                <Button
                  data-testid="dpi-view-network"
                  icon={<ApiOutlined />}
                  onClick={this.handleViewNetwork}
                  disabled={mode === 'online' || !selectedPcap || isRunning}
                  title={offlineOnly('Network analysis')}
                >
                  View Network
                </Button>
                <GatedButton need="signin"
                  data-testid="dpi-extract-features"
                  icon={<FolderOpenOutlined />}
                  onClick={this.handleExtractFeatures}
                  disabled={mode === 'online' || !selectedPcap || isRunning}
                  tooltip={offlineOnly('Feature extraction')}
                >
                  Extract Features
                </GatedButton>
              </Space>
              {this.renderStatusLine()}
            </Flex>
          </Panel>

          <ErrorAlert
            title="Deep packet inspection failed"
            error={error}
            action={<Button size="small" onClick={() => this.setState({ error: null })}>Dismiss</Button>}
          />

          {(selectedPcap || selectedInterface || hasData) && (
            <>
              <SectionTitle>Traffic Analysis</SectionTitle>

              {!hasData && !isRunning && !loading ? (
                <Panel>
                  <EmptyState description="Click View DPI to analyse the selected traffic" />
                </Panel>
              ) : (
              <div data-testid="dpi-results">
              {this.renderStatisticsSummary()}

              <Flex justify="space-between" align="center" gap={16} wrap="wrap" style={{ marginBottom: 16 }}>
                <Field label="Flow direction">
                  <Select
                    value={this.state.showDirectional ? 'directional' : 'combined'}
                    onChange={(value) => this.setState({ showDirectional: value === 'directional' })}
                    style={{ width: 160 }}
                  >
                    <Option value="combined">Combined</Option>
                    <Option value="directional">In/Out Flows</Option>
                  </Select>
                </Field>
                <Field label="Metric">
                  <Select
                    value={metricType}
                    onChange={(value) => this.setState({ metricType: value })}
                    style={{ width: 200 }}
                  >
                    <Option value="dataVolume">Data Volume</Option>
                    <Option value="packetCount">Packet Count</Option>
                    <Option value="packetRate">Packet Rate (pps)</Option>
                    <Option value="dataRate">Data Rate (Mbps)</Option>
                    <Option value="avgPacketSize">Avg Packet Size</Option>
                  </Select>
                </Field>
              </Flex>

              <Tabs
                destroyOnHidden
                items={[
                  {
                    key: 'overview',
                    label: 'Overview',
                    children: (
                      <Panel title="Protocol Timeline" description="Time series showing data volume or packet count trends across protocols">
                        {this.renderStackedAreaChart()}
                      </Panel>
                    ),
                  },
                  {
                    key: 'protocols',
                    label: 'Protocols',
                    children: (
                      <>
                        <Row gutter={16}>
                          <Col xs={24} lg={12}>
                            <Panel title="Protocol Hierarchy" description="Tree view of network protocols and their data volume distribution">
                              {this.renderProtocolHierarchy()}
                            </Panel>
                          </Col>
                          <Col xs={24} lg={12}>
                            <Panel title="Protocol Distribution" description="Pie chart showing the proportion of each protocol in total traffic">
                              {this.renderProtocolDistributionPie()}
                            </Panel>
                          </Col>
                        </Row>
                        <Panel title="Application Protocols" description="Distribution of application-layer protocols (HTTP, DNS, SSH, etc.)">
                          {this.renderApplicationProtocols()}
                        </Panel>
                      </>
                    ),
                  },
                  {
                    key: 'conversations',
                    label: 'Conversations',
                    children: (
                      <>
                        <Row gutter={16}>
                          <Col xs={24} lg={12}>
                            <Panel title="Top Conversations (IP Pairs)" description="Most active network conversations ranked by data volume or packet count">
                              {this.renderTopConversations()}
                            </Panel>
                          </Col>
                          <Col xs={24} lg={12}>
                            <Panel title="Top Talkers (Most Active IPs)" description="IP addresses generating the most network traffic">
                              {this.renderTopTalkers()}
                            </Panel>
                          </Col>
                        </Row>
                        <Panel title="Bidirectional Flows" description="Analysis of two-way communication patterns between network endpoints">
                          {this.renderBidirectionalFlow()}
                        </Panel>
                      </>
                    ),
                  },
                  {
                    key: 'packets',
                    label: 'Packets',
                    children: (
                      <Row gutter={16}>
                        <Col xs={24} lg={12}>
                          <Panel title="Port Distribution" description="Distribution of network traffic across different port numbers">
                            {this.renderPortDistribution()}
                          </Panel>
                        </Col>
                        <Col xs={24} lg={12}>
                          <Panel title="Packet Size Distribution" description="Histogram showing the distribution of packet sizes in the captured traffic">
                            {this.renderPacketSizeHistogram()}
                          </Panel>
                        </Col>
                      </Row>
                    ),
                  },
                ]}
              />
              </div>
              )}
            </>
          )}
      </PageLayout>
    );
  }
}

Object.assign(DPIPage.prototype, protocolsSections, conversationsSections, trafficSections);

// Wrap with role check
const DPIPageWithRole = (props) => {
  const userRole = useUserRole();
  const { canPerformOnlineActions, isSignedIn, isLoaded } = userRole;
  const { pcaps, reload } = usePcapList(isLoaded);
  return (
    <DPIPage
      {...props}
      canPerformOnlineActions={canPerformOnlineActions}
      isSignedIn={isSignedIn}
      pcapFiles={pcaps}
      reloadPcaps={reload}
    />
  );
};

export default DPIPageWithRole;
