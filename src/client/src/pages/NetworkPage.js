import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { Button, Card, Alert, Row, Col, message, Typography } from 'antd';
import { GlobalOutlined, ApartmentOutlined, UserOutlined, SwapOutlined, ApiOutlined } from '@ant-design/icons';
import { SERVER_URL } from '../constants';
import { useUserRole } from '../hooks/useUserRole';
import { SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { colors } from '../theme';
import { goTo } from "../utils/navigation";
import PcapPicker from "../components/PcapPicker";
import * as networkSections from "./network/sections";


class NetworkPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      // Data sources
      pcapFiles: [],
      selectedPcap: null,
      uploadedPcapName: null,
      
      // Network data
      topUsers: [],
      geoLocations: [],
      topologyData: { nodes: [], edges: [] },
      topLinks: [],
      
      // Status
      isRunning: false,
      sessionId: null,
      loading: false,
      loadingNetwork: false, // Track View Network button loading
      loadingDPI: false, // Track View DPI button loading
      error: null,
      lastUpdate: null,
      fromDPI: false, // Track if navigated from DPI page
      isDPIRunning: false, // Track if DPI analysis is currently running
      
      // Filters
      metricType: 'dataVolume', // 'dataVolume', 'packetCount', 'sessionCount'
      topN: 20, // Number of top items to show
    };
    
    this.reloadInterval = null;
  }

  componentDidMount() {
    // Only load files if auth is already loaded, otherwise wait for componentDidUpdate
    if (this.props.isAuthLoaded) {
      this.loadPcapFiles();
    }
    
    // Check if navigated from DPI page
    const pendingPcap = localStorage.getItem('pendingNetworkPcap');
    const fromDPI = localStorage.getItem('pendingNetworkFromDPI');
    
    if (pendingPcap && fromDPI) {
      // Clear the flags
      localStorage.removeItem('pendingNetworkPcap');
      localStorage.removeItem('pendingNetworkFromDPI');
      
      // Set the PCAP and trigger analysis
      setTimeout(() => {
        this.setState({ 
          selectedPcap: pendingPcap,
          fromDPI: true // Mark as coming from DPI
        }, () => {
          this.loadNetworkData();
        });
      }, 500);
    }
  }

  componentDidUpdate(prevProps) {
    // Load files when auth finishes loading
    if (!prevProps.isAuthLoaded && this.props.isAuthLoaded) {
      this.loadPcapFiles();
    }
  }

  componentWillUnmount() {
    if (this.reloadInterval) {
      clearInterval(this.reloadInterval);
    }
  }

  loadPcapFiles = async () => {
    try {
      const response = await fetch(`${SERVER_URL}/api/pcaps`);
      if (response.ok) {
        const data = await response.json();
        // data contains: { pcaps: [{name, type, path}], samples: [...], userUploads: [...] }
        this.setState({
          pcapFiles: data.pcaps || [],
        });
      }
    } catch (error) {
      console.error('[Network] Error loading PCAP files:', error);
    }
  };

  runDPIAnalysis = async (pcapFile) => {
    try {
      const endpoint = `${SERVER_URL}/api/dpi/start/offline`;
      const body = { pcapFile };
      
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }, this.props.userRole);
      
      if (response.ok) {
        const data = await response.json();
        
        // Save PCAP-to-sessionId mapping for later use in DPI page
        if (pcapFile && data.sessionId) {
          try {
            const mapping = JSON.parse(localStorage.getItem('dpiPcapSessions') || '{}');
            mapping[pcapFile] = data.sessionId;
            localStorage.setItem('dpiPcapSessions', JSON.stringify(mapping));
          } catch (e) {
            console.error('[Network] Failed to save DPI session mapping:', e);
          }
        }
        
        // Wait for DPI analysis to complete
        await this.waitForDPICompletion(data.sessionId);
      } else {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to start DPI analysis');
      }
    } catch (error) {
      console.error('[Network] Error running DPI analysis:', error);
      throw error;
    }
  };

  waitForDPICompletion = async (sessionId) => {
    // Poll for DPI completion
    const maxAttempts = 60; // 60 attempts * 2 seconds = 2 minutes max
    let attempts = 0;
    
    while (attempts < maxAttempts) {
      try {
        const response = await fetch(`${SERVER_URL}/api/dpi/status?sessionId=${sessionId}`, {
        });
        
        if (response.ok) {
          const data = await response.json();
          if (!data.isRunning) {
            // DPI analysis completed
            return;
          }
        }
        
        // Wait 2 seconds before next check
        await new Promise(resolve => setTimeout(resolve, 2000));
        attempts++;
      } catch (error) {
        console.error('[Network] Error checking DPI status:', error);
        await new Promise(resolve => setTimeout(resolve, 2000));
        attempts++;
      }
    }
    
    throw new Error('DPI analysis timeout');
  };

  loadNetworkData = async () => {
    const { selectedPcap } = this.state;
    
    if (!selectedPcap) {
      return;
    }

    this.setState({ loading: true, error: null });

    try {
      const response = await fetch(`${SERVER_URL}/api/network/analysis?pcap=${encodeURIComponent(selectedPcap)}`, {
      });

      if (response.ok) {
        const data = await response.json();
        this.setState({
          topUsers: data.topUsers || [],
          geoLocations: data.geoLocations || [],
          topologyData: data.topology || { nodes: [], edges: [] },
          topLinks: data.topLinks || [],
          loading: false,
          loadingNetwork: false,
          lastUpdate: new Date(),
        });
        
        // Show notification if coming from DPI page
        if (this.state.fromDPI) {
          notify.success('Network Analysis Loaded', `Showing network analysis for "${selectedPcap}"`);
          this.setState({ fromDPI: false }); // Reset flag
        }
      } else {
        const errorData = await response.json();
        // Check if DPI analysis needs to be run first
        if (errorData.error && errorData.error.includes('DPI')) {
          // Only run DPI if not already running
          if (!this.state.isDPIRunning) {
            this.setState({ isDPIRunning: true });
            
            notify.info('Running DPI Analysis', 'DPI analysis is being performed in the background. Network data will be available shortly.');
            
            try {
              // Trigger DPI analysis
              await this.runDPIAnalysis(selectedPcap);
              
              // Wait a bit for CSV file to be written
              await new Promise(resolve => setTimeout(resolve, 2000));
              
              // After DPI completes, try loading network data again with retries
              let retryResponse = null;
              let retryCount = 0;
              const maxRetries = 3;
              
              while (retryCount < maxRetries) {
                retryResponse = await fetch(`${SERVER_URL}/api/network/analysis?pcap=${encodeURIComponent(selectedPcap)}`, {
                });
                
                if (retryResponse.ok) {
                  break;
                }
                
                retryCount++;
                if (retryCount < maxRetries) {
                  await new Promise(resolve => setTimeout(resolve, 2000));
                }
              }
              
              if (retryResponse && retryResponse.ok) {
                const data = await retryResponse.json();
                this.setState({
                  topUsers: data.topUsers || [],
                  geoLocations: data.geoLocations || [],
                  topologyData: data.topology || { nodes: [], edges: [] },
                  topLinks: data.topLinks || [],
                  loading: false,
                  loadingNetwork: false,
                  lastUpdate: new Date(),
                  isDPIRunning: false,
                });
                
                notify.success('Network Data Loaded', 'Network analysis completed successfully.');
              } else {
                const errorData = await retryResponse.json();
                throw new Error(errorData.error || 'Failed to load network data after DPI analysis');
              }
            } catch (dpiError) {
              console.error('[Network] DPI analysis error:', dpiError);
              this.setState({
                error: 'Failed to run DPI analysis: ' + dpiError.message,
                loading: false,
                loadingNetwork: false,
                isDPIRunning: false,
              });
            }
          }
          return; // Exit early to prevent further execution
        } else {
          throw new Error(errorData.error || 'Failed to load network data');
        }
      }
    } catch (error) {
      console.error('[Network] Error loading network data:', error);
      this.setState({
        error: error.message,
        loading: false,
        loadingNetwork: false,
      });
    }
  };

  handlePcapChange = (value) => {
    // Clear results when dropdown is cleared
    if (!value) {
      this.setState({ 
        selectedPcap: null,
        uploadedPcapName: null,
        topUsers: [],
        geoLocations: [],
        topologyData: { nodes: [], edges: [] },
        topLinks: [],
        lastUpdate: null,
        error: null,
      });
    } else {
      this.setState({ 
        selectedPcap: value,
        uploadedPcapName: null,
      });
    }
  };

  handleViewNetwork = () => {
    this.setState({ loadingNetwork: true });
    this.loadNetworkData();
  };

  handleViewDPI = () => {
    const { selectedPcap } = this.state;
    
    if (selectedPcap) {
      try {
        this.setState({ loadingDPI: true });
        localStorage.setItem('pendingDPIPcap', selectedPcap);
        localStorage.setItem('pendingDPIFromNetwork', 'true'); // Flag to indicate coming from Network page
        notify.success('Navigating to DPI Analysis', `PCAP file "${selectedPcap}" will be loaded for DPI analysis.`);
        goTo('/dpi');
      } catch (e) {
        this.setState({ loadingDPI: false });
        notify.error(e, 'Navigation failed');
      }
    } else {
      message.warning('Please select a PCAP file first');
    }
  };

  handleMetricChange = (value) => {
    this.setState({ metricType: value });
  };

  handleRefresh = () => {
    this.loadNetworkData();
  };

  formatBytes = (bytes) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  render() {
    const { pcapFiles, selectedPcap, uploadedPcapName, loading, error } = this.state;

    return (
      <PageLayout 
        pageTitle="Network Analysis" 
        pageSubTitle="Analyze network topology, geographic distribution, and communication patterns from DPI results"
      >
          
          <SectionTitle>Configuration</SectionTitle>
          
          <Card style={{ marginBottom: 16 }}>
            <Row gutter={16} align="middle">
              <Col flex="none">
                <strong><span style={{ color: colors.error }}>* </span>PCAP File:</strong>
              </Col>
              <Col flex="auto">
                <PcapPicker
                  pcaps={pcapFiles}
                  value={selectedPcap}
                  uploaded={!!uploadedPcapName}
                  canUpload={this.props.isSignedIn}
                  disabled={loading}
                  purpose="network analysis"
                  selectStyle={{ width: 'auto', minWidth: 300, maxWidth: 500 }}
                  onChange={this.handlePcapChange}
                  onClear={() => this.setState({
                    uploadedPcapName: null,
                    selectedPcap: null,
                    topUsers: [],
                    geoLocations: [],
                    topologyData: { nodes: [], edges: [] },
                    topLinks: [],
                    lastUpdate: null,
                  })}
                  onUploaded={(name) => {
                    this.setState({ uploadedPcapName: name, selectedPcap: name });
                    this.loadPcapFiles();
                  }}
                >
                  <Button
                    type="primary"
                    icon={<ApiOutlined />}
                    onClick={this.handleViewNetwork}
                    loading={this.state.loadingNetwork}
                    disabled={!selectedPcap || this.state.loadingDPI}
                  >
                    View Network
                  </Button>
                  <Button
                    type="primary"
                    icon={<ApartmentOutlined />}
                    onClick={this.handleViewDPI}
                    loading={this.state.loadingDPI}
                    disabled={!selectedPcap || this.state.loadingNetwork}
                  >
                    View DPI
                  </Button>
                </PcapPicker>
              </Col>
            </Row>
          </Card>

          {/* Error Alert */}
          {error && (
            <Alert
              message="Error"
              description={error}
              type="error"
              closable
              onClose={() => this.setState({ error: null })}
              style={{ marginBottom: 16 }}
            />
          )}

          {/* Results Section - Always visible */}
          <SectionTitle>Network Analysis Results</SectionTitle>

          <Row gutter={[16, 16]}>
            {/* Top Users Card */}
            <Col xs={24}>
              <Card style={{ marginBottom: 16 }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>
                    <UserOutlined style={{ marginRight: 8 }} />
                    Top Users
                  </h3>
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    Most active IP addresses by data volume and packet count
                  </Typography.Text>
                </div>
                {this.renderTopUsersTable()}
              </Card>
            </Col>

            {/* Geographic Distribution Card */}
            <Col xs={24}>
              <Card style={{ marginBottom: 16 }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>
                    <GlobalOutlined style={{ marginRight: 8 }} />
                    Geographic Distribution
                  </h3>
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    Traffic distribution across countries and cities
                  </Typography.Text>
                </div>
                {this.renderGeoLocationMap()}
              </Card>
            </Col>

            {/* Network Topology Card */}
            <Col xs={24}>
              <Card style={{ marginBottom: 16 }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>
                    <ApartmentOutlined style={{ marginRight: 8 }} />
                    Network Topology
                  </h3>
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    Interactive visualization of network connections and nodes
                  </Typography.Text>
                </div>
                {this.renderNetworkTopology()}
              </Card>
            </Col>

            {/* Top Communication Links Card */}
            <Col xs={24}>
              <Card style={{ marginBottom: 16 }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>
                    <SwapOutlined style={{ marginRight: 8 }} />
                    Top Communication Links
                  </h3>
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    Most active communication pairs with protocol and traffic details
                  </Typography.Text>
                </div>
                {this.renderTopLinksTable()}
              </Card>
            </Col>
          </Row>
      </PageLayout>
    );
  }
}

Object.assign(NetworkPage.prototype, networkSections);

// Wrap with role check
const NetworkPageWithRole = (props) => {
  const userRole = useUserRole();
  const { canPerformOnlineActions, isSignedIn, isLoaded } = userRole;
  return <NetworkPage {...props} userRole={userRole} canPerformOnlineActions={canPerformOnlineActions} isSignedIn={isSignedIn} isAuthLoaded={isLoaded} />;
};

export default NetworkPageWithRole;