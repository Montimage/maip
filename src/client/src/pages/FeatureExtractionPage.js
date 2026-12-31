import React, { Component } from 'react';
import LayoutPage from './LayoutPage';
import { Button, Card, Row, Col, Space, message, Checkbox, Statistic, Tooltip, Table, Typography } from 'antd';
import { DownloadOutlined, ApartmentOutlined, FolderOpenOutlined, FileTextOutlined, DatabaseOutlined, CheckCircleOutlined, SendOutlined } from '@ant-design/icons';
import Papa from 'papaparse';
import { connect } from 'react-redux';
import { useUserRole } from '../hooks/useUserRole';
import { SERVER_URL, AD_FEATURES_DESCRIPTIONS } from '../constants';
import { requestExtractFeatures } from '../api';
import { buildAttackTable } from '../utils/attacksTable';
import FeatureCharts from '../components/FeatureCharts';
import FeatureDescriptions from '../components/FeatureDescriptions';
import { SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { colors } from '../theme';
import { goTo } from "../utils/navigation";
import PcapPicker from "../components/PcapPicker";

// Results of a previous extraction, cleared whenever the PCAP changes
const EMPTY_FEATURES = {
  featuresCsvText: '',
  featuresData: [],
  featuresColumns: [],
  featuresFileName: null,
  featuresSessionId: null,
};

class FeatureExtractionPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      uploadedPcapName: null,
      pcapFiles: [],
      // Track if current PCAP was uploaded (vs selected from list or loaded from DPI)
      wasUploaded: false,
      // Optional label selection: 'none' | 'normal' | 'malicious'
      labelChoice: 'none',
      // Feature extraction results
      featuresLoading: false,
      featuresCsvText: '',
      featuresData: [],
      featuresFileName: null,
      featuresColumns: [],
      featuresSessionId: null,
      // When navigating to Predict Offline, disable upload to avoid changes mid-navigation
      disableUpload: false,
      // Track if loaded from DPI
      loadedFromDPI: false,
    };
  }

  async componentDidMount() {
    // Check if navigated from DPI page
    try {
      const pendingPcap = localStorage.getItem('pendingFeatureExtractionPcap');
      const fromDPI = localStorage.getItem('pendingFeatureExtractionFromDPI');
      if (pendingPcap) {
        // Check if there are previously extracted features for this PCAP
        try {
          const pcapToReportRaw = localStorage.getItem('pcapToReport');
          const pcapToReport = pcapToReportRaw ? JSON.parse(pcapToReportRaw) : {};
          const reportId = pcapToReport[pendingPcap];
          
          if (reportId) {
            // Try to retrieve previously extracted features
            const response = await fetch(`${SERVER_URL}/api/features/retrieve/${reportId}`);
            if (response.ok) {
              const result = await response.json();
              
              if (result && result.csvContent) {
                // Restore the features data
                const csvText = result.csvContent;
                const { rows, flowColumns } = buildAttackTable({ csvString: csvText, sortColumns: false });
                
                // Detect label choice based on presence of malware column
                let detectedLabelChoice = 'none';
                if (flowColumns && flowColumns.length > 0) {
                  const hasMalwareColumn = flowColumns.some(col => 
                    String(col.title || '').trim().toLowerCase().startsWith('malware')
                  );
                  // If malware column exists, we can't determine if it was 'normal' or 'malicious'
                  // Default to 'normal' as it's the safer choice
                  if (hasMalwareColumn) {
                    detectedLabelChoice = 'normal';
                  }
                }
                
                this.setState({ 
                  uploadedPcapName: pendingPcap,
                  loadedFromDPI: fromDPI === 'true',
                  disableUpload: true,
                  featuresCsvText: csvText,
                  featuresData: rows,
                  featuresColumns: flowColumns,
                  featuresFileName: result.csvFile || `${pendingPcap}.features.csv`,
                  featuresSessionId: result.sessionId || null,
                  featuresLoading: false,
                  labelChoice: detectedLabelChoice,
                  wasUploaded: false, // Explicitly set to false for DPI-loaded files
                });
                
                localStorage.removeItem('pendingFeatureExtractionPcap');
                localStorage.removeItem('pendingFeatureExtractionFromDPI');
                
                // Calculate actual feature count (excluding 'key' field)
                const actualFeatureCount = flowColumns.filter(col => col.dataIndex !== 'key').length;
                
                notify.success('Features Restored', `Loaded previously extracted features for "${pendingPcap}" (${rows.length} flows, ${actualFeatureCount} features)`);
                
                return;
              }
            }
          }
        } catch (e) {
          console.error('Error retrieving previous features:', e);
          // Fall through to default behavior
        }
        
        // No previous features found, just load the PCAP
        this.setState({ 
          uploadedPcapName: pendingPcap,
          loadedFromDPI: fromDPI === 'true',
          disableUpload: true,  // Disable upload when loaded from DPI
          wasUploaded: false, // Explicitly set to false for DPI-loaded files
        });
        localStorage.removeItem('pendingFeatureExtractionPcap');
        localStorage.removeItem('pendingFeatureExtractionFromDPI');
        notify.info('PCAP Loaded from DPI', `Ready to extract features from "${pendingPcap}"`);
      }
    } catch (e) {
      // ignore storage errors
    }
    // Load available PCAP files from server (similar to DPI page)
    // Only load if auth is already loaded, otherwise wait for componentDidUpdate
    if (this.props.isAuthLoaded) {
      await this.loadPcapFiles();
    }
  }

  componentDidUpdate(prevProps) {
    // Load files when auth finishes loading
    if (!prevProps.isAuthLoaded && this.props.isAuthLoaded) {
      this.loadPcapFiles();
    }
  }

  loadPcapFiles = async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/pcaps`);
      if (!res.ok) return;
      const data = await res.json();
      const pcaps = (data && data.pcaps) ? data.pcaps : [];
      // Do NOT auto-select a PCAP here; keep uploadedPcapName as-is so dropdown shows when null
      this.setState((prev) => ({
        pcapFiles: pcaps,
        uploadedPcapName: prev.uploadedPcapName,
      }));
    } catch (e) {
      // silent
    }
  }

  handleViewDPI = () => {
    const { uploadedPcapName } = this.state;
    if (uploadedPcapName) {
      try {
        localStorage.setItem('pendingDPIPcap', uploadedPcapName);
        notify.success('Navigating to DPI', `PCAP file "${uploadedPcapName}" will be loaded for deep packet inspection.`);
        goTo('/dpi');
      } catch (e) {
        notify.error(e, 'Navigation failed');
      }
    }
  };

  handleExtractFeatures = async () => {
    const { uploadedPcapName, labelChoice } = this.state;
    if (!uploadedPcapName) {
      message.warning('Please upload a PCAP first');
      return;
    }
    try {
      this.setState({ featuresLoading: true, featuresCsvText: '', featuresData: [], featuresFileName: null, featuresSessionId: null });
      
      notify.info('Extracting Features', `Processing "${uploadedPcapName}"...`);
      const isMalicious = labelChoice === 'malicious' ? true : labelChoice === 'normal' ? false : undefined;
      const result = await requestExtractFeatures({ pcapFile: uploadedPcapName, isMalicious, userRole: this.props.userRole });
      if (!result || !result.csvContent) {
        throw new Error('No features CSV returned');
      }
      const csvText = result.csvContent;
      // Build rows and columns preserving backend feature order (AD_FEATURES from constants.py)
      const { rows, flowColumns } = buildAttackTable({ csvString: csvText, sortColumns: false });
      let finalColumns = flowColumns;
      let finalRows = rows;
      let finalCsvText = csvText;
      if (labelChoice === 'none') {
        // Filter out any column whose title starts with 'malware' (case-insensitive)
        const filteredColumns = (flowColumns || []).filter(c => !String(c.title || '').trim().toLowerCase().startsWith('malware'));
        const keepKeys = new Set(filteredColumns.map(c => c.dataIndex));
        const filteredRows = (rows || []).map(r => {
          const o = { ...r };
          Object.keys(o).forEach(k => { if (k !== 'key' && !keepKeys.has(k)) delete o[k]; });
          return o;
        });
        // Regenerate CSV text to exclude malware column
        try {
          const csvDataForDownload = filteredRows.map(r => {
            const obj = {};
            filteredColumns.forEach(c => { obj[c.title] = r[c.dataIndex]; });
            return obj;
          });
          finalCsvText = Papa.unparse(csvDataForDownload, { header: true });
        } catch (e) {
          // Fallback to original text if unparse fails
          finalCsvText = csvText;
        }
        finalColumns = filteredColumns;
        finalRows = filteredRows;
      }
      this.setState({
        featuresCsvText: finalCsvText,
        featuresData: finalRows,
        featuresColumns: finalColumns,
        featuresFileName: result.csvFile || `${uploadedPcapName}.features.csv`,
        featuresSessionId: result.sessionId || null,
        featuresLoading: false,
      });
      // Cache mapping PCAP -> reportId for Predict Offline page to reuse without re-running MMT
      try {
        const reportId = result.sessionId ? `report-${result.sessionId}` : null;
        if (reportId && uploadedPcapName) {
          const raw = localStorage.getItem('pcapToReport');
          let map = raw ? JSON.parse(raw) : {};
          if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
          map[uploadedPcapName] = reportId;
          localStorage.setItem('pcapToReport', JSON.stringify(map));
        }
      } catch (e) { /* ignore storage errors */ }
      
      // Calculate actual feature count (excluding 'key' field)
      const actualFeatureCount = finalColumns.filter(col => col.dataIndex !== 'key').length;
      
      notify.success('Feature extraction completed', `Extracted ${finalRows.length} flows with ${actualFeatureCount} features from "${uploadedPcapName}"`);
    } catch (e) {
      console.error(e);
      message.error(e.message || 'Feature extraction failed');
      this.setState({ featuresLoading: false });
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
  }

  // Removed MMT reports flow; feature extraction runs end-to-end on click

  buildColumns = (rows) => {
    if (!rows || rows.length === 0) return [];
    // Object.keys() preserves insertion order (ES2015+), so columns appear in backend order
    return Object.keys(rows[0]).map((key) => ({
      title: key,
      dataIndex: key,
      // Removed sorter to keep columns in correct order without sorting
    }));
  };

  render() {
    const { uploadedPcapName, pcapFiles, featuresLoading, featuresData, featuresCsvText, featuresColumns } = this.state;

    // Only allow Predict Offline after feature extraction has produced results
    const featuresReady = !featuresLoading && (((featuresData || []).length > 0) || !!featuresCsvText);

    const featureColumns = (featuresColumns && featuresColumns.length > 0) ? featuresColumns : this.buildColumns(featuresData);
    
    // Calculate actual feature count (excluding 'key' field which is just for React rendering)
    const actualFeatureCount = featureColumns.filter(col => col.dataIndex !== 'key').length;

    // Compute categorical feature options for bar plot using the AD definitions present in data
    const barCategoricalOptions = (() => {
      if (!featuresData || featuresData.length === 0) return [];
      const keys = new Set(Object.keys(featuresData[0] || {}).filter(k => k !== 'key'));
      return Object.entries(AD_FEATURES_DESCRIPTIONS)
        .filter(([name, meta]) => meta.type === 'categorical' && keys.has(name))
        .map(([name]) => name);
    })();

    return (
      <LayoutPage pageTitle="Feature Extraction" pageSubTitle="Upload a PCAP and extract features">
        
        <SectionTitle>Configuration</SectionTitle>
        
        <Card style={{ marginBottom: 16 }}>
          <Row gutter={8} align="middle" justify="space-between">
            <Col flex="auto">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
                <strong style={{ marginRight: 4 }}><span style={{ color: colors.error }}>* </span>PCAP File:</strong>
                <PcapPicker
                  pcaps={pcapFiles}
                  value={uploadedPcapName}
                  uploaded={this.state.wasUploaded}
                  canUpload={this.props.isSignedIn}
                  disabled={this.state.featuresLoading}
                  purpose="feature extraction"
                  selectStyle={{ width: 250 }}
                  onChange={(value) => {
                    this.setState({
                      uploadedPcapName: value,
                      loadedFromDPI: false,
                      disableUpload: false,
                      wasUploaded: false,
                      ...EMPTY_FEATURES,
                    });
                    if (!value) this.loadPcapFiles();
                  }}
                  onClear={() => {
                    this.setState({ uploadedPcapName: null, wasUploaded: false, ...EMPTY_FEATURES });
                    this.loadPcapFiles();
                  }}
                  onUploaded={(name) => {
                    this.setState({ uploadedPcapName: name, loadedFromDPI: false, wasUploaded: true });
                    this.loadPcapFiles();
                  }}
                />
              </div>
            </Col>
            
            <Col flex="auto" style={{ display: 'flex', justifyContent: 'center' }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ marginRight: 4 }}>Label:</strong>
                <Space size={6}>
                  <Checkbox
                    checked={this.state.labelChoice === 'normal'}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      this.setState({ labelChoice: checked ? 'normal' : (this.state.labelChoice === 'normal' ? 'none' : this.state.labelChoice) });
                    }}
                  >
                    Normal
                  </Checkbox>
                  <Checkbox
                    checked={this.state.labelChoice === 'malicious'}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      this.setState({ labelChoice: checked ? 'malicious' : (this.state.labelChoice === 'malicious' ? 'none' : this.state.labelChoice) });
                    }}
                  >
                    Malicious
                  </Checkbox>
                </Space>
              </div>
            </Col>
            
            <Col flex="none">
              <Space size="small">
                <Button 
                  type="primary" 
                  icon={<FolderOpenOutlined />}
                  onClick={this.handleExtractFeatures} 
                  disabled={!uploadedPcapName || featuresLoading}
                  loading={featuresLoading}
                >
                  Extract Features
                </Button>
                <Button
                  type={uploadedPcapName ? 'primary' : 'default'}
                  icon={<ApartmentOutlined />}
                  onClick={this.handleViewDPI}
                  disabled={!uploadedPcapName || featuresLoading}
                  title={featuresLoading ? 'Please wait for feature extraction to complete' : ''}
                >
                  View DPI
                </Button>
                <Button
                  type={featuresReady ? 'primary' : 'default'}
                  icon={<SendOutlined />}
                  disabled={!featuresReady || featuresLoading}
                  title={featuresLoading ? 'Please wait for feature extraction to complete' : ''}
                  onClick={() => {
                    this.setState({ disableUpload: true }, () => {
                      try {
                        if (uploadedPcapName) localStorage.setItem('pendingPredictOfflinePcap', uploadedPcapName);
                        if (this.state.featuresSessionId) {
                          localStorage.setItem('pendingPredictOfflineReportId', `report-${this.state.featuresSessionId}`);
                        }
                      } catch (e) { /* ignore */ }
                      goTo('/predict/offline');
                    });
                  }}
                >
                  Predict Offline
                </Button>
              </Space>
            </Col>
          </Row>
        </Card>
        
        <SectionTitle>Extracted Features</SectionTitle>

        {featuresData && featuresData.length > 0 && (
          <Card style={{ marginBottom: 16 }}>
            <div style={{ textAlign: 'center', marginBottom: 12 }}>
              <strong style={{ fontSize: 16 }}>Extraction Summary</strong>
            </div>
            <Row gutter={16}>
              <Col span={8}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="PCAP File"
                    value={uploadedPcapName || 'N/A'}
                    prefix={<FileTextOutlined style={{ color: colors.purple }} />}
                    valueStyle={{ fontSize: 16, fontWeight: 'bold', color: colors.purple }}
                  />
                </Card>
              </Col>
              <Col span={8}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="Extracted Flows"
                    value={featuresData.length}
                    prefix={<DatabaseOutlined style={{ color: colors.primary }} />}
                    valueStyle={{ fontSize: 16, fontWeight: 'bold', color: colors.primary }}
                  />
                </Card>
              </Col>
              <Col span={8}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="Features"
                    value={actualFeatureCount}
                    prefix={<CheckCircleOutlined style={{ color: colors.success }} />}
                    valueStyle={{ fontSize: 16, fontWeight: 'bold', color: colors.success }}
                  />
                </Card>
              </Col>
            </Row>
          </Card>
        )}
        
        <Card style={{ marginBottom: 16 }}>
          <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Features Table</h3>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 13 }}>
            Tabular view of all extracted features for each network flow
          </Typography.Paragraph>
          <div style={{ marginBottom: 12 }}>
            <Space size={8}>
              <Tooltip title="Download extracted features CSV">
                <Button icon={<DownloadOutlined />} disabled={!featuresCsvText} onClick={this.downloadExtractedCsv}>
                  Download Features CSV
                </Button>
              </Tooltip>
            </Space>
          </div>
          <Table
            dataSource={(featuresData || []).map((r, idx) => ({ key: idx + 1, ...r }))}
            columns={featureColumns}
            size="small"
            loading={featuresLoading}
            scroll={{ x: 'max-content' }}
            pagination={{ pageSize: 10, showTotal: (total) => `Total ${total} flows` }}
          />
        </Card>
        
        {featuresData && featuresData.length > 0 && (
          <>
            <Card style={{ marginBottom: 16 }}>
              <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Feature Descriptions</h3>
              <Typography.Paragraph type="secondary" style={{ marginBottom: 12, fontSize: 13 }}>
                Detailed metadata and explanations for each extracted feature
              </Typography.Paragraph>
              <FeatureDescriptions data={featuresData} showTitle={false} />
            </Card>
            
            <FeatureCharts
              data={featuresData}
              barFeatureOptions={barCategoricalOptions}
              restrictBarToOptionsOnly={true}
            />
          </>
        )}
      </LayoutPage>
    );
  }
}

const ConnectedFeatureExtractionPage = connect(() => ({}), () => ({}))(FeatureExtractionPage);

const FeatureExtractionPageWithRole = (props) => {
  const userRole = useUserRole();
  return (
    <ConnectedFeatureExtractionPage
      {...props}
      userRole={userRole}
      isSignedIn={userRole.isSignedIn}
      isAuthLoaded={userRole.isLoaded}
    />
  );
};

export default FeatureExtractionPageWithRole;
