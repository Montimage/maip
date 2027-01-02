import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { message, Menu } from 'antd';
import { LockMark, lockedLabel } from '../components/ui';
import { connect } from "react-redux";
import { useUserRole } from '../hooks/useUserRole';


import notify from '../utils/notify';
import { SERVER_URL } from "../constants";
import { requestBuildConfigModel, requestAllReports, requestAllModels, requestPredict, requestPredictStatus, requestRunLime } from "../actions";
import { requestMMTStatus, requestMMTOffline, requestCsvReports, requestPredictStats, requestPredictionAttack, requestAssistantExplainFlow, requestPredictOfflineQueued, requestPredictJobStatus } from "../api";
import { getLastPath, isModelIdInPath } from "../utils";
import { buildAttackTable, SCORE_COLUMN } from '../utils/attacksTable';
import { goTo } from "../utils/navigation";
import * as configurationSection from "./predict/configuration";
import * as resultsSection from "./predict/results";



class PredictPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      // Mode selection
      mode: 'offline', // 'offline' or 'online'
      
      // Offline mode
      modelId: null,
      testingPcapFile: null,
      testingDataset: null,
      pcapFiles: [],
      wasUploaded: false,
      
      // Online mode
      interface: null,
      interfacesOptions: [],
      windowSec: 10,
      totalDurationSec: null,
      isCapturing: false,
      status: null,
      lastProcessedFile: null,
      processedFiles: [],
      isProcessingSlice: false,
      sessionDir: null,
      processedCsvs: [],
      
      // Shared state
      isRunning: (props.predictStatus && props.predictStatus.isRunning) ? props.predictStatus.isRunning : false,
      isMMTRunning: (props.mmtStatus && props.mmtStatus.isRunning) ? props.mmtStatus.isRunning : false,
      currentJobId: null, // Job ID for queued predictions
      currentPredictionId: null, // Prediction ID for results
      predictStats: null,
      attackCsv: null,
      attackRows: [],
      attackColumns: [],
      attackFlowColumns: [],
      mitigationColumns: [],
      attackPagination: { current: 1, pageSize: 10 },
      
      // Online aggregation
      aggregateNormal: 0,
      aggregateMalicious: 0,
      lastSliceStats: null,
      hasResultsShown: false,
      lastShownPredictionId: null,
      lastStatsSignature: null,
      loadedPredictionIds: [],
      
      // Modals
      limeModalVisible: false,
      limeValues: [],
      assistantModalVisible: false,
      assistantText: '',
      assistantLoading: false,
    };
    this.handleButtonStart = this.handleButtonStart.bind(this);
    this.handleButtonStop = this.handleButtonStop.bind(this);
    this.pollStatus = this.pollStatus.bind(this);
  }

  // Extract flow details (IPs, ports, rates, sessionId) from a record
  /** True on /predict/<modelId>; read on each call since pages are reached without reloads */
  isModelIdPresent = () => isModelIdInPath('predict');

  computeFlowDetails = (record) => {
    const keyList = Object.keys(record).filter(k => k !== 'key');
    
    // First try to extract IPs from ip.pkts_per_flow column (format: "['ip1', 'ip2']")
    let srcIp = null;
    let dstIp = null;
    const pktsPerFlow = record['ip.pkts_per_flow'];
    if (pktsPerFlow && typeof pktsPerFlow === 'string') {
      const matches = pktsPerFlow.match(/\['([^']+)',\s*'([^']+)'\]/);
      if (matches && matches.length === 3) {
        srcIp = matches[1];
        dstIp = matches[2];
      }
    }
    
    // Fallback: Try to find separate IP columns if not found in ip.pkts_per_flow
    if (!srcIp || !dstIp) {
      const findKey = (patterns) => keyList.find(k => patterns.some(p => p.test(k)));
      const srcKey = findKey([
        /src.*ip/i, /source.*ip/i, /^ip[_-]?src$/i, /^src[_-]?ip$/i, /(src|source).*addr/i, /^saddr$/i
      ]);
      const dstKey = findKey([
        /dst.*ip/i, /dest.*ip/i, /destination.*ip/i, /^ip[_-]?dst$/i, /^dst[_-]?ip$/i, /(dst|dest|destination).*addr/i, /^daddr$/i
      ]);
      const combinedIpKey = (!srcKey && !dstKey) ? findKey([/^ip$/i, /ip.*pair/i, /ip.*addr/i, /address/i]) : null;
      
      if (srcKey && !srcIp) srcIp = record[srcKey];
      if (dstKey && !dstIp) dstIp = record[dstKey];
      
      // Try extracting from combined IP key
      if (combinedIpKey && (!srcIp || !dstIp)) {
        const text = String(record[combinedIpKey] || '');
        const ipv4s = text.match(/(?:\d{1,3}\.){3}\d{1,3}/g) || [];
        if (!srcIp) srcIp = ipv4s[0] || null;
        if (!dstIp) dstIp = ipv4s[1] || null;
      }
    }
    
    const sessionId = record['ip.session_id'] || record['session_id'] || null;
    const dport = record['dport_g'] ?? record['dport_le'] ?? record['dport'] ?? null;
    const pktsRate = record['pkts_rate'] ?? null;
    const byteRate = record['byte_rate'] ?? null;
    
    
    return { srcIp, dstIp, sessionId, dport, pktsRate, byteRate };
  }

  // Strict IPv4 validation (each octet 0-255)
  isValidIPv4(ip) {
    if (typeof ip !== 'string') return false;
    const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    return m.slice(1).every(o => {
      const n = Number(o);
      return n >= 0 && n <= 255 && String(n) === String(Number(o));
    });
  }

  componentDidMount() {
    // /predict/<modelId> preselects the model
    if (this.isModelIdPresent()) {
      this.setState({ modelId: getLastPath() });
    }
    this.props.fetchAllReports();
    this.props.fetchAllModels();
    // Listing the server's interfaces is admin-only (live capture)
    if (this.props.canPerformOnlineActions) this.enableOnline();
    // Load PCAP files only after auth is loaded so x-user-id is sent
    if (this.props.isAuthLoaded) {
      this.fetchPcapFiles();
    }
    
    // If navigated from Feature Extraction with a pending PCAP/report, pre-select it and avoid re-running analysis
    try {
      const pending = localStorage.getItem('pendingPredictOfflinePcap');
      const pendingReportId = localStorage.getItem('pendingPredictOfflineReportId');
      if (pending) {
        this.setState({ mode: 'offline', testingPcapFile: pending, testingDataset: pendingReportId || null, predictStats: null }, async () => {
          if (pendingReportId) {
            // Also cache mapping for future reuse
            try {
              const raw = localStorage.getItem('pcapToReport');
              let map = raw ? JSON.parse(raw) : {};
              if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
              map[pending] = pendingReportId;
              localStorage.setItem('pcapToReport', JSON.stringify(map));
            } catch (_) {}
          } else {
            const cached = this.getCachedReportForPcap(pending);
            if (cached) {
              this.setState({ testingDataset: cached });
            } else {
              await this.startAnalysisForPcap(pending);
            }
          }
        });
        localStorage.removeItem('pendingPredictOfflinePcap');
        if (pendingReportId) localStorage.removeItem('pendingPredictOfflineReportId');
      }
    } catch (e) {
      // ignore storage errors
    }
  }
  
  componentWillUnmount() {
    this.unmounted = true;
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.predictTimer) clearInterval(this.predictTimer);
    if (this.intervalId) clearInterval(this.intervalId);
    if (this.chartRefreshTimer) clearInterval(this.chartRefreshTimer);
  }
  
  /** Admins: load the interfaces, and open online mode for ?mode=online (old /predict/online links) */
  enableOnline() {
    this.fetchInterfacesAndSetOptions();
    if (new URLSearchParams(window.location.search).get('mode') === 'online') this.setState({ mode: 'online' });
  }

  async fetchInterfacesAndSetOptions() {
    let interfacesOptions = [];
    try {
      const url = `${SERVER_URL}/api/predict/interfaces`;
      const response = await fetch(url);
      const data = await response.json();
      if (data.error) throw data.error;
      const interfaces = data.interfaces;
      interfacesOptions = interfaces.map(i => {
        const dev = String(i).split(/\s*-\s*/)[0];
        return { label: i, value: dev };
      });
    } catch (error) {
      console.error('Error:', error);
    }
    this.setState({ interfacesOptions });
  }

  async fetchPcapFiles() {
    try {
      const res = await fetch(`${SERVER_URL}/api/pcaps`);
      if (!res.ok) return;
      const data = await res.json();
      this.setState({ pcapFiles: data.pcaps || [] });
    } catch (e) {
      // ignore
    }
  }

  // Retrieve cached report id mapped to a given PCAP filename from localStorage
  getCachedReportForPcap = (pcapName) => {
    try {
      const raw = localStorage.getItem('pcapToReport');
      const map = raw ? JSON.parse(raw) : {};
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        return map[pcapName] || null;
      }
    } catch (e) {
      // ignore
    }
    return null;
  }

  // Start MMT offline analysis for a given PCAP and set testingDataset to the resulting report id
  startAnalysisForPcap = async (pcapName) => {
    if (!pcapName) return null;
    const delay = (ms) => new Promise(res => setTimeout(res, ms));
    try {
      const startStatus = await requestMMTOffline(pcapName, this.props.userRole);
      if (startStatus && startStatus.sessionId) {
        const targetSessionId = startStatus.sessionId;
        const maxAttempts = 60; // ~2 minutes
        const intervalMs = 2000;
        let attempt = 0;
        while (attempt < maxAttempts) {
          const status = await requestMMTStatus();
          if (!status.isRunning && status.sessionId === targetSessionId) break;
          await delay(intervalMs);
          attempt += 1;
        }
        const reportId = `report-${targetSessionId}`;
        this.setState({ testingDataset: reportId });
        // Cache mapping for reuse later
        try {
          const raw = localStorage.getItem('pcapToReport');
          let map = raw ? JSON.parse(raw) : {};
          if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
          map[pcapName] = reportId;
          localStorage.setItem('pcapToReport', JSON.stringify(map));
        } catch (e) {
          // ignore storage errors
        }
        // Refresh reports list so the dataset appears in options
        this.props.fetchAllReports && this.props.fetchAllReports();
        notify.success('Report ready', `Generated ${reportId} for ${pcapName}`);
        return reportId;
      }
    } catch (e) {
      console.error('Failed to start offline analysis:', e);
      notify.error(e, 'Analysis failed');
    }
    return null;
  }

  handlePredictOffline = async () => {
    const delay = ms => new Promise(res => setTimeout(res, ms));
    const {
      modelId,
      testingPcapFile,
      testingDataset,
      isRunning,
    } = this.state;

    let fetchModelId = this.isModelIdPresent() ? getLastPath() : modelId;
    let csvReports = [];
    let updatedTestingDataset = null;

    if (!isRunning) {
      // Set isRunning immediately to disable button and show loading spinner
      this.setState({ isRunning: true });
      if (testingDataset) {
        updatedTestingDataset = testingDataset;
      } else if (testingPcapFile) {
        // Prefer existing mapping to avoid re-running analysis
        const cached = this.getCachedReportForPcap(testingPcapFile);
        if (cached) {
          updatedTestingDataset = cached;
          this.setState({ testingDataset: updatedTestingDataset });
        } else {
          // Start offline analysis and get the sessionId immediately
          const startStatus = await requestMMTOffline(testingPcapFile, this.props.userRole);
          if (startStatus && startStatus.sessionId) {
            const targetSessionId = startStatus.sessionId;
            // Poll MMT status until analysis completes (isRunning becomes false)
            const maxAttempts = 60; // ~2 minutes
            const intervalMs = 2000;
            let attempt = 0;
            while (attempt < maxAttempts) {
              const status = await requestMMTStatus();
              if (!status.isRunning && status.sessionId === targetSessionId) {
                break;
              }
              await delay(intervalMs);
              attempt += 1;
            }
            updatedTestingDataset = `report-${targetSessionId}`;
            this.setState({ testingDataset: updatedTestingDataset });
            // Cache mapping for future use
            try {
              const raw = localStorage.getItem('pcapToReport');
              let map = raw ? JSON.parse(raw) : {};
              if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
              map[testingPcapFile] = updatedTestingDataset;
              localStorage.setItem('pcapToReport', JSON.stringify(map));
            } catch (_) {}
          } else {
            console.error('Failed to start MMT offline analysis or missing sessionId');
            this.setState({ isRunning: false });
            message.error('Failed to start MMT analysis');
            return;
          }
        }
      }

      if (updatedTestingDataset) {
        try {
          csvReports = await requestCsvReports(updatedTestingDataset);
          if (csvReports.length === 0) {
            console.error(`Testing dataset is not valid!`);
            this.setState({ isRunning: false });
            message.error('Testing dataset is not valid');
          } else {
            // Queue-based prediction
            
            // Call new queue-based API
            
            try {
              const queueResponse = await requestPredictOfflineQueued(fetchModelId, updatedTestingDataset, csvReports[0]);
              
              this.setState({ 
                currentJobId: queueResponse.jobId,
                currentPredictionId: queueResponse.predictionId
              });
              
              notify.success('Prediction Job Queued', 'Prediction has been queued successfully.');
              
              // Poll job status instead of old predict status
              this.intervalId = setInterval(async () => {
              try {
                const jobStatus = await requestPredictJobStatus(this.state.currentJobId);
                
                if (jobStatus.status === 'completed') {
                  clearInterval(this.intervalId);
                  this.intervalId = null;
                  this.setState({ isRunning: false });
                  
                  // Load prediction results manually
                  const predictionId = this.state.currentPredictionId;
                  
                  try {
                    const { requestPredictStats, requestPredictionAttack } = require('../api');
                    const predictStats = await requestPredictStats(predictionId);
                    
                    let attackCsv = null;
                    try {
                      attackCsv = await requestPredictionAttack(predictionId);
                    } catch (e) {
                      console.warn('No attack CSV available:', e.message);
                    }
                    
                    let attackRows = [];
                    let attackFlowColumns = [];
                    let mitigationColumns = [];
                    
                    if (attackCsv) {
                      const built = buildAttackTable({
                        csvString: attackCsv,
                        onAction: (key, record) => this.onMitigationAction(key, record),
                        buildMenu: (record, onAction) => {
                          const { userRole } = this.props;
                          const assistantDisabled = !userRole?.isAdmin;
                          return (
                            <Menu onClick={({ key }) => onAction && onAction(key, record)}>
                              <Menu.Item key="explain-gpt" disabled={assistantDisabled}>
                                Ask Assistant
                                {assistantDisabled && <LockMark />}
                              </Menu.Item>
                              <Menu.Item key="explain-shap" disabled={!userRole?.isSignedIn}>{lockedLabel('Explain (XAI SHAP)', !userRole?.isSignedIn)}</Menu.Item>
                              <Menu.Item key="explain-lime" disabled={!userRole?.isSignedIn}>{lockedLabel('Explain (XAI LIME)', !userRole?.isSignedIn)}</Menu.Item>
                            </Menu>
                          );
                        }
                      });
                      attackRows = built.rows;
                      attackFlowColumns = built.flowColumns;
                      mitigationColumns = built.mitigationColumns;
                    }
                    
                    this.setState({ 
                      predictStats, 
                      attackCsv, 
                      attackRows, 
                      attackFlowColumns, 
                      mitigationColumns 
                    });
                    
                    notify.success('Success', 'Prediction completed successfully!');
                  } catch (error) {
                    console.error('Error loading prediction results:', error);
                    message.error('Failed to load prediction results: ' + error.message);
                  }
                } else if (jobStatus.status === 'failed') {
                  clearInterval(this.intervalId);
                  this.intervalId = null;
                  this.setState({ isRunning: false });
                  console.error('Prediction failed:', jobStatus.failedReason);
                  message.error('Prediction failed: ' + jobStatus.failedReason);
                }
              } catch (error) {
                console.error('Error polling job status:', error);
              }
            }, 2000);
            } catch (error) {
              console.error('Error queueing prediction:', error);
              this.setState({ isRunning: false });
              message.error('Failed to queue prediction: ' + error.message);
            }
          }
        } catch (error) {
          console.error('Error in requestCsvReports:', error);
          this.setState({ isRunning: false });
          message.error('Failed to process dataset: ' + error.message);
        }
      }
    }
  }

  handleTablePredictStats = (csvData) => {
    const values = csvData.trim().split('\n')[1].split(',');
    const normalFlows = parseInt(values[0], 10);
    const maliciousFlows = parseInt(values[1], 10);
    const dataSource = [
      {
        key: 'data',
        "Normal flows": values[0],
        "Malicious flows": values[1],
        "Total flows": values[2]
      }
    ];
    const columns = [
      {
        title: 'Normal flows',
        dataIndex: 'Normal flows',
        align: 'center',
      },
      {
        title: 'Malicious flows',
        dataIndex: 'Malicious flows',
        align: 'center',
      },
      {
        title: 'Total flows',
        dataIndex: 'Total flows',
        align: 'center',
      }
    ];
    const tableConfig = {
      dataSource: dataSource,
      columns: columns,
      pagination: false
    };

    return { tableConfig, normalFlows, maliciousFlows };
  }

  async componentDidUpdate(prevProps, prevState) {
    // When auth becomes loaded, refresh PCAP list with user headers
    if (!prevProps.isAuthLoaded && this.props.isAuthLoaded) {
      this.fetchPcapFiles();
    }
    if (!prevProps.canPerformOnlineActions && this.props.canPerformOnlineActions) this.enableOnline();
    const prevPS = prevProps && prevProps.predictStatus ? prevProps.predictStatus : {};
    const currPS = this.props && this.props.predictStatus ? this.props.predictStatus : {};
    if ((prevPS.isRunning || false) !== (currPS.isRunning || false)) {
      this.setState({ isRunning: !!currPS.isRunning });
      if (!currPS.isRunning) {
        // Clear all prediction polling timers
        if (this.intervalId) {
          clearInterval(this.intervalId);
          this.intervalId = null;
        }
        if (this.predictTimer) {
          clearInterval(this.predictTimer);
          this.predictTimer = null;
        }
        
        const { mode } = this.state;
        if (mode === 'offline') {
          notify.success('Success', 'Make predictions successfully!');
          // Don't clear dataset/pcap - keep them to show results
          // User can manually clear them if they want to run another prediction
        } else {
          message.success('Online window prediction completed');
        }
        
        const lastPredictId = currPS.lastPredictedId || '';
        if (lastPredictId) {
          if (mode === 'online') {
            await this.appendAttackRowsFromPredictionId(lastPredictId);
          } else {
            // Offline mode: Fetch stats and attacks
            const predictStats = await requestPredictStats(lastPredictId);
            let attackCsv = null;
            try {
              attackCsv = await requestPredictionAttack(lastPredictId);
            } catch (e) {
              console.warn('No attack CSV available:', e.message);
            }
            let attackRows = [];
            let attackFlowColumns = [];
            let mitigationColumns = [];
            if (attackCsv) {
              const built = buildAttackTable({
                csvString: attackCsv,
                onAction: (key, record) => this.onMitigationAction(key, record),
                buildMenu: (record, onAction) => {
                  const { userRole } = this.props;
                  const assistantDisabled = !userRole?.isAdmin;
                  return (
                    <Menu onClick={({ key }) => onAction && onAction(key, record)}>
                      <Menu.Item key="explain-gpt" disabled={assistantDisabled}>
                        Ask Assistant
                        {assistantDisabled && <LockMark />}
                      </Menu.Item>
                      <Menu.Item key="explain-shap" disabled={!userRole?.isSignedIn}>{lockedLabel('Explain (XAI SHAP)', !userRole?.isSignedIn)}</Menu.Item>
                      <Menu.Item key="explain-lime" disabled={!userRole?.isSignedIn}>{lockedLabel('Explain (XAI LIME)', !userRole?.isSignedIn)}</Menu.Item>
                    </Menu>
                  );
                }
              });
              attackRows = built.rows;
              attackFlowColumns = built.flowColumns;
              mitigationColumns = built.mitigationColumns;
            }
            this.setState({ predictStats, attackCsv, attackRows, attackFlowColumns, mitigationColumns });
          }
        }
      }
    }
    
    // Online mode: append rows whenever a new prediction id is produced
    if (this.state.mode === 'online') {
      const prevLastId = prevProps.predictStatus && prevProps.predictStatus.lastPredictedId;
      const currLastId = this.props.predictStatus && this.props.predictStatus.lastPredictedId;
      if (currLastId && currLastId !== prevLastId) {
        await this.appendAttackRowsFromPredictionId(currLastId);
      }
    }
  }
  
  // Online mode: Append malicious rows for a finished prediction id
  appendAttackRowsFromPredictionId = async (predictionId) => {
    if (!predictionId) return;
    // Avoid duplicate loads
    if ((this.state.loadedPredictionIds || []).includes(predictionId)) return;
    try {
      const predictStats = await requestPredictStats(predictionId);
      const values = predictStats.trim().split('\n')[1].split(',');
      const normal = parseInt(values[0], 10) || 0;
      const malicious = parseInt(values[1], 10) || 0;
      const nextSignature = String(predictStats || '').trim();
      let attackCsv = null;
      try {
        attackCsv = await requestPredictionAttack(predictionId);
      } catch (e) {
        // ignore
      }
      let built = null;
      if (attackCsv) {
        built = buildAttackTable({
          csvString: attackCsv,
          onAction: (key, record) => this.onMitigationAction(key, record),
          buildMenu: (record, onAction) => {
            const { userRole } = this.props;
            const assistantDisabled = !userRole?.isAdmin;
            return (
              <Menu onClick={({ key }) => onAction && onAction(key, record)}>
                <Menu.Item key="explain-gpt" disabled={assistantDisabled}>
                  Ask Assistant
                  {assistantDisabled && <LockMark />}
                </Menu.Item>
                <Menu.Item key="explain-shap" disabled>Explain (XAI SHAP)</Menu.Item>
                <Menu.Item key="explain-lime" disabled>Explain (XAI LIME)</Menu.Item>
              </Menu>
            );
          }
        });
        if (built && Array.isArray(built.rows)) {
          built.rows = built.rows.map((r, idx) => ({
            ...r,
            __predictionId: predictionId,
            __rowUid: `${predictionId}-${r.key || (idx + 1)}`,
          }));
        }
        if (built && Array.isArray(built.flowColumns)) {
          built.flowColumns = built.flowColumns.filter(col => {
            const di = String(col.dataIndex || '').toLowerCase();
            const isSessionCol = (di === 'ip.session_id' || di === 'session_id' || di.endsWith('session_id'));
            const isInternal = di.startsWith('__');
            const isMalwareCol = (di.includes('malware') || di.includes('malicious')) && di !== SCORE_COLUMN;
            return !(isSessionCol || isInternal || isMalwareCol);
          });
        }
      }
      this.setState(prev => {
        const newRows = built?.rows || [];
        const nextAttackRows = newRows.length > 0 ? [...prev.attackRows, ...newRows] : prev.attackRows;
        const attackFlowColumns = (prev.attackFlowColumns && prev.attackFlowColumns.length > 0) ? prev.attackFlowColumns : (built?.flowColumns || []);
        const mitigationColumns = (prev.mitigationColumns && prev.mitigationColumns.length > 0) ? prev.mitigationColumns : (built?.mitigationColumns || []);
        const canUpdateCharts = (predictionId !== prev.lastShownPredictionId) && (nextSignature !== prev.lastStatsSignature);
        return {
          predictStats: canUpdateCharts ? predictStats : prev.predictStats,
          lastSliceStats: canUpdateCharts ? predictStats : prev.lastSliceStats,
          aggregateNormal: canUpdateCharts ? (prev.aggregateNormal + normal) : prev.aggregateNormal,
          aggregateMalicious: canUpdateCharts ? (prev.aggregateMalicious + malicious) : prev.aggregateMalicious,
          attackCsv,
          attackRows: nextAttackRows,
          attackFlowColumns,
          mitigationColumns,
          hasResultsShown: prev.hasResultsShown || (!!predictStats),
          lastShownPredictionId: canUpdateCharts ? predictionId : prev.lastShownPredictionId,
          lastStatsSignature: canUpdateCharts ? nextSignature : prev.lastStatsSignature,
          loadedPredictionIds: [...(prev.loadedPredictionIds || []), predictionId],
        };
      });
    } catch (e) {
      console.error('Failed to append rows for prediction:', predictionId, e);
    }
  }

  onMitigationAction = (key, record) => {
    // Derive common fields similar to PredictOnlinePage
    const { srcIp, dstIp, sessionId, dport, pktsRate, byteRate } = this.computeFlowDetails(record);

    if (key === 'explain-gpt') {
      const modelId = this.state.modelId;
      const predictionId = this.props.predictStatus?.lastPredictedId || '';
      const { userRole } = this.props;
      if (!modelId) return;
      this.setState({ assistantModalVisible: true, assistantLoading: true, assistantText: '' });
      requestAssistantExplainFlow({
        flowRecord: record,
        modelId,
        predictionId,
        extra: { srcIp, dstIp, sessionId, dport, pktsRate, byteRate },
        userId: userRole?.userId,
        isAdmin: userRole?.isAdmin,
      }).then((resp) => {
        this.setState({ assistantText: resp.text || '', assistantLoading: false });
      }).catch((e) => {
        this.setState({ assistantText: `Error: ${e.message || String(e)}`, assistantLoading: false });
        notify.error(e, 'AI Assistant Error');
      });
      return;
    }

    if (key === 'explain-lime' || key === 'explain-shap') {
      const modelId = this.state.modelId;
      // rows remember the prediction they come from (several predictions can be shown at once)
      const predictionId = record.__predictionId || this.props.predictStatus?.lastPredictedId || '';
      if (modelId && sessionId) {
        const qp = new URLSearchParams({ sampleId: String(sessionId) });
        if (record['meta.direction'] !== undefined && record['meta.direction'] !== '') {
          qp.set('direction', String(record['meta.direction']));  // both directions of a session are flows
        }
        // Always set predictionId or a flag to indicate this is from prediction context (not test dataset)
        if (predictionId) {
          qp.set('predictionId', predictionId);
        } else {
          // Use a flag to indicate this is from prediction flow (no ground truth available)
          qp.set('fromPrediction', 'true');
        }
        const base = key === 'explain-lime' ? '/xai/lime/' : '/xai/shap/';
        const target = `${base}${encodeURIComponent(modelId)}?${qp.toString()}`;
        goTo(target);
      }
      return;
    }
  }

  // Online mode: Poll status and process slices
  async pollStatus() {
    try {
      const res = await fetch(`${SERVER_URL}/api/online/status`);
      const status = await res.json();
      const prev = this.state.status || {};
      const hasChanged = (
        prev.running !== status.running ||
        prev.pid !== status.pid ||
        prev.lastFile !== status.lastFile ||
        prev.prevFile !== status.prevFile
      );
      if (hasChanged) {
        this.setState({ status, isCapturing: status.running, sessionDir: status.sessionDir || this.state.sessionDir });
      }
      const { isRunning, modelId, isProcessingSlice, processedFiles } = this.state;
      const filesRes = await fetch(`${SERVER_URL}/api/online/files`);
      const filesData = await filesRes.json();
      const filesAsc = Array.isArray(filesData.files) ? filesData.files : [];
      if (!isRunning && !isProcessingSlice && modelId && filesAsc.length > 0) {
        const next = filesAsc.find(f => {
          const base = String(f.file).split('/').pop();
          return processedFiles.indexOf(base) === -1 && (f.ageMs === null || f.ageMs >= 1500);
        });
        if (next) {
          const base = String(next.file).split('/').pop();
          this.setState({ lastProcessedFile: next.file, processedFiles: [...processedFiles, base], isProcessingSlice: true });
          await this.processSlice(next.file);
        }
      }
      const remaining = filesAsc.some(f => processedFiles.indexOf(String(f.file).split('/').pop()) === -1);
      if (!status.running && !remaining && this.statusTimer) {
        clearInterval(this.statusTimer);
        this.statusTimer = null;
        
        // Also clear chart refresh timer
        if (this.chartRefreshTimer) {
          clearInterval(this.chartRefreshTimer);
          this.chartRefreshTimer = null;
        }
      }
    } catch (e) {
      console.warn('Failed to poll online status:', e.message);
    }
  }

  async requestMMTOfflineByPath(filePath, outputSessionId) {
    const url = `${SERVER_URL}/api/mmt/offline`;
    const response = await fetch(url, {
      method: "POST",
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath, outputSessionId })
    });
    const data = await response.json();
    return data;
  }

  async processSlice(filePath) {
    try {
      const outputSessionId = this.state.status && this.state.status.outputSessionId ? this.state.status.outputSessionId : null;
      await this.requestMMTOfflineByPath(filePath, outputSessionId);
      const groupedReportId = outputSessionId ? `report-${outputSessionId}` : null;
      let csvList = [];
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${SERVER_URL}/api/reports/${groupedReportId || ''}`);
        const data = await res.json();
        csvList = (data && data.csvFiles) ? data.csvFiles : [];
        if (Array.isArray(csvList) && csvList.length > 0) break;
        await new Promise(r => setTimeout(r, 1000));
      }
      if (!Array.isArray(csvList) || csvList.length === 0) {
        console.error('No CSV reports found for', groupedReportId || 'latest');
        this.setState({ isProcessingSlice: false });
        return;
      }
      const sortedCsv = [...csvList].sort();
      const nextCsv = sortedCsv.find(name => this.state.processedCsvs.indexOf(name) === -1);
      if (!nextCsv) {
        this.setState({ isProcessingSlice: false });
        return;
      }
      this.setState(prev => ({ processedCsvs: [...prev.processedCsvs, nextCsv] }));
      // Queued prediction of this slice; poll its job, then append the flagged flows
      const { jobId, predictionId } = await requestPredictOfflineQueued(this.state.modelId, groupedReportId, nextCsv);
      for (let i = 0; i < 120 && !this.unmounted && this.state.mode === 'online'; i++) {
        await new Promise(r => setTimeout(r, 1500));
        let job;
        try {
          job = await requestPredictJobStatus(jobId);
        } catch (err) {
          continue; // transient error
        }
        if (job.status === 'completed') {
          await this.appendAttackRowsFromPredictionId(predictionId);
          break;
        }
        if (job.status === 'failed') {
          console.error(`Prediction of ${nextCsv} failed:`, job.failedReason);
          break;
        }
      }
    } catch (e) {
      console.error('processSlice error:', e);
    } finally {
      this.setState({ isProcessingSlice: false });
    }
  }

  async handleButtonStart() {
    const { modelId, interface: iface, windowSec, totalDurationSec } = this.state;
    
    // Security check: Prevent online predictions for non-admin users
    if (!this.props.canPerformOnlineActions) {
      message.error('Administrator privileges required for online predictions');
      this.setState({ mode: 'offline' });
      return;
    }
    
    if (!modelId || !iface) return;
    try {
      const payload = { iface, windowSec };
      if (totalDurationSec !== null && totalDurationSec !== undefined) {
        payload.totalDurationSec = totalDurationSec;
      }
      const res = await fetch(`${SERVER_URL}/api/online/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      message.success(`Started capture on ${iface} (pid ${data.pid})`);
      this.setState({ isCapturing: true, status: data, sessionDir: data.sessionDir, lastProcessedFile: null, processedFiles: [], processedCsvs: [], predictStats: null, aggregateNormal: 0, aggregateMalicious: 0, lastSliceStats: null, attackCsv: null, attackRows: [], attackFlowColumns: [], mitigationColumns: [], hasResultsShown: false, lastShownPredictionId: null });
      if (this.statusTimer) clearInterval(this.statusTimer);
      this.statusTimer = setInterval(this.pollStatus, 2000);
      
      // Start chart refresh timer for online mode (force re-render every 5 seconds)
      if (this.chartRefreshTimer) clearInterval(this.chartRefreshTimer);
      this.chartRefreshTimer = setInterval(() => {
        // Force component update to refresh charts
        this.forceUpdate();
      }, 5000);
    } catch (e) {
      message.error(`Failed to start capture: ${e.message}`);
    }
  }

  async handleButtonStop() {
    try {
      const res = await fetch(`${SERVER_URL}/api/online/stop`, { method: 'POST' });
      const data = await res.json();
      
      // Stop all timers immediately
      if (this.predictTimer) {
        clearInterval(this.predictTimer);
        this.predictTimer = null;
      }
      if (this.intervalId) {
        clearInterval(this.intervalId);
        this.intervalId = null;
      }
      if (this.chartRefreshTimer) {
        clearInterval(this.chartRefreshTimer);
        this.chartRefreshTimer = null;
      }
      
      this.setState({ 
        isCapturing: false, 
        isRunning: false,
        status: { ...(this.state.status || {}), running: false }, 
        hasResultsShown: true 
      });
      
      // Keep status timer only to finish remaining files, then it will auto-stop
      if (!this.statusTimer) {
        this.statusTimer = setInterval(this.pollStatus, 2000);
      }
      this.pollStatus();
      message.success('Stopped capture. Processing remaining files...');
    } catch (e) {
      message.error(`Failed to stop capture: ${e.message}`);
    }
  }

  _relPath(path, base) {
    if (!path) return '-';
    const p = String(path);
    const b = base ? String(base) : null;
    if (b && p.startsWith(b)) return p.slice(b.length).replace(/^\//, '') || '.';
    const idx = p.indexOf('/src/');
    if (idx >= 0) return p.slice(idx + 1);
    const parts = p.split('/').filter(Boolean);
    if (parts.length <= 4) return parts.join('/');
    return '…/' + parts.slice(parts.length - 4).join('/');
  }

  render() {
    return (
      <PageLayout pageTitle="Anomaly Prediction" pageSubTitle="Offline and online prediction using models">
        {this.renderConfiguration()}
        {this.renderResults()}
      </PageLayout>
    );
  }
}

Object.assign(PredictPage.prototype, configurationSection, resultsSection);

const mapPropsToStates = ({ models, mmtStatus, reports, predictStatus }) => ({
  models, mmtStatus, reports, predictStatus,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchBuildConfigModel: (modelId) => dispatch(requestBuildConfigModel(modelId)),
  fetchMMTStatus: () => dispatch(requestMMTStatus()),
  fetchAllReports: () => dispatch(requestAllReports()),
  fetchPredict: (modelId, reportId, reportFileName) =>
    dispatch(requestPredict({modelId, reportId, reportFileName})),
  fetchPredictStatus: () => dispatch(requestPredictStatus()),
  fetchRunLime: (modelId, sampleId, numberFeatures) =>
    dispatch(requestRunLime({ modelId, sampleId, numberFeatures })),
});

// Wrap with role check
const PredictPageWithRole = (props) => {
  const userRole = useUserRole();
  return <PredictPage {...props} userRole={userRole} canPerformOnlineActions={userRole.canPerformOnlineActions} isSignedIn={userRole.isSignedIn} isAuthLoaded={userRole.isLoaded} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(PredictPageWithRole);