import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { Button, Alert, Progress, message } from 'antd';
import { ApartmentOutlined, ApiOutlined } from '@ant-design/icons';
import { SERVER_URL } from '../constants';
import { useUserRole } from '../hooks/useUserRole';
import usePcapList from '../hooks/usePcapList';
import { EmptyState, Field, Panel, SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { formatBytes } from '../utils';
import { isAbort, pollUntil } from '../utils/jobs';
import { runDpiAndWait } from '../utils/dpi';
import { KEYS, setItem, takeItem } from '../utils/storage';
import { goTo } from "../utils/navigation";
import PcapPicker from "../components/PcapPicker";
import * as networkSections from "./network/sections";

const EMPTY_RESULTS = {
  topUsers: [],
  geoLocations: [],
  topologyData: { nodes: [], edges: [] },
  topLinks: [],
};

/** GET /api/network/analysis: { data } or { needsDpi } (no DPI report for this PCAP yet). */
async function fetchNetworkAnalysis(pcap, signal) {
  const res = await fetch(`${SERVER_URL}/api/network/analysis?pcap=${encodeURIComponent(pcap)}`, { signal });
  const body = await res.json().catch(() => ({}));
  if (res.ok) return { data: body };
  // 404 = no DPI report for this PCAP (code DPI_REQUIRED)
  if (res.status === 404 && (!body.code || body.code === 'DPI_REQUIRED')) return { needsDpi: true };
  const err = new Error(body.error || body.message || `Failed to load network data (${res.status})`);
  err.httpStatus = res.status;
  throw err;
}

const resultsOf = (data) => ({
  topUsers: data.topUsers || [],
  geoLocations: data.geoLocations || [],
  topologyData: data.topology || { nodes: [], edges: [] },
  topLinks: data.topLinks || [],
});

class NetworkPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      selectedPcap: null,
      uploadedPcapName: null,
      ...EMPTY_RESULTS,
      loading: false,
      dpiProgress: null, // null: no DPI run; number: % of the DPI run needed before the analysis
      error: null,
    };
    this.controller = new AbortController();
  }

  componentDidMount() {
    // PCAP handed over by the DPI page: analyse it at once
    const pendingPcap = takeItem(KEYS.networkPcap);
    const fromDPI = takeItem(KEYS.networkFromDPI);
    if (pendingPcap && fromDPI) {
      this.setState({ selectedPcap: pendingPcap }, () => this.loadNetworkData({ notifyLoaded: true }));
    }
  }

  componentWillUnmount() {
    this.controller.abort();
  }

  formatBytes = formatBytes; // used by the sections

  /** Loads the analysis; runs DPI first when the PCAP has no DPI report yet. */
  loadNetworkData = async ({ notifyLoaded = false } = {}) => {
    const { selectedPcap } = this.state;
    if (!selectedPcap || this.state.loading) return;
    const { signal } = this.controller;
    this.setState({ loading: true, error: null, dpiProgress: null });
    try {
      let result = await fetchNetworkAnalysis(selectedPcap, signal);
      if (result.needsDpi) {
        this.setState({ dpiProgress: 0 });
        notify.info('Running DPI Analysis', 'DPI analysis is being performed in the background. Network data will be available shortly.');
        await runDpiAndWait(selectedPcap, { signal, onProgress: (p) => this.setState({ dpiProgress: p }) });
        // The report can show up a moment after the run ends
        result = await pollUntil(async () => {
          const r = await fetchNetworkAnalysis(selectedPcap, signal);
          return r.needsDpi ? null : r;
        }, { intervalMs: 1000, maxIntervalMs: 2000, timeoutMs: 8000, signal })
          .catch((e) => { throw isAbort(e) ? e : new Error('The DPI analysis produced no report for this PCAP'); });
        notifyLoaded = true;
      }
      if (this.state.selectedPcap !== selectedPcap) return; // another PCAP was picked meanwhile
      this.setState({ ...resultsOf(result.data), loading: false, dpiProgress: null });
      if (notifyLoaded) notify.success('Network Analysis Loaded', `Showing network analysis for "${selectedPcap}"`);
    } catch (error) {
      if (isAbort(error)) return;
      console.error('[Network] Error loading network data:', error);
      this.setState({ error: error.message, loading: false, dpiProgress: null });
    }
  };

  handlePcapChange = (value) => {
    this.setState({
      selectedPcap: value || null,
      uploadedPcapName: null,
      ...(value ? {} : { ...EMPTY_RESULTS, error: null }),
    });
  };

  handleViewDPI = () => {
    const { selectedPcap } = this.state;
    if (!selectedPcap) {
      message.warning('Please select a PCAP file first');
      return;
    }
    setItem(KEYS.dpiPcap, selectedPcap);
    setItem(KEYS.dpiFromNetwork, 'true');
    notify.success('Navigating to DPI Analysis', `PCAP file "${selectedPcap}" will be loaded for DPI analysis.`);
    goTo('/dpi');
  };

  render() {
    const { selectedPcap, uploadedPcapName, loading, dpiProgress, error, topUsers, geoLocations, topologyData, topLinks } = this.state;
    const { pcapFiles, reloadPcaps } = this.props;
    const hasData = topUsers.length > 0 || geoLocations.length > 0 || topologyData.nodes.length > 0 || topLinks.length > 0;

    return (
      <PageLayout
        pageTitle="Network Analysis"
        pageSubTitle="Analyze network topology, geographic distribution, and communication patterns from DPI results"
      >
          <SectionTitle>Configuration</SectionTitle>

          <Panel>
            <Field label="PCAP file" required>
              <PcapPicker
                testId="network-pcap-picker"
                pcaps={pcapFiles}
                value={selectedPcap}
                uploaded={!!uploadedPcapName}
                canUpload={this.props.isSignedIn}
                disabled={loading}
                purpose="network analysis"
                selectStyle={{ width: 'auto', minWidth: 300, maxWidth: 500 }}
                onChange={this.handlePcapChange}
                onClear={() => this.setState({ uploadedPcapName: null, selectedPcap: null, ...EMPTY_RESULTS })}
                onUploaded={(name) => {
                  this.setState({ uploadedPcapName: name, selectedPcap: name });
                  reloadPcaps();
                }}
              >
                <Button
                  data-testid="network-view"
                  type="primary"
                  icon={<ApiOutlined />}
                  onClick={() => this.loadNetworkData()}
                  loading={loading}
                  disabled={!selectedPcap}
                >
                  View Network
                </Button>
                <Button
                  data-testid="network-view-dpi"
                  icon={<ApartmentOutlined />}
                  onClick={this.handleViewDPI}
                  disabled={!selectedPcap || loading}
                >
                  View DPI
                </Button>
              </PcapPicker>
            </Field>
            {dpiProgress !== null && (
              <div data-testid="network-dpi-progress" style={{ marginTop: 12, maxWidth: 480 }}>
                <Alert
                  type="info"
                  showIcon
                  message={`Analysing "${selectedPcap}" with DPI first (no report yet). This can take a few minutes.`}
                  description={<Progress percent={dpiProgress} size="small" status="active" />}
                />
              </div>
            )}
          </Panel>

          {error && (
            <Alert
              data-testid="network-error"
              message="Error"
              description={error}
              type="error"
              closable
              onClose={() => this.setState({ error: null })}
              style={{ marginBottom: 16 }}
            />
          )}

          <SectionTitle>Network Analysis Results</SectionTitle>

          {!hasData && !loading ? (
            <Panel>
              <EmptyState description="Select a PCAP file and click View Network" />
            </Panel>
          ) : (
            <div data-testid="network-results">
              <Panel title="Top Users" description="Most active IP addresses by data volume and packet count">
                {this.renderTopUsersTable()}
              </Panel>
              <Panel title="Geographic Distribution" description="Traffic distribution across countries and cities">
                {this.renderGeoLocationMap()}
              </Panel>
              <Panel title="Network Topology" description="Interactive visualization of network connections and nodes">
                {this.renderNetworkTopology()}
              </Panel>
              <Panel title="Top Communication Links" description="Most active communication pairs with protocol and traffic details">
                {this.renderTopLinksTable()}
              </Panel>
            </div>
          )}
      </PageLayout>
    );
  }
}

Object.assign(NetworkPage.prototype, networkSections);

// Wrap with role check
const NetworkPageWithRole = (props) => {
  const userRole = useUserRole();
  const { pcaps, reload } = usePcapList(userRole.isLoaded);
  return <NetworkPage {...props} isSignedIn={userRole.isSignedIn} pcapFiles={pcaps} reloadPcaps={reload} />;
};

export default NetworkPageWithRole;
