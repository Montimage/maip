import React, { Component, useEffect, useRef } from 'react';
import LayoutPage from './LayoutPage';
import { Button, Card, Select, Alert, Spin, Row, Col, Tag, Table, Tooltip, Upload, message, Typography } from 'antd';
import { GlobalOutlined, ApartmentOutlined, UserOutlined, SwapOutlined, EnvironmentOutlined, UploadOutlined, DatabaseOutlined, LockOutlined, ApiOutlined } from '@ant-design/icons';
import { Pie } from '../components/charts';
import { SERVER_URL, MAX_PCAP_SIZE_BYTES, MAX_PCAP_SIZE_MB } from '../constants';
import { useUserRole } from '../hooks/useUserRole';
import { SectionTitle, EmptyState } from '../components/ui';
import { useThemeMode } from '../components/ThemeMode';
import notify from '../utils/notify';
import { colors } from '../theme';
import { goTo } from "../utils/navigation";

const { Option } = Select;

// Network Topology Graph Component using vis-network
const NetworkTopologyGraph = ({ nodes, edges }) => {
  const containerRef = useRef(null);
  const networkRef = useRef(null);
  // vis-network draws on a canvas: node labels need a real color, not a CSS variable
  const { isDark } = useThemeMode();

  useEffect(() => {
    if (!containerRef.current || !nodes || nodes.length === 0) return;

    // Dynamically import vis-network
    import('vis-network/standalone').then((vis) => {
      const Network = vis.Network;
      const DataSet = vis.DataSet;

      // Prepare nodes data
      const nodesData = new DataSet(
        nodes.map(node => ({
          id: node.id,
          label: node.label,
          title: node.title || node.label,
          value: node.value || 1,
          shape: 'dot',
          color: {
            background: colors.primary,
            border: '#0050b3',
            highlight: {
              background: '#40a9ff',
              border: '#096dd9',
            },
          },
        }))
      );

      // Prepare edges data
      const edgesData = new DataSet(
        edges.map(edge => ({
          id: edge.id,
          from: edge.from,
          to: edge.to,
          title: edge.title || `${edge.from} → ${edge.to}`,
          value: edge.value || 1,
          arrows: 'to',
          color: {
            color: '#d9d9d9',
            highlight: colors.primary,
          },
        }))
      );

      const data = {
        nodes: nodesData,
        edges: edgesData,
      };

      const options = {
        nodes: {
          shape: 'dot',
          scaling: {
            min: 10,
            max: 30,
            label: {
              enabled: true,
              min: 10,
              max: 14,
            },
          },
          font: {
            size: 12,
            face: 'Arial',
            color: isDark ? 'rgba(255, 255, 255, 0.85)' : 'rgba(0, 0, 0, 0.85)',
          },
        },
        edges: {
          width: 1,
          smooth: {
            type: 'continuous',
            roundness: 0.5,
          },
          arrows: {
            to: {
              enabled: true,
              scaleFactor: 0.5,
            },
          },
        },
        physics: {
          enabled: true,
          stabilization: {
            enabled: true,
            iterations: 100,
          },
          barnesHut: {
            gravitationalConstant: -2000,
            centralGravity: 0.3,
            springLength: 95,
            springConstant: 0.04,
            damping: 0.09,
          },
        },
        interaction: {
          hover: true,
          tooltipDelay: 200,
          navigationButtons: true,
          keyboard: true,
        },
      };

      // Create network
      networkRef.current = new Network(containerRef.current, data, options);

    }).catch((error) => {
      console.error('Error loading vis-network:', error);
    });

    // Cleanup
    return () => {
      if (networkRef.current) {
        networkRef.current.destroy();
        networkRef.current = null;
      }
    };
  }, [nodes, edges, isDark]);

  return (
    <div 
      ref={containerRef} 
      style={{ 
        height: '500px', 
        border: '1px solid var(--maip-border)',
        borderRadius: '4px',
        background: 'var(--maip-bg-subtle)',
      }} 
    />
  );
};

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

  beforeUploadPcap = (file) => {
    // Check file extension
    const hasValidExtension = file.name.endsWith('.pcap') || file.name.endsWith('.pcapng') || file.name.endsWith('.cap');
    if (!hasValidExtension) {
      notify.error(`"${file.name}" is not a valid PCAP file. Only .pcap, .pcapng, and .cap files are allowed.`, 'Invalid File Type');
      return Upload.LIST_IGNORE;
    }
    
    // Check file size
    if (file.size > MAX_PCAP_SIZE_BYTES) {
      notify.error(`"${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the maximum allowed size of ${MAX_PCAP_SIZE_MB} MB. Please use a smaller file.`, 'File Too Large');
      return Upload.LIST_IGNORE;
    }
    
    return true;
  };

  processUploadPcap = async ({ file, onSuccess, onError }) => {
    try {
      const formData = new FormData();
      formData.append('pcapFile', file);
      
      const res = await fetch(`${SERVER_URL}/api/pcaps`, { 
        method: 'POST', 
        body: formData,
      });
      
      if (!res.ok) {
        let errorData;
        try {
          errorData = await res.json();
        } catch {
          const errorText = await res.text();
          errorData = { error: errorText };
        }
        throw new Error(errorData.error || errorData.message || 'Upload failed');
      }
      
      const data = await res.json();
      onSuccess(data, res);
    } catch (e) {
      console.error('[Network] Upload error:', e);
      onError(e);
    }
  };

  handleUploadChange = (info) => {
    const { status, response, error } = info.file;
    if (status === 'uploading') {
      // no-op
    } else if (status === 'done') {
      const uploaded = (response && response.pcapFile) || (info.file.response && info.file.response.pcapFile) || null;
      const data = response || info.file.response || {};
      this.setState({ 
        uploadedPcapName: uploaded,
        selectedPcap: uploaded,
      });
      const isDuplicate = data.alreadyExisted || false;
      notify.success(
        isDuplicate ? 'PCAP Already Exists' : 'PCAP Uploaded',
        isDuplicate
          ? `File "${uploaded}" already exists. Using existing file for network analysis.`
          : `File "${uploaded}" uploaded successfully and ready for network analysis.`,
      );
      // Reload the PCAP list to include the newly uploaded file
      this.loadPcapFiles();
    } else if (status === 'error') {
      notify.error(error?.message || 'Failed to upload PCAP file', 'Upload Failed');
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

  renderTopUsersTable = () => {
    const { topUsers, loading } = this.state;

    if (loading) {
      return (
        <div style={{ position: 'relative', minHeight: '400px' }}>
          <Spin spinning={true} tip="Loading top users...">
            <div style={{ minHeight: '400px' }}></div>
          </Spin>
        </div>
      );
    }

    if (!topUsers || topUsers.length === 0) {
      return (
        <EmptyState description="No user data available. Please select a PCAP file." />
      );
    }

    const columns = [
      {
        title: 'Rank',
        key: 'rank',
        width: 60,
        align: 'center',
        render: (text, record, index) => index + 1,
      },
      {
        title: 'IP Address',
        dataIndex: 'ip',
        key: 'ip',
        width: 150,
        ellipsis: true,
        render: (ip) => (
          <Tooltip title={ip}>
            <span>{ip}</span>
          </Tooltip>
        ),
      },
      {
        title: 'Location',
        dataIndex: 'location',
        key: 'location',
        width: 150,
        ellipsis: true,
        render: (location) => location ? (
          <span>
            <EnvironmentOutlined style={{ marginRight: 4, color: colors.success }} />
            {location.country || 'Unknown'}
            {location.city && ` (${location.city})`}
          </span>
        ) : <Typography.Text type="secondary">Unknown</Typography.Text>,
      },
      {
        title: 'Sent',
        children: [
          {
            title: 'Packets',
            dataIndex: ['sent', 'packets'],
            key: 'sentPackets',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.sent?.packets || 0) - (b.sent?.packets || 0),
            render: (val) => val ? val.toLocaleString() : '-',
          },
          {
            title: 'Bytes',
            dataIndex: ['sent', 'bytes'],
            key: 'sentBytes',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.sent?.bytes || 0) - (b.sent?.bytes || 0),
            render: (val) => val ? this.formatBytes(val) : '-',
          },
        ],
      },
      {
        title: 'Received',
        children: [
          {
            title: 'Packets',
            dataIndex: ['received', 'packets'],
            key: 'receivedPackets',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.received?.packets || 0) - (b.received?.packets || 0),
            render: (val) => val ? val.toLocaleString() : '-',
          },
          {
            title: 'Bytes',
            dataIndex: ['received', 'bytes'],
            key: 'receivedBytes',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.received?.bytes || 0) - (b.received?.bytes || 0),
            render: (val) => val ? this.formatBytes(val) : '-',
          },
        ],
      },
      {
        title: 'Total',
        children: [
          {
            title: 'Packets',
            dataIndex: 'totalPackets',
            key: 'totalPackets',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.totalPackets || 0) - (b.totalPackets || 0),
            render: (val) => val ? <strong>{val.toLocaleString()}</strong> : '-',
          },
          {
            title: 'Bytes',
            dataIndex: 'totalBytes',
            key: 'totalBytes',
            align: 'right',
            width: 120,
            sorter: (a, b) => (a.totalBytes || 0) - (b.totalBytes || 0),
            render: (val) => val ? <strong>{this.formatBytes(val)}</strong> : '-',
          },
        ],
      },
      {
        title: 'Sessions',
        dataIndex: 'sessions',
        key: 'sessions',
        align: 'right',
        width: 90,
        sorter: (a, b) => (a.sessions || 0) - (b.sessions || 0),
        render: (val) => val ? val.toLocaleString() : '-',
      },
    ];

    const dataSource = topUsers.map((user, index) => ({
      key: index,
      ...user,
    }));

    return (
      <Table
        columns={columns}
        dataSource={dataSource}
        pagination={{ 
          pageSize: 10, 
          size: 'small',
          showTotal: (total) => `Total ${total} users`,
        }}
        size="small"
        scroll={{ x: 1200, y: 400 }}
        bordered
      />
    );
  };

  renderGeoLocationMap = () => {
    const { geoLocations, loading } = this.state;

    if (loading) {
      return (
        <div style={{ position: 'relative', minHeight: '400px' }}>
          <Spin spinning={true} tip="Loading geographic data...">
            <div style={{ minHeight: '400px' }}></div>
          </Spin>
        </div>
      );
    }

    if (!geoLocations || geoLocations.length === 0) {
      return (
        <EmptyState description="No geographic data available. Please select a PCAP file." />
      );
    }

    // Prepare data for pie chart (top countries)
    const countryData = geoLocations
      .reduce((acc, loc) => {
        const country = loc.country || 'Unknown';
        if (!acc[country]) {
          acc[country] = { country, packets: 0, bytes: 0, count: 0 };
        }
        acc[country].packets += loc.packets || 0;
        acc[country].bytes += loc.bytes || 0;
        acc[country].count += 1;
        return acc;
      }, {});

    const pieData = Object.values(countryData)
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 10)
      .map(item => ({
        type: item.country,
        value: item.bytes,
      }));

    const pieConfig = {
      data: pieData,
      angleField: 'value',
      colorField: 'type',
      radius: 0.8,
      label: {
        type: 'outer',
        content: '{name} {percentage}',
      },
      interactions: [
        { type: 'element-active' },
        { type: 'pie-legend-active' },
      ],
      legend: {
        position: 'right',
      },
      tooltip: {
        formatter: (datum) => {
          return {
            name: datum.type,
            value: this.formatBytes(datum.value),
          };
        },
      },
    };

    // Table for detailed geo data
    const geoColumns = [
      {
        title: 'Country',
        dataIndex: 'country',
        key: 'country',
        width: 150,
        render: (country) => (
          <span>
            <GlobalOutlined style={{ marginRight: 8, color: colors.primary }} />
            {country || 'Unknown'}
          </span>
        ),
      },
      {
        title: 'City',
        dataIndex: 'city',
        key: 'city',
        width: 120,
        render: (city) => city || '-',
      },
      {
        title: 'IPs',
        dataIndex: 'ipCount',
        key: 'ipCount',
        align: 'right',
        width: 80,
        sorter: (a, b) => (a.ipCount || 0) - (b.ipCount || 0),
        render: (val) => val ? val.toLocaleString() : '-',
      },
      {
        title: 'Packets',
        dataIndex: 'packets',
        key: 'packets',
        align: 'right',
        width: 120,
        sorter: (a, b) => (a.packets || 0) - (b.packets || 0),
        render: (val) => val ? val.toLocaleString() : '-',
      },
      {
        title: 'Bytes',
        dataIndex: 'bytes',
        key: 'bytes',
        align: 'right',
        width: 120,
        sorter: (a, b) => (a.bytes || 0) - (b.bytes || 0),
        render: (val) => val ? this.formatBytes(val) : '-',
      },
      {
        title: '% of Total',
        dataIndex: 'percentage',
        key: 'percentage',
        align: 'right',
        width: 100,
        render: (val) => val ? `${val.toFixed(2)}%` : '-',
      },
    ];

    const totalBytes = geoLocations.reduce((sum, loc) => sum + (loc.bytes || 0), 0);
    const geoDataSource = Object.values(countryData)
      .map((item, index) => ({
        key: index,
        ...item,
        ipCount: item.count,
        percentage: totalBytes > 0 ? (item.bytes / totalBytes) * 100 : 0,
      }))
      .sort((a, b) => b.bytes - a.bytes);

    return (
      <div>
        <Row gutter={[16, 16]}>
          <Col span={12}>
            <div style={{ height: 400 }}>
              <Pie {...pieConfig} />
            </div>
          </Col>
          <Col span={12}>
            <Table
              columns={geoColumns}
              dataSource={geoDataSource}
              pagination={{ 
                pageSize: 8, 
                size: 'small',
                showTotal: (total) => `Total ${total} locations`,
              }}
              size="small"
              scroll={{ y: 350 }}
              bordered
            />
          </Col>
        </Row>
      </div>
    );
  };

  renderNetworkTopology = () => {
    const { topologyData, loading } = this.state;

    if (loading) {
      return (
        <div style={{ position: 'relative', minHeight: '500px' }}>
          <Spin spinning={true} tip="Loading network topology...">
            <div style={{ minHeight: '500px' }}></div>
          </Spin>
        </div>
      );
    }

    if (!topologyData || !topologyData.nodes || topologyData.nodes.length === 0) {
      return (
        <EmptyState description="No topology data available. Please select a PCAP file with network traffic." />
      );
    }

    // Render network topology graph using vis-network
    return (
      <div>
        <div style={{ marginBottom: 12, fontSize: '12px', color: 'var(--maip-text-secondary)' }}>
          <strong>{topologyData.nodes.length}</strong> nodes | 
          <strong> {topologyData.edges.length}</strong> connections
        </div>
        <NetworkTopologyGraph 
          nodes={topologyData.nodes} 
          edges={topologyData.edges} 
        />
      </div>
    );
  };

  renderTopLinksTable = () => {
    const { topLinks, loading } = this.state;

    if (loading) {
      return (
        <div style={{ position: 'relative', minHeight: '400px' }}>
          <Spin spinning={true} tip="Loading top links...">
            <div style={{ minHeight: '400px' }}></div>
          </Spin>
        </div>
      );
    }

    if (!topLinks || topLinks.length === 0) {
      return (
        <EmptyState description="No link data available. Please select a PCAP file." />
      );
    }

    const columns = [
      {
        title: 'Rank',
        key: 'rank',
        width: 60,
        align: 'center',
        render: (text, record, index) => index + 1,
      },
      {
        title: 'Source IP',
        dataIndex: 'srcIP',
        key: 'srcIP',
        width: 150,
        ellipsis: true,
        render: (ip) => (
          <Tooltip title={ip}>
            <span>{ip}</span>
          </Tooltip>
        ),
      },
      {
        title: '',
        key: 'arrow',
        width: 40,
        align: 'center',
        render: () => <SwapOutlined style={{ color: colors.primary }} />,
      },
      {
        title: 'Destination IP',
        dataIndex: 'dstIP',
        key: 'dstIP',
        width: 150,
        ellipsis: true,
        render: (ip) => (
          <Tooltip title={ip}>
            <span>{ip}</span>
          </Tooltip>
        ),
      },
      {
        title: 'Protocols',
        dataIndex: 'protocols',
        key: 'protocols',
        width: 150,
        ellipsis: true,
        render: (protocols) => {
          if (!protocols || protocols.length === 0) return '-';
          return protocols.map((proto, idx) => (
            <Tag key={idx} color="blue" style={{ marginBottom: 2 }}>
              {proto}
            </Tag>
          ));
        },
      },
      {
        title: 'Flows',
        dataIndex: 'flowCount',
        key: 'flowCount',
        align: 'right',
        width: 80,
        sorter: (a, b) => (a.flowCount || 0) - (b.flowCount || 0),
        render: (val) => val ? val.toLocaleString() : '-',
      },
      {
        title: 'Forward',
        children: [
          {
            title: 'Packets',
            dataIndex: ['forward', 'packets'],
            key: 'forwardPackets',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.forward?.packets || 0) - (b.forward?.packets || 0),
            render: (val) => val ? val.toLocaleString() : '-',
          },
          {
            title: 'Bytes',
            dataIndex: ['forward', 'bytes'],
            key: 'forwardBytes',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.forward?.bytes || 0) - (b.forward?.bytes || 0),
            render: (val) => val ? this.formatBytes(val) : '-',
          },
        ],
      },
      {
        title: 'Backward',
        children: [
          {
            title: 'Packets',
            dataIndex: ['backward', 'packets'],
            key: 'backwardPackets',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.backward?.packets || 0) - (b.backward?.packets || 0),
            render: (val) => val ? val.toLocaleString() : '-',
          },
          {
            title: 'Bytes',
            dataIndex: ['backward', 'bytes'],
            key: 'backwardBytes',
            align: 'right',
            width: 100,
            sorter: (a, b) => (a.backward?.bytes || 0) - (b.backward?.bytes || 0),
            render: (val) => val ? this.formatBytes(val) : '-',
          },
        ],
      },
      {
        title: 'Total Bytes',
        dataIndex: 'totalBytes',
        key: 'totalBytes',
        align: 'right',
        width: 120,
        sorter: (a, b) => (a.totalBytes || 0) - (b.totalBytes || 0),
        render: (val) => val ? <strong>{this.formatBytes(val)}</strong> : '-',
      },
    ];

    const dataSource = topLinks.map((link, index) => ({
      key: index,
      ...link,
    }));

    return (
      <Table
        columns={columns}
        dataSource={dataSource}
        pagination={{ 
          pageSize: 10, 
          size: 'small',
          showTotal: (total) => `Total ${total} links`,
        }}
        size="small"
        scroll={{ x: 1400, y: 400 }}
        bordered
      />
    );
  };

  render() {
    const { pcapFiles, selectedPcap, uploadedPcapName, loading, error } = this.state;

    return (
      <LayoutPage 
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
                {uploadedPcapName ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Tag color="green" style={{ margin: 0, padding: '4px 12px', fontSize: '14px' }}>
                      {uploadedPcapName}
                    </Tag>
                    <Button 
                      size="small" 
                      disabled={loading}
                      onClick={() => {
                        this.setState({
                          uploadedPcapName: null,
                          selectedPcap: null,
                          topUsers: [],
                          geoLocations: [],
                          topologyData: { nodes: [], edges: [] },
                          topLinks: [],
                          lastUpdate: null,
                        });
                      }}
                    >
                      Clear Upload
                    </Button>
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
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Select
                      value={selectedPcap || undefined}
                      onChange={this.handlePcapChange}
                      style={{ minWidth: 300, maxWidth: 500 }}
                      disabled={loading}
                      placeholder="Select a PCAP file..."
                      allowClear
                    >
                      {(() => {
                        const entries = Array.isArray(pcapFiles) ? pcapFiles : [];
                        const byName = new Map();
                        for (const item of entries) {
                          const f = typeof item === 'string' ? { name: item, type: 'sample', path: 'samples' } : item;
                          const key = f.name;
                          const existing = byName.get(key);
                          if (!existing || (existing.type !== 'user' && f.type === 'user')) {
                            byName.set(key, f);
                          }
                        }
                        const users = [];
                        const samples = [];
                        for (const f of byName.values()) {
                          if (f.type === 'user') users.push(f);
                          else samples.push(f);
                        }
                        users.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
                        samples.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
                        const renderOption = (f) => (
                          <Option key={f.name} value={f.name}>
                            {f.type === 'user' && <UserOutlined style={{ marginRight: 8, color: colors.primary }} />}
                            {f.type === 'sample' && <DatabaseOutlined style={{ marginRight: 8, color: colors.success }} />}
                            {f.name}
                          </Option>
                        );
                        return [
                          ...users.map(renderOption),
                          ...samples.map(renderOption),
                        ];
                      })()}
                    </Select>
                    {this.props.isSignedIn && (
                      <Tooltip title={`Upload your own PCAP file (max ${MAX_PCAP_SIZE_MB} MB)`} placement="top">
                        <Upload
                          beforeUpload={this.beforeUploadPcap}
                          action={`${SERVER_URL}/api/pcaps`}
                          onChange={this.handleUploadChange}
                          customRequest={this.processUploadPcap}
                          maxCount={1}
                          disabled={loading}
                          showUploadList={false}
                        >
                          <Button icon={<UploadOutlined />} disabled={loading}>
                            Upload PCAP
                          </Button>
                        </Upload>
                      </Tooltip>
                    )}
                    {!this.props.isSignedIn && (
                      <Tooltip title="Sign in required">
                        <Button icon={<LockOutlined />} disabled>
                          Upload PCAP
                        </Button>
                      </Tooltip>
                    )}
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
                  </div>
                )}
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
      </LayoutPage>
    );
  }
}

// Wrap with role check
const NetworkPageWithRole = (props) => {
  const userRole = useUserRole();
  const { canPerformOnlineActions, isSignedIn, isLoaded } = userRole;
  return <NetworkPage {...props} userRole={userRole} canPerformOnlineActions={canPerformOnlineActions} isSignedIn={isSignedIn} isAuthLoaded={isLoaded} />;
};

export default NetworkPageWithRole;