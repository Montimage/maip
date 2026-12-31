import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { Button, Card, Select, Row, Col, Divider, Space, message, Tooltip } from 'antd';
import { StopOutlined, FolderOpenOutlined, LockOutlined, ApartmentOutlined, ApiOutlined } from '@ant-design/icons';
import { SERVER_URL } from '../constants';
import { useUserRole } from '../hooks/useUserRole';
import { colors } from '../theme';
import { SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { goTo } from "../utils/navigation";
import PcapPicker from "../components/PcapPicker";
import * as protocolsSections from "./dpi/protocols";
import * as conversationsSections from "./dpi/conversations";
import * as trafficSections from "./dpi/traffic";

const { Option } = Select;

class DPIPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      // Mode selection
      mode: 'offline', // 'offline' or 'online'
      
      // Data sources
      pcapFiles: [],
      interfaces: [],
      selectedPcap: null,
      selectedInterface: null,
      
      // DPI data
      hierarchyData: [],
      trafficData: [],
      statistics: null,
      conversations: [],
      packetSizes: [],
      selectedProtocols: ['ETHERNET'], // Default selection
      metricType: 'dataVolume', // 'dataVolume' or 'packetCount'
      showDirectional: false, // Toggle for In/Out flow view
      
      // Status
      isRunning: false,
      sessionId: null,
      loading: false,
      error: null,
      lastUpdate: null,
      
      // Tree state
      expandedKeys: [],
      autoExpandParent: true,
      
      // Track if loaded from Feature Extraction
      loadedFromFeatureExtraction: false,
      
      // Track uploaded PCAP
      uploadedPcapName: null,
    };
    
    this.reloadInterval = null;
  }

  componentDidMount() {
    // Only load files if auth is already loaded, otherwise wait for componentDidUpdate
    if (this.props.isAuthLoaded) {
      this.loadPcapFiles();
    }
    this.loadInterfaces();
    
    // Check if navigated from Feature Extraction or Network page
    const pendingPcap = localStorage.getItem('pendingDPIPcap');
    const fromNetwork = localStorage.getItem('pendingDPIFromNetwork');
    
    if (!pendingPcap) {
      // Only load status if NOT coming from another page
      this.loadStatus();
    }
    
    // Removed continuous status polling - status will only be checked:
    // 1. On initial mount (above)
    // 2. When starting analysis (in startAnalysis)
    // 3. During active analysis (via auto-reload)
    
    // If navigated from Feature Extraction or Network page
    try {
      if (pendingPcap) {
        // Wait for pcapFiles to load, then check for existing session
        setTimeout(async () => {
          // Check if there's an existing DPI session for this PCAP
          try {
            const response = await fetch(`${SERVER_URL}/api/dpi/status`);
            if (response.ok) {
              const statusData = await response.json();
              
              // If there's an active session with the same PCAP, reload the data
              if (statusData.sessionId && statusData.pcapFile === pendingPcap && statusData.mode === 'offline') {
                this.setState({ 
                  selectedPcap: pendingPcap,
                  mode: 'offline',
                  loadedFromFeatureExtraction: !fromNetwork, // Only show tag if from Feature Extraction
                  isRunning: statusData.isRunning || statusData.mmtRunning,
                  sessionId: statusData.sessionId,
                  loading: false,
                  error: null,
                });
                
                localStorage.removeItem('pendingDPIPcap');
                localStorage.removeItem('pendingDPIFromNetwork');
                
                notify.success('DPI Session Restored', `Reloading existing DPI analysis for "${pendingPcap}"`);
                
                // Load the existing data
                this.loadData();
                
                return;
              }
            }
          } catch (e) {
            console.error('Error checking DPI status:', e);
          }
          
          // No existing session found, check if we have a saved sessionId for this PCAP
          try {
            const mapping = JSON.parse(localStorage.getItem('dpiPcapSessions') || '{}');
            const savedSessionId = mapping[pendingPcap];
            
            if (savedSessionId) {
              // We have a previous session for this PCAP!
              this.setState({ 
                selectedPcap: pendingPcap,
                mode: 'offline',
                loadedFromFeatureExtraction: !fromNetwork, // Only show tag if from Feature Extraction
                sessionId: savedSessionId,
                loading: true,
              });
              localStorage.removeItem('pendingDPIPcap');
              localStorage.removeItem('pendingDPIFromNetwork');
              
              // Try to load the data for this session
              this.loadData().then(() => {
                notify.success('DPI Results Restored', `Showing previous DPI analysis for "${pendingPcap}"`);
              }).catch(() => {
                // Failed to load data, session might be expired - auto-start DPI analysis
                this.setState({
                  selectedPcap: pendingPcap,
                  mode: 'offline',
                  loading: false,
                  sessionId: null,
                  hierarchyData: [],
                  trafficData: [],
                  statistics: null,
                  conversations: [],
                  packetSizes: [],
                  selectedProtocols: ['ETHERNET'],
                }, () => {
                  localStorage.removeItem('pendingDPIPcap');
                  localStorage.removeItem('pendingDPIFromNetwork');
                  // Only show notification if coming from Feature Extraction, not from Network
                  if (!fromNetwork) {
                    notify.info('Auto-starting DPI Analysis', `Previous session expired. Automatically analyzing "${pendingPcap}" with DPI...`);
                  }
                  // Trigger DPI analysis automatically
                  setTimeout(() => this.startAnalysis(), 1000);
                });
              });
            } else {
              // No previous session found - auto-start DPI analysis for both Network and Feature Extraction
              this.setState({ 
                selectedPcap: pendingPcap,
                mode: 'offline',
                loadedFromFeatureExtraction: !fromNetwork, // Only show tag if from Feature Extraction
                loading: false,
                hierarchyData: [],
                trafficData: [],
                statistics: null,
                conversations: [],
                packetSizes: [],
                selectedProtocols: ['ETHERNET'],
              }, () => {
                // Auto-start DPI analysis after state is set
                localStorage.removeItem('pendingDPIPcap');
                localStorage.removeItem('pendingDPIFromNetwork');
                // Only show notification if coming from Feature Extraction, not from Network
                if (!fromNetwork) {
                  notify.info('Auto-starting DPI Analysis', `Automatically analyzing "${pendingPcap}" with DPI...`);
                }
                // Trigger DPI analysis automatically
                setTimeout(() => this.startAnalysis(), 1000);
              });
            }
          } catch (e) {
            console.error('Failed to restore DPI session:', e);
          }
        }, 500);
      }
    } catch (e) {
      // ignore storage errors
    }
  }

  componentDidUpdate(prevProps) {
    // Load files when auth finishes loading
    if (!prevProps.isAuthLoaded && this.props.isAuthLoaded) {
      this.loadPcapFiles();
    }
  }

  componentWillUnmount() {
    // Pending retries check this flag, so they stop once the page is left
    this.unmounted = true;
    if (this.reloadInterval) {
      clearInterval(this.reloadInterval);
    }
  }

  loadPcapFiles = async () => {
    try {
      const response = await fetch(`${SERVER_URL}/api/pcaps`);
      if (response.ok) {
        const data = await response.json();
        // data now contains: { pcaps: [{name, type, path}], samples: [...], userUploads: [...] }
        this.setState({
          pcapFiles: data.pcaps || [],
          sampleFiles: data.samples || [],
          userFiles: data.userUploads || [],
          // Do not auto-select a PCAP; keep current selection as-is
          selectedPcap: this.state.selectedPcap || null,
        });
      }
    } catch (error) {
      console.error('Error loading PCAP files:', error);
    }
  };

  loadInterfaces = async () => {
    try {
      const response = await fetch(`${SERVER_URL}/api/dpi/interfaces`);
      if (response.ok) {
        const data = await response.json();
        this.setState({ 
          interfaces: data.interfaces || [],
          selectedInterface: data.interfaces && data.interfaces.length > 0 ? data.interfaces[0] : null
        });
      }
    } catch (error) {
      console.error('Error loading interfaces:', error);
    }
  };

  loadStatus = async (silentCheck = false) => {
    try {
      const response = await fetch(`${SERVER_URL}/api/dpi/status`);
      if (response.ok) {
        const data = await response.json();
        
        // Check if session ended (was running, now stopped)
        const sessionEnded = this.state.isRunning && !data.isRunning && !data.mmtRunning;
        
        // Check if session just started (wasn't running, now is)
        const sessionStarted = !this.state.isRunning && (data.isRunning || data.mmtRunning);
        
        // Only update state if there's an actual change
        if (sessionEnded || sessionStarted || this.state.sessionId !== data.sessionId) {
          this.setState({
            isRunning: data.isRunning || data.mmtRunning,
            sessionId: data.sessionId,
            mode: data.mode || this.state.mode,
          });
        }
        
        // If session just ended, notify user and stop auto-reload
        if (sessionEnded && !silentCheck) {
          this.stopAutoReload();
          notify.success('DPI Session Ended', 'The DPI analysis has been stopped.');
        }
        
        // If session just started, start auto-reload
        if (sessionStarted) {
          notify.info('DPI Session Active', `${data.mode === 'online' ? 'Online' : 'Offline'} DPI analysis is running.`);
          this.startAutoReload();
        }
        
        // Only load data if session is running (don't load when stopped)
        if (data.sessionId && (data.isRunning || data.mmtRunning)) {
          this.loadData();
        }
      }
    } catch (error) {
      console.error('Error loading status:', error);
    }
  };

  loadData = async (isInitialLoad = false) => {
    if (this.unmounted) return;
    // Don't show loading spinner for auto-refresh in online mode
    const shouldShowLoading = isInitialLoad || this.state.mode !== 'online';
    
    if (shouldShowLoading) {
      this.setState({ loading: true, error: null });
    }
    
    
    try {
      // Build URL with sessionId parameter for offline mode
      const url = this.state.sessionId 
        ? `${SERVER_URL}/api/dpi/data?sessionId=${this.state.sessionId}`
        : `${SERVER_URL}/api/dpi/data`;
      
      const response = await fetch(url);
      
      if (response.ok) {
        const data = await response.json();
        
        // Convert hierarchy to tree data format
        const newTreeData = this.convertToTreeData(data.hierarchy || []);
        
        // Backend already handles accumulation for online mode via dpiState.cumulativeProtocols
        // So we just use the data directly without additional accumulation
        const finalHierarchyData = newTreeData.length > 0 ? newTreeData : this.state.hierarchyData;
        
        // For traffic data, handle differently based on mode and initial load
        let finalTrafficData;
        if (this.state.mode === 'online') {
          if (data.trafficData && data.trafficData.length > 0) {
            // In online mode, append new traffic data to existing (backend sends incremental data)
            // But if this is the first load (state is empty), just use the new data
            if (this.state.trafficData.length === 0) {
              finalTrafficData = data.trafficData;
            } else {
              finalTrafficData = [...this.state.trafficData, ...data.trafficData];
            }
          } else {
            // No new data, keep existing
            finalTrafficData = this.state.trafficData;
          }
        } else if (this.state.mode === 'offline' && data.trafficData) {
          // For offline mode, replace with new data
          finalTrafficData = data.trafficData;
        } else {
          finalTrafficData = this.state.trafficData;
        }
        
        // Calculate the actual last data timestamp from traffic data
        let lastDataTimestamp = data.lastUpdate;
        if (finalTrafficData && finalTrafficData.length > 0) {
          // Get the maximum timestamp from all traffic data points
          const maxTimestamp = finalTrafficData.reduce((m, d) => Math.max(m, d.time || d.timestamp || 0), -Infinity);
          if (maxTimestamp > 0) {
            lastDataTimestamp = new Date(maxTimestamp * 1000).toISOString();
          }
        }
        
        // For online mode: accumulate conversations and packet sizes
        // For offline mode: replace with new data
        let finalConversations, finalPacketSizes;
        
        if (this.state.mode === 'online') {
          // In online mode, always use the latest data from backend (backend accumulates)
          finalConversations = data.conversations && data.conversations.length > 0 
            ? data.conversations 
            : this.state.conversations;
          finalPacketSizes = data.packetSizes && data.packetSizes.length > 0 
            ? data.packetSizes 
            : this.state.packetSizes;
        } else {
          // In offline mode, use new data or keep existing
          finalConversations = data.conversations && data.conversations.length > 0 
            ? data.conversations 
            : this.state.conversations;
          finalPacketSizes = data.packetSizes && data.packetSizes.length > 0 
            ? data.packetSizes 
            : this.state.packetSizes;
        }
        
        // Check if session ended during data load
        const sessionEnded = this.state.isRunning && !data.isRunning;
        
        this.setState({
          hierarchyData: finalHierarchyData,
          trafficData: finalTrafficData,
          statistics: data.statistics || null,
          conversations: finalConversations,
          packetSizes: finalPacketSizes,
          isRunning: data.isRunning,
          lastUpdate: lastDataTimestamp,
          loading: false,
          error: null, // Clear error on successful load
        });
        
        // If session ended, stop auto-reload
        if (sessionEnded) {
          this.stopAutoReload();
          notify.success('DPI Session Ended', 'The DPI analysis has been stopped.');
        }
      } else {
        const errorData = await response.json();
        console.error('[DPI Frontend] Error response:', errorData);
        
        // If it's a "waiting for data" error in online mode, auto-retry after a delay
        if (this.state.mode === 'online' && 
            (errorData.error.includes('waiting') || 
             errorData.error.includes('empty') || 
             errorData.error.includes('No CSV'))) {
          // Don't show error for initial data wait in online mode
          if (!this.state.hierarchyData || this.state.hierarchyData.length === 0) {
            this.setState({ 
              error: errorData.error + ' (auto-retrying...)',
              loading: false 
            });
          }
          setTimeout(() => this.loadData(), 3000);
        } else {
          this.setState({ 
            error: errorData.error || 'Failed to load data',
            loading: false 
          });
          // Reject the promise so .catch() handlers can detect the failure
          throw new Error(errorData.error || 'Failed to load data');
        }
      }
    } catch (error) {
      console.error('[DPI Frontend] Error loading DPI data:', error);
      this.setState({ 
        error: error.message,
        loading: false 
      });
      // Re-throw to propagate to .catch() handlers
      throw error;
    }
  };

  convertToTreeData = (hierarchy) => {
    return hierarchy.map(node => {
      const isSelected = this.state.selectedProtocols.includes(node.name);
      return {
        title: node.name,
        key: node.name,
        packets: node.packets,
        dataVolume: node.dataVolume,
        isSelected: isSelected,
        children: node.children && node.children.length > 0 
          ? this.convertToTreeData(node.children) 
          : undefined,
      };
    });
  };

  accumulateHierarchyData = (existing, newData) => {
    // Create a map of existing nodes for quick lookup
    const existingMap = new Map();
    
    const mapNodes = (nodes) => {
      nodes.forEach(node => {
        existingMap.set(node.key, node);
        if (node.children) {
          mapNodes(node.children);
        }
      });
    };
    mapNodes(existing);
    
    // Accumulate new data into existing
    const accumulate = (nodes) => {
      return nodes.map(newNode => {
        const existingNode = existingMap.get(newNode.key);
        if (existingNode) {
          // Accumulate packets and data volume
          return {
            ...newNode,
            packets: existingNode.packets + newNode.packets,
            dataVolume: existingNode.dataVolume + newNode.dataVolume,
            children: newNode.children ? accumulate(newNode.children) : undefined,
          };
        }
        return newNode; // New protocol, keep as is
      });
    };
    
    return accumulate(newData);
  };

  convertToTableData = (hierarchy, parentKey = '') => {
    let tableData = [];
    
    hierarchy.forEach((node, index) => {
      const key = parentKey ? `${parentKey}-${index}` : `${index}`;
      tableData.push({
        key,
        name: node.name,
        packets: node.packets,
        dataVolume: node.dataVolume,
        children: node.children && node.children.length > 0 
          ? this.convertToTableData(node.children, key)
          : undefined,
      });
    });
    
    return tableData;
  };

  formatBytes = (bytes) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  formatBytesToScale = (bytes) => {
    // Convert to appropriate scale for chart Y-axis
    if (bytes === 0) return 0;
    const k = 1024;
    // Determine best scale based on max value
    if (bytes >= k * k * k) return bytes / (k * k * k); // GB
    if (bytes >= k * k) return bytes / (k * k); // MB
    if (bytes >= k) return bytes / k; // KB
    return bytes; // B
  };

  getDataVolumeScale = (data) => {
    if (!data || data.length === 0) return { scale: 1, unit: 'B' };
    const maxValue = data.reduce((m, d) => Math.max(m, d.value || 0), -Infinity);
    const k = 1024;
    if (maxValue >= k * k * k) return { scale: k * k * k, unit: 'GB' };
    if (maxValue >= k * k) return { scale: k * k, unit: 'MB' };
    if (maxValue >= k) return { scale: k, unit: 'KB' };
    return { scale: 1, unit: 'B' };
  };

  formatTimestamp = (timestamp) => {
    // timestamp is already in milliseconds from getLineChartData
    const date = new Date(timestamp);
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    return `${hours}:${minutes}:${seconds}`;
  };

  toggleProtocolSelection = (protocol) => {
    const { selectedProtocols } = this.state;
    const index = selectedProtocols.indexOf(protocol);
    
    if (index > -1) {
      // Remove protocol
      this.setState({
        selectedProtocols: selectedProtocols.filter(p => p !== protocol)
      });
    } else {
      // Add protocol (max 5)
      if (selectedProtocols.length >= 5) {
        this.setState({ error: 'Maximum 5 protocols can be selected' });
        setTimeout(() => this.setState({ error: null }), 3000);
        return;
      }
      this.setState({
        selectedProtocols: [...selectedProtocols, protocol]
      });
    }
  };

  startAnalysis = async () => {
    const { mode, selectedPcap, selectedInterface } = this.state;
    
    // Security check: Prevent online DPI for non-admin users
    if (mode === 'online' && !this.props.canPerformOnlineActions) {
      message.error('Administrator privileges required for online DPI analysis');
      this.setState({ mode: 'offline' });
      return;
    }
    
    
    // Clear all previous data to show only new traffic
    this.setState({ 
      loading: true, 
      error: null,
      hierarchyData: [],
      trafficData: [],
      statistics: null,
      conversations: [],
      packetSizes: [],
      selectedProtocols: ['ETHERNET'], // Reset to default
      lastUpdate: null,
    });
    
    try {
      const endpoint = mode === 'offline' 
        ? `${SERVER_URL}/api/dpi/start/offline`
        : `${SERVER_URL}/api/dpi/start/online`;
      
      const body = mode === 'offline'
        ? { pcapFile: selectedPcap }
        : { interface: selectedInterface };
      
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }, this.props.userRole);
      
      if (response.ok) {
        const data = await response.json();
        this.setState({
          isRunning: true,
          sessionId: data.sessionId,
          loading: false,
        });
        
        notify.info('DPI Analysis Started', mode === 'offline' 
            ? `Analyzing "${selectedPcap}"...`
            : `Analyzing traffic on interface "${selectedInterface}"...`, { duration: 2 });
        
        // Save PCAP-to-sessionId mapping for later restoration
        if (mode === 'offline' && selectedPcap && data.sessionId) {
          try {
            const mapping = JSON.parse(localStorage.getItem('dpiPcapSessions') || '{}');
            mapping[selectedPcap] = data.sessionId;
            localStorage.setItem('dpiPcapSessions', JSON.stringify(mapping));
          } catch (e) {
            console.error('Failed to save DPI session mapping:', e);
          }
        }
        
        // Start polling for data
        // For online mode, wait longer for first CSV file to be generated
        const delay = mode === 'online' ? 6000 : 2000;
        setTimeout(() => this.loadData(true), delay);
        
        // Always start auto-reload for live updates
        this.startAutoReload();
      } else {
        const errorData = await response.json();
        this.setState({ 
          error: errorData.error || 'Failed to start analysis',
          loading: false 
        });
      }
    } catch (error) {
      console.error('Error starting analysis:', error);
      this.setState({ 
        error: error.message,
        loading: false 
      });
    }
  };

  handleExtractFeatures = () => {
    const { mode, selectedPcap } = this.state;
    
    // Only works for offline mode with a selected PCAP
    if (mode === 'offline' && selectedPcap) {
      try {
        localStorage.setItem('pendingFeatureExtractionPcap', selectedPcap);
        localStorage.setItem('pendingFeatureExtractionFromDPI', 'true');
        notify.success('Navigating to Feature Extraction', `PCAP file "${selectedPcap}" will be loaded for feature extraction.`);
        goTo('/features');
      } catch (e) {
        notify.error(e, 'Navigation failed');
      }
    } else if (mode === 'offline') {
      message.warning('Please select a PCAP file first');
    }
    // Online mode: button is disabled, so this won't be called
  };

  handleViewNetwork = () => {
    const { mode, selectedPcap } = this.state;
    
    // Only works for offline mode with a selected PCAP
    if (mode === 'offline' && selectedPcap) {
      try {
        localStorage.setItem('pendingNetworkPcap', selectedPcap);
        localStorage.setItem('pendingNetworkFromDPI', 'true');
        notify.success('Navigating to Network Analysis', `PCAP file "${selectedPcap}" will be loaded for network analysis.`);
        goTo('/network');
      } catch (e) {
        notify.error(e, 'Navigation failed');
      }
    } else if (mode === 'offline') {
      message.warning('Please select a PCAP file first');
    }
    // Online mode: button is disabled, so this won't be called
  };

  stopAnalysis = async () => {
    try {
      
      const response = await fetch(`${SERVER_URL}/api/dpi/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      
      if (response.ok) {
        await response.json();
        
        // Stop auto-reload
        if (this.reloadInterval) {
          clearInterval(this.reloadInterval);
          this.reloadInterval = null;
        }
        
        // Update state and show notification
        this.setState({
          isRunning: false,
          error: null,
        });
        
        notify.success('DPI Stopped', 'The DPI analysis has been stopped successfully.');
      } else {
        const errorData = await response.json();
        this.setState({ 
          error: errorData.error || 'Failed to stop analysis'
        });
      }
    } catch (error) {
      console.error('Error stopping analysis:', error);
      this.setState({ 
        error: error.message
      });
    }
  };

  startAutoReload = () => {
    if (this.reloadInterval) {
      clearInterval(this.reloadInterval);
    }
    
    // Use shorter interval for online mode (3 seconds) for more responsive updates
    const interval = this.state.mode === 'online' ? 3000 : 5000;
    
    this.reloadInterval = setInterval(() => {
      if (this.state.isRunning) {
        this.loadData();
      }
    }, interval);
  };

  stopAutoReload = () => {
    if (this.reloadInterval) {
      clearInterval(this.reloadInterval);
      this.reloadInterval = null;
    }
  };

  onExpand = (expandedKeysValue) => {
    this.setState({
      expandedKeys: expandedKeysValue,
      autoExpandParent: false,
    });
  };

  getLineChartData = () => {
    const { trafficData, selectedProtocols, metricType } = this.state;
    
    if (!trafficData || trafficData.length === 0) {
      return [];
    }
    
    // Filter data by selected protocols
    const filtered = trafficData.filter(d => {
      // Check if any selected protocol is in the protocol hierarchy
      return selectedProtocols.some(proto => 
        d.protocol.toLowerCase().includes(proto.toLowerCase())
      );
    });
    
    
    // Get scale for data volume
    let scale = { scale: 1, unit: 'B' };
    if (metricType === 'dataVolume') {
      const tempData = filtered.map(d => ({ value: d.dataVolume }));
      scale = this.getDataVolumeScale(tempData);
    }
    
    // Format for line chart with selected metric
    const chartData = filtered.map(d => {
      // Convert timestamp to milliseconds for JavaScript Date
      const timestamp = (d.timestamp || d.time) * 1000;
      return {
        time: timestamp, // Use milliseconds for proper date handling
        protocol: d.protocol,
        value: metricType === 'dataVolume' ? d.dataVolume / scale.scale : d.packetCount,
        rawValue: metricType === 'dataVolume' ? d.dataVolume : d.packetCount,
        unit: metricType === 'dataVolume' ? scale.unit : '',
      };
    });
    
    // Sort by time to ensure proper chart rendering
    chartData.sort((a, b) => a.time - b.time);
    
    return chartData;
  };

  render() {
    const { 
      mode, 
      pcapFiles, 
      interfaces, 
      selectedPcap, 
      selectedInterface,
      isRunning,
      loading,
      lastUpdate,
      hierarchyData,
      trafficData,
      metricType,
      uploadedPcapName,
    } = this.state;

    return (
      <PageLayout 
        pageTitle="Deep Packet Inspection" 
        pageSubTitle="Analyze network traffic with protocol hierarchy, statistics, and flow patterns using mmt-probe"
      >
          
          <SectionTitle>Configuration</SectionTitle>
          
          <Card style={{ marginBottom: 16 }}>
            {/* Mode selection on first line */}
            <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
              <Col flex="none">
                <strong style={{ marginRight: 8 }}>Mode:</strong>
              </Col>
              <Col flex="none">
                <Select
                  value={mode}
                  onChange={(value) => {
                    // Prevent switching to online if user doesn't have permission
                    if (value === 'online' && !this.props.canPerformOnlineActions) {
                      message.warning('Administrator privileges required for online DPI analysis');
                      return;
                    }
                    this.setState({ 
                      mode: value,
                      hierarchyData: [],
                      trafficData: [],
                      statistics: null,
                      conversations: [],
                      packetSizes: [],
                      selectedProtocols: ['ETHERNET'],
                      lastUpdate: null,
                    });
                  }}
                  style={{ width: 200 }}
                  disabled={isRunning}
                >
                  <Option value="offline">Offline (PCAP)</Option>
                  <Option value="online" disabled={!this.props.canPerformOnlineActions}>
                    <Tooltip title={!this.props.canPerformOnlineActions ? "Admin access required" : ""}>
                      Online (Interface) {!this.props.canPerformOnlineActions && <LockOutlined />}
                    </Tooltip>
                  </Option>
                </Select>
              </Col>
            </Row>
            
            {/* Divider */}
            <Divider style={{ margin: '16px 0' }} />
            
            {/* Rest of controls on second line */}
            <Row gutter={4} align="middle" justify="space-between">
              <Col flex="none">
                <strong style={{ marginRight: 4 }}><span style={{ color: colors.error }}>* </span>{mode === 'offline' ? 'PCAP File:' : 'Interface:'}</strong>
              </Col>
              <Col flex="none">
                {mode === 'offline' ? (
                  <PcapPicker
                    pcaps={pcapFiles}
                    value={selectedPcap}
                    uploaded={!!uploadedPcapName}
                    canUpload={this.props.isSignedIn}
                    disabled={isRunning}
                    purpose="DPI analysis"
                    selectStyle={{ width: 250 }}
                    onChange={(value) => this.setState({
                      selectedPcap: value,
                      uploadedPcapName: null,
                      loadedFromFeatureExtraction: false,
                      hierarchyData: value ? this.state.hierarchyData : [],
                      trafficData: value ? this.state.trafficData : [],
                      statistics: value ? this.state.statistics : null,
                      conversations: value ? this.state.conversations : [],
                      packetSizes: value ? this.state.packetSizes : [],
                    })}
                    onClear={() => this.setState({
                      uploadedPcapName: null,
                      selectedPcap: null,
                      hierarchyData: [],
                      trafficData: [],
                      statistics: null,
                      conversations: [],
                      packetSizes: [],
                      sessionId: null,
                      lastUpdate: null,
                    })}
                    onUploaded={(name) => {
                      this.setState({ uploadedPcapName: name, selectedPcap: name });
                      this.loadPcapFiles();
                    }}
                  />
                ) : (
                  <Select
                    value={selectedInterface}
                    onChange={(value) => this.setState({ 
                      selectedInterface: value,
                      hierarchyData: value ? this.state.hierarchyData : [],
                      trafficData: value ? this.state.trafficData : [],
                      statistics: value ? this.state.statistics : null,
                      conversations: value ? this.state.conversations : [],
                      packetSizes: value ? this.state.packetSizes : [],
                      lastUpdate: value ? this.state.lastUpdate : null
                    })}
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
              </Col>
              
              <Col flex="none" style={{ marginLeft: 12 }}>
                <Space size="small" wrap>
                  <Button 
                    type="primary"
                    icon={<ApartmentOutlined />}
                    onClick={this.startAnalysis}
                    loading={loading}
                    disabled={isRunning || (mode === 'offline' ? !selectedPcap : !selectedInterface)}
                  >
                    View DPI
                  </Button>
                  {isRunning && mode === 'online' && (
                    <Button
                      danger
                      icon={<StopOutlined />}
                      onClick={this.stopAnalysis}
                      disabled={!isRunning}
                    >
                      Stop
                    </Button>
                  )}
                  <Button
                    type={mode === 'offline' && selectedPcap ? 'primary' : 'default'}
                    icon={<ApiOutlined />}
                    onClick={this.handleViewNetwork}
                    disabled={mode === 'online' || !selectedPcap || isRunning}
                    title={mode === 'online' ? 'Network analysis is only available for offline PCAP analysis' : (isRunning ? 'Please wait for DPI analysis to complete' : '')}
                  >
                    View Network
                  </Button>
                  <Button
                    type={mode === 'offline' && selectedPcap ? 'primary' : 'default'}
                    icon={<FolderOpenOutlined />}
                    onClick={this.handleExtractFeatures}
                    disabled={mode === 'online' || !selectedPcap || isRunning}
                    title={mode === 'online' ? 'Feature extraction is only available for offline PCAP analysis' : (isRunning ? 'Please wait for DPI analysis to complete' : '')}
                  >
                    Extract Features
                  </Button>
                </Space>
              </Col>
              
              {lastUpdate && mode === 'online' && (
                <>
                  <Col flex="none" style={{ marginLeft: 12 }}>
                    <strong style={{ marginRight: 4 }}>Last Update:</strong>
                  </Col>
                  <Col flex="none">
                    <span style={{ fontSize: '12px' }}>
                      {new Date(lastUpdate).toLocaleTimeString()}
                    </span>
                  </Col>
                </>
              )}
            </Row>
          </Card>
          
          
          {(selectedPcap || selectedInterface || hierarchyData.length > 0 || trafficData.length > 0) && (
            <>
              <SectionTitle>Traffic Analysis</SectionTitle>
              
              {this.renderStatisticsSummary()}
              
              <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ marginRight: 8 }}>Flow Direction:</strong>
                  <Select
                    value={this.state.showDirectional ? 'directional' : 'combined'}
                    onChange={(value) => this.setState({ showDirectional: value === 'directional' })}
                    style={{ width: 150 }}
                    size="small"
                  >
                    <Option value="combined">Combined</Option>
                    <Option value="directional">In/Out Flows</Option>
                  </Select>
                </div>
                <div>
                  <strong style={{ marginRight: 8 }}>Metric:</strong>
                  <Select
                    value={metricType}
                    onChange={(value) => this.setState({ metricType: value })}
                    style={{ width: 200 }}
                    size="small"
                  >
                    <Option value="dataVolume">Data Volume</Option>
                    <Option value="packetCount">Packet Count</Option>
                    <Option value="packetRate">Packet Rate (pps)</Option>
                    <Option value="dataRate">Data Rate (Mbps)</Option>
                    <Option value="avgPacketSize">Avg Packet Size</Option>
                  </Select>
                </div>
              </div>
              
              <Card style={{ marginBottom: 16 }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Protocol Timeline</h3>
                  <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                    Time series showing data volume or packet count trends across protocols
                  </span>
                </div>
                {this.renderStackedAreaChart()}
              </Card>
              
              <Row gutter={16}>
                <Col span={12}>
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Protocol Hierarchy</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Tree view of network protocols and their data volume distribution
                      </span>
                    </div>
                    {this.renderProtocolHierarchy()}
                  </Card>
                  
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Port Distribution</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Distribution of network traffic across different port numbers
                      </span>
                    </div>
                    {this.renderPortDistribution()}
                  </Card>
                  
                  <Card style={{ marginBottom: 24 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Packet Size Distribution</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Histogram showing the distribution of packet sizes in the captured traffic
                      </span>
                    </div>
                    {this.renderPacketSizeHistogram()}
                  </Card>
                </Col>
                
                <Col span={12}>
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Protocol Distribution</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Pie chart showing the proportion of each protocol in total traffic
                      </span>
                    </div>
                    {this.renderProtocolDistributionPie()}
                  </Card>
                  
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Top Conversations (IP Pairs)</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Most active network conversations ranked by data volume or packet count
                      </span>
                    </div>
                    {this.renderTopConversations()}
                  </Card>
                  
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Top Talkers (Most Active IPs)</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        IP addresses generating the most network traffic
                      </span>
                    </div>
                    {this.renderTopTalkers()}
                  </Card>
                  
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Application Protocols</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Distribution of application-layer protocols (HTTP, DNS, SSH, etc.)
                      </span>
                    </div>
                    {this.renderApplicationProtocols()}
                  </Card>
                  
                  <Card style={{ marginBottom: 16 }}>
                    <div style={{ marginBottom: 16 }}>
                      <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Bidirectional Flows</h3>
                      <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                        Analysis of two-way communication patterns between network endpoints
                      </span>
                    </div>
                    {this.renderBidirectionalFlow()}
                  </Card>
                </Col>
              </Row>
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
  return <DPIPage {...props} userRole={userRole} canPerformOnlineActions={canPerformOnlineActions} isSignedIn={isSignedIn} isAuthLoaded={isLoaded} />;
};

export default DPIPageWithRole;
