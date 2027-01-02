import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { Button, Flex, Space, message, Checkbox, Tooltip, Table, Typography } from 'antd';
import { DownloadOutlined, ApartmentOutlined, FolderOpenOutlined, SendOutlined } from '@ant-design/icons';
import { useUserRole } from '../hooks/useUserRole';
import usePcapList from '../hooks/usePcapList';
import { SERVER_URL, AD_FEATURES_DESCRIPTIONS } from '../constants';
import { requestExtractFeaturesQueued } from '../api';
import { buildAttackTable } from '../utils/attacksTable';
import { watchJob, isAbort, QUEUES } from '../utils/jobs';
import { KEYS, getMap, setItem, setMapEntry, takeItem } from '../utils/storage';
import FeatureCharts from '../components/FeatureCharts';
import FeatureDescriptions from '../components/FeatureDescriptions';
import { AccessNotice, EmptyState, Field, GatedButton, Panel, SectionTitle, StatTiles } from '../components/ui';
import notify from '../utils/notify';
import { goTo } from "../utils/navigation";
import PcapPicker from "../components/PcapPicker";

// Results of a previous extraction, cleared whenever the PCAP changes
const EMPTY_FEATURES = {
  featuresCsvText: '',
  featuresData: [],
  featuresColumns: [],
  featuresFileName: null,
  featuresSessionId: null,
  barCategoricalOptions: [],
};

const isMalwareColumn = (col) => String((col && col.title) || '').trim().toLowerCase().startsWith('malware');

/** State for an extracted features CSV: table rows/columns (built once) and chart options. */
function featuresState(csvText, fileName, sessionId) {
  const { rows, flowColumns } = buildAttackTable({ csvString: csvText, sortColumns: false });
  const columns = flowColumns || [];
  const keys = new Set(Object.keys((rows && rows[0]) || {}).filter((k) => k !== 'key'));
  return {
    featuresCsvText: csvText,
    featuresData: rows || [],
    featuresColumns: columns,
    featuresFileName: fileName,
    featuresSessionId: sessionId || null,
    // Categorical features present in the data, for the bar plot
    barCategoricalOptions: Object.entries(AD_FEATURES_DESCRIPTIONS)
      .filter(([name, meta]) => meta.type === 'categorical' && keys.has(name))
      .map(([name]) => name),
  };
}

/** Label of a features table: the malware column holds 1 (malicious) or 0 (normal); none = unlabelled. */
function detectLabel({ featuresData, featuresColumns }) {
  const col = featuresColumns.find(isMalwareColumn);
  if (!col || featuresData.length === 0) return 'none';
  const v = String(featuresData[0][col.dataIndex] ?? '').trim().toLowerCase();
  return ['1', '1.0', 'true', 'malicious'].includes(v) ? 'malicious' : 'normal';
}

const featureCount = (columns) => columns.filter((col) => col.dataIndex !== 'key').length;

class FeaturesPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      uploadedPcapName: null,
      // Track if current PCAP was uploaded (vs selected from list or loaded from DPI)
      wasUploaded: false,
      // Optional label selection: 'none' | 'normal' | 'malicious'
      labelChoice: 'none',
      featuresLoading: false,
      featuresProgress: null, // % of the queued extraction job
      ...EMPTY_FEATURES,
    };
    this.controller = new AbortController();
  }

  componentDidMount() {
    this.restoreFromDPI().catch((e) => console.error('[Features] restore failed:', e));
  }

  componentWillUnmount() {
    this.controller.abort();
  }

  /** PCAP handed over by the DPI page: show its previous features if any, else just select it. */
  restoreFromDPI = async () => {
    const pendingPcap = takeItem(KEYS.featuresPcap);
    takeItem(KEYS.featuresFromDPI);
    if (!pendingPcap) return;
    this.setState({ uploadedPcapName: pendingPcap, wasUploaded: false });

    const reportId = getMap(KEYS.pcapToReport)[pendingPcap];
    if (reportId) {
      try {
        const response = await fetch(`${SERVER_URL}/api/features/retrieve/${encodeURIComponent(reportId)}`, { signal: this.controller.signal });
        const result = response.ok ? await response.json() : null;
        if (result && result.csvContent && this.state.uploadedPcapName === pendingPcap) {
          const next = featuresState(result.csvContent, result.csvFile || `${pendingPcap}.features.csv`, result.sessionId);
          this.setState({ ...next, labelChoice: detectLabel(next) });
          notify.success('Features Restored', `Loaded previously extracted features for "${pendingPcap}" (${next.featuresData.length} flows, ${featureCount(next.featuresColumns)} features)`);
          return;
        }
      } catch (e) {
        if (isAbort(e)) return;
        console.error('[Features] Error retrieving previous features:', e);
      }
    }
    notify.info('PCAP Loaded from DPI', `Ready to extract features from "${pendingPcap}"`);
  };

  handleViewDPI = () => {
    const { uploadedPcapName } = this.state;
    if (!uploadedPcapName) return;
    setItem(KEYS.dpiPcap, uploadedPcapName);
    notify.success('Navigating to DPI', `PCAP file "${uploadedPcapName}" will be loaded for deep packet inspection.`);
    goTo('/dpi');
  };

  handleExtractFeatures = async () => {
    const { uploadedPcapName, labelChoice } = this.state;
    if (!uploadedPcapName) {
      message.warning('Please upload a PCAP first');
      return;
    }
    const { signal } = this.controller;
    this.setState({ featuresLoading: true, featuresProgress: 0, ...EMPTY_FEATURES });
    notify.info('Extracting Features', `Processing "${uploadedPcapName}"...`);
    try {
      const isMalicious = labelChoice === 'malicious' ? true : labelChoice === 'normal' ? false : undefined;
      // Queued: the page follows the job instead of holding one request open for minutes
      const { jobId } = await requestExtractFeaturesQueued({ pcapFile: uploadedPcapName, isMalicious });
      const status = await watchJob(QUEUES.features, jobId, {
        signal,
        onProgress: (s) => {
          const p = Number(s && s.progress);
          if (Number.isFinite(p)) this.setState({ featuresProgress: Math.round(p) });
        },
      });
      const result = status.result || {};
      if (!result.csvContent) throw new Error('No features CSV returned');
      // Without a label the server leaves out the malware column
      const next = featuresState(result.csvContent, result.csvFile || `${uploadedPcapName}.features.csv`, result.sessionId);
      this.setState({ ...next, featuresLoading: false, featuresProgress: null });
      // PCAP -> report, so Predict Offline and a later visit reuse it without re-running MMT
      if (result.sessionId) setMapEntry(KEYS.pcapToReport, uploadedPcapName, `report-${result.sessionId}`);
      notify.success('Feature extraction completed', `Extracted ${next.featuresData.length} flows with ${featureCount(next.featuresColumns)} features from "${uploadedPcapName}"`);
    } catch (e) {
      if (isAbort(e)) return;
      console.error('[Features] extraction failed:', e);
      message.error(e.message || 'Feature extraction failed');
      this.setState({ featuresLoading: false, featuresProgress: null });
    }
  };

  downloadExtractedCsv = () => {
    const { featuresCsvText, featuresFileName } = this.state;
    if (!featuresCsvText) return;
    const blob = new Blob([featuresCsvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', featuresFileName || 'features.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  goToPredict = () => {
    const { uploadedPcapName, featuresSessionId } = this.state;
    if (uploadedPcapName) setItem(KEYS.predictPcap, uploadedPcapName);
    if (featuresSessionId) setItem(KEYS.predictReportId, `report-${featuresSessionId}`);
    goTo('/predict');
  };

  toggleLabel = (label, checked) => {
    this.setState((prev) => ({ labelChoice: checked ? label : (prev.labelChoice === label ? 'none' : prev.labelChoice) }));
  };

  render() {
    const {
      uploadedPcapName, featuresLoading, featuresProgress, featuresData, featuresCsvText, featuresColumns,
      barCategoricalOptions, labelChoice, wasUploaded,
    } = this.state;
    const { pcapFiles, reloadPcaps } = this.props;
    const hasFeatures = featuresData.length > 0;
    // Only allow Predict Offline after feature extraction has produced results
    const featuresReady = !featuresLoading && (hasFeatures || !!featuresCsvText);
    const busyTitle = featuresLoading ? 'Please wait for feature extraction to complete' : '';

    return (
      <PageLayout pageTitle="Feature Extraction" pageSubTitle="Upload a PCAP and extract features">
        <AccessNotice need="signin" action="upload PCAPs and extract features" browse={false} />

        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Flex gap={16} wrap="wrap" align="center">
            <Field label="PCAP file" required>
              <PcapPicker
                testId="features-pcap-picker"
                pcaps={pcapFiles}
                value={uploadedPcapName}
                uploaded={wasUploaded}
                canUpload={this.props.isSignedIn}
                disabled={featuresLoading}
                purpose="feature extraction"
                selectStyle={{ width: 250 }}
                onChange={(value) => {
                  this.setState({ uploadedPcapName: value, wasUploaded: false, ...EMPTY_FEATURES });
                  if (!value) reloadPcaps();
                }}
                onClear={() => {
                  this.setState({ uploadedPcapName: null, wasUploaded: false, ...EMPTY_FEATURES });
                  reloadPcaps();
                }}
                onUploaded={(name) => {
                  // A new file: drop the previous file's features so they can't be sent to Predict under its name
                  this.setState({ ...EMPTY_FEATURES, uploadedPcapName: name, wasUploaded: true });
                  reloadPcaps();
                }}
              />
            </Field>
            <Field label="Label">
              <Space size={6} data-testid="features-label">
                <Checkbox checked={labelChoice === 'normal'} onChange={(e) => this.toggleLabel('normal', e.target.checked)}>
                  Normal
                </Checkbox>
                <Checkbox checked={labelChoice === 'malicious'} onChange={(e) => this.toggleLabel('malicious', e.target.checked)}>
                  Malicious
                </Checkbox>
              </Space>
            </Field>
            <Space size="small" wrap>
              <GatedButton need="signin"
                data-testid="features-extract"
                type="primary"
                icon={<FolderOpenOutlined />}
                onClick={this.handleExtractFeatures}
                disabled={!uploadedPcapName || featuresLoading}
                loading={featuresLoading}
              >
                {featuresLoading && featuresProgress ? `Extracting ${featuresProgress}%` : 'Extract Features'}
              </GatedButton>
              <Button
                data-testid="features-view-dpi"
                icon={<ApartmentOutlined />}
                onClick={this.handleViewDPI}
                disabled={!uploadedPcapName || featuresLoading}
                title={busyTitle}
              >
                View DPI
              </Button>
              <GatedButton need="signin"
                data-testid="features-predict"
                icon={<SendOutlined />}
                disabled={!featuresReady}
                title={busyTitle}
                onClick={this.goToPredict}
              >
                Predict Offline
              </GatedButton>
            </Space>
          </Flex>
        </Panel>

        <SectionTitle>Extracted Features</SectionTitle>

        {hasFeatures && (
          <StatTiles
            testId="features-stats"
            items={[
              { label: 'PCAP File', value: <Typography.Text ellipsis style={{ fontSize: 'inherit', maxWidth: '100%' }}>{uploadedPcapName || 'N/A'}</Typography.Text> },
              { label: 'Extracted Flows', value: featuresData.length, testId: 'features-stat-flows' },
              { label: 'Features', value: featureCount(featuresColumns), testId: 'features-stat-features' },
            ]}
          />
        )}

        <Panel
          title="Features Table"
          description="Tabular view of all extracted features for each network flow"
          extra={
            <Tooltip title="Download extracted features CSV">
              <Button data-testid="features-download" icon={<DownloadOutlined />} disabled={!featuresCsvText} onClick={this.downloadExtractedCsv}>
                Download Features CSV
              </Button>
            </Tooltip>
          }
        >
          {!featuresLoading && !hasFeatures ? (
            <EmptyState description="Select a PCAP file and click Extract Features" />
          ) : (
            <div data-testid="features-table">
              <Table
                dataSource={featuresData}
                columns={featuresColumns}
                size="small"
                loading={featuresLoading}
                scroll={{ x: 'max-content' }}
                pagination={{ pageSize: 10, showTotal: (total) => `Total ${total} flows` }}
              />
            </div>
          )}
        </Panel>

        {hasFeatures && (
          <>
            <Panel title="Feature Descriptions" description="Detailed metadata and explanations for each extracted feature">
              <FeatureDescriptions data={featuresData} showTitle={false} />
            </Panel>

            <FeatureCharts
              data={featuresData}
              barFeatureOptions={barCategoricalOptions}
              restrictBarToOptionsOnly={true}
            />
          </>
        )}
      </PageLayout>
    );
  }
}

const FeaturesPageWithRole = (props) => {
  const userRole = useUserRole();
  const { pcaps, reload } = usePcapList(userRole.isLoaded);
  return (
    <FeaturesPage
      {...props}
      userRole={userRole}
      isSignedIn={userRole.isSignedIn}
      pcapFiles={pcaps}
      reloadPcaps={reload}
    />
  );
};

export default FeaturesPageWithRole;
