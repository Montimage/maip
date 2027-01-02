import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { message, Menu } from 'antd';
import { LockMark, lockedLabel } from '../components/ui';
import { connect } from "react-redux";
import { useUserRole } from '../hooks/useUserRole';
import notify from '../utils/notify';
import { SERVER_URL } from "../constants";
import { requestAllReports, requestAllModels } from "../actions";
import { apiError, requestAssistantExplainFlow, requestPredictOfflineQueued } from "../api";
import { getLastPath, isModelIdInPath } from "../utils";
import { isAbort, QUEUES, watchJob } from "../utils/jobs";
import { goTo } from "../utils/navigation";
import { analyzeTraffic, loadPredictionResults, reportCsvFiles } from "./predict/api";
import { computeFlowDetails, getCachedReport, parseStats, setCachedReport } from "./predict/helpers";
import * as configurationSection from "./predict/configuration";
import * as resultsSection from "./predict/results";

const abortError = () => {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
};
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(abortError());
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
  return null;
});
const baseName = (file) => String(file).split('/').pop();

// Results shown by the page, cleared before a new prediction / capture
const NO_RESULTS = {
  predictStats: null,
  attackRows: [],
  attackFlowColumns: [],
  mitigationColumns: [],
  attackPagination: { current: 1, pageSize: 10 },
  aggregateNormal: 0,
  aggregateMalicious: 0,
  lastSliceStats: null,
  hasResultsShown: false,
};

/**
 * Anomaly prediction: offline (a PCAP is analysed by MMT, then its flows are classified by a
 * queued prediction job) or online (admins: the server captures an interface in slices; each
 * slice is analysed and classified in turn, and the results add up).
 * Rendering: predict/configuration.js and predict/results.js (methods of this class).
 */
class PredictPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      mode: 'offline', // 'offline' or 'online'

      // Offline mode
      modelId: null,
      testingPcapFile: null,
      testingDataset: null, // report id of the PCAP's analysis
      pcapFiles: [],
      wasUploaded: false,
      isRunning: false, // analysis or prediction in progress
      progress: null,
      currentJobId: null,
      currentPredictionId: null, // prediction whose results are shown (offline)

      // Online mode
      interface: null,
      interfacesOptions: [],
      windowSec: 10,
      totalDurationSec: null,
      isCapturing: false,
      status: null,
      isProcessingSlice: false,

      ...NO_RESULTS,

      assistantModalVisible: false,
      assistantText: '',
      assistantLoading: false,
    };
    this.processedFiles = new Set(); // online capture slices already handled
    this.loadedPredictionIds = new Set(); // online predictions already added to the totals
  }

  /** True on /predict/<modelId>; read on each call since pages are reached without reloads */
  isModelIdPresent = () => isModelIdInPath('predict');

  currentModelId = () => (this.isModelIdPresent() ? getLastPath() : this.state.modelId);

  componentDidMount() {
    if (this.isModelIdPresent()) this.setState({ modelId: getLastPath() });
    this.props.fetchAllReports();
    this.props.fetchAllModels();
    // Listing the server's interfaces is admin-only (live capture)
    if (this.props.canPerformOnlineActions) this.enableOnline();
    // Load PCAP files only after auth is loaded so x-user-id is sent
    if (this.props.isAuthLoaded) this.fetchPcapFiles();
    this.applyPendingPcap();
  }

  componentDidUpdate(prevProps) {
    if (!prevProps.isAuthLoaded && this.props.isAuthLoaded) this.fetchPcapFiles();
    if (!prevProps.canPerformOnlineActions && this.props.canPerformOnlineActions) this.enableOnline();
  }

  componentWillUnmount() {
    this.unmounted = true;
    if (this.offlineAbort) this.offlineAbort.abort();
    if (this.onlineAbort) this.onlineAbort.abort();
  }

  /** From Feature Extraction: a PCAP (and its report) to predict on, without analysing it again. */
  applyPendingPcap() {
    let pending = null;
    let pendingReportId = null;
    try {
      pending = localStorage.getItem('pendingPredictOfflinePcap');
      pendingReportId = localStorage.getItem('pendingPredictOfflineReportId');
      localStorage.removeItem('pendingPredictOfflinePcap');
      localStorage.removeItem('pendingPredictOfflineReportId');
    } catch (e) {
      return; // storage disabled
    }
    if (!pending) return;
    if (pendingReportId) setCachedReport(pending, pendingReportId);
    const reportId = pendingReportId || getCachedReport(pending);
    this.setState({ mode: 'offline', testingPcapFile: pending, testingDataset: reportId || null, ...NO_RESULTS }, () => {
      if (!reportId) this.runOffline(async (signal) => { await this.startAnalysisForPcap(pending, signal); });
    });
  }

  /** Admins: load the interfaces, and open online mode for ?mode=online (old /predict/online links) */
  enableOnline() {
    this.fetchInterfacesAndSetOptions();
    if (new URLSearchParams(window.location.search).get('mode') === 'online') this.setState({ mode: 'online' });
  }

  async fetchInterfacesAndSetOptions() {
    let interfacesOptions = [];
    try {
      const response = await fetch(`${SERVER_URL}/api/predict/interfaces`);
      if (!response.ok) throw await apiError(response);
      const data = await response.json();
      interfacesOptions = (Array.isArray(data.interfaces) ? data.interfaces : []).map((i) => ({
        label: i, value: String(i).split(/\s*-\s*/)[0],
      }));
    } catch (error) {
      console.error('Failed to list the interfaces:', error);
    }
    if (!this.unmounted) this.setState({ interfacesOptions });
  }

  async fetchPcapFiles() {
    try {
      const res = await fetch(`${SERVER_URL}/api/pcaps`);
      if (!res.ok) return;
      const data = await res.json();
      if (!this.unmounted) this.setState({ pcapFiles: Array.isArray(data.pcaps) ? data.pcaps : [] });
    } catch (e) {
      // ignore
    }
  }

  /** Analyse a PCAP with MMT; sets and caches its report id. Throws on failure. */
  startAnalysisForPcap = async (pcapName, signal) => {
    const reportId = await analyzeTraffic({ fileName: pcapName }, { signal });
    setCachedReport(pcapName, reportId);
    if (!signal.aborted) this.setState({ testingDataset: reportId });
    if (this.props.fetchAllReports) this.props.fetchAllReports();
    notify.success('Report ready', `Generated ${reportId} for ${pcapName}`);
    return reportId;
  }

  /** Run an offline task (analysis, prediction) with the Predict button loading; one at a time. */
  async runOffline(task) {
    if (this.offlineAbort) this.offlineAbort.abort();
    const controller = new AbortController();
    this.offlineAbort = controller;
    this.setState({ isRunning: true, progress: null });
    try {
      await task(controller.signal);
    } catch (e) {
      if (isAbort(e) || controller.signal.aborted) return;
      console.error('Prediction failed:', e);
      notify.error(e, 'Prediction failed');
    } finally {
      if (!controller.signal.aborted) this.setState({ isRunning: false, progress: null });
      if (this.offlineAbort === controller) this.offlineAbort = null;
    }
  }

  /** CSV reports of the PCAP to predict on (analyses it when it has no usable report). */
  async datasetCsvs(pcap, signal) {
    let reportId = this.state.testingDataset || getCachedReport(pcap);
    let csvs = [];
    if (reportId) {
      try {
        csvs = await reportCsvFiles(reportId);
      } catch (e) {
        csvs = []; // report deleted since it was cached
      }
    }
    if (csvs.length === 0) {
      if (!pcap) throw new Error('Testing dataset is not valid');
      setCachedReport(pcap, null);
      reportId = await this.startAnalysisForPcap(pcap, signal);
      csvs = await reportCsvFiles(reportId);
      if (csvs.length === 0) throw new Error(`The analysis of ${pcap} produced no flows report`);
    }
    if (!signal.aborted) this.setState({ testingDataset: reportId });
    return { reportId, csv: csvs[0] };
  }

  handlePredictOffline = () => {
    const { testingPcapFile, isRunning } = this.state;
    const modelId = this.currentModelId();
    if (isRunning || !modelId) return;
    this.setState({ ...NO_RESULTS, currentJobId: null, currentPredictionId: null });
    this.runOffline(async (signal) => {
      const { reportId, csv } = await this.datasetCsvs(testingPcapFile, signal);
      const { jobId, predictionId } = await requestPredictOfflineQueued(modelId, reportId, csv);
      this.setState({ currentJobId: jobId, currentPredictionId: predictionId });
      notify.success('Prediction Job Queued', 'Prediction has been queued successfully.');
      await watchJob(QUEUES.prediction, jobId, {
        signal,
        onProgress: (s) => { if (!signal.aborted && typeof s.progress === 'number') this.setState({ progress: s.progress }); },
      });
      const results = await this.loadPredictionResults(predictionId, signal);
      if (signal.aborted) return;
      this.setState({
        predictStats: results.predictStats,
        attackRows: results.rows,
        attackFlowColumns: results.flowColumns,
        mitigationColumns: results.mitigationColumns,
      });
      notify.success('Success', 'Prediction completed successfully!');
    });
  }

  /** Statistics and flagged flows of a finished prediction, with this page's row actions. */
  loadPredictionResults(predictionId, signal) {
    return loadPredictionResults(predictionId, {
      signal,
      onAction: (key, record) => this.onMitigationAction(key, record),
      buildMenu: this.buildFlowMenu,
    });
  }

  buildFlowMenu = (record, onAction) => {
    const { userRole } = this.props;
    const assistantDisabled = !userRole?.isAdmin;
    const signedOut = !userRole?.isSignedIn;
    // explanations read the flow from its saved prediction
    const xaiDisabled = signedOut || !record.__predictionId;
    return (
      <Menu onClick={({ key }) => onAction && onAction(key, record)}>
        <Menu.Item key="explain-gpt" disabled={assistantDisabled} data-testid="alert-action-assistant">
          Ask Assistant
          {assistantDisabled && <LockMark />}
        </Menu.Item>
        <Menu.Item key="explain-shap" disabled={xaiDisabled} data-testid="alert-action-shap">
          {lockedLabel('Explain (XAI SHAP)', signedOut)}
        </Menu.Item>
        <Menu.Item key="explain-lime" disabled={xaiDisabled} data-testid="alert-action-lime">
          {lockedLabel('Explain (XAI LIME)', signedOut)}
        </Menu.Item>
      </Menu>
    );
  }

  onMitigationAction = (key, record) => {
    const { srcIp, dstIp, sessionId, dport, pktsRate, byteRate } = computeFlowDetails(record);
    const modelId = this.currentModelId();
    // rows remember the prediction they come from (online mode shows several at once)
    const predictionId = record.__predictionId || this.state.currentPredictionId || '';

    if (key === 'explain-gpt') {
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
        if (!this.unmounted) this.setState({ assistantText: resp.text || '', assistantLoading: false });
      }).catch((e) => {
        if (!this.unmounted) this.setState({ assistantText: `Error: ${e.message || String(e)}`, assistantLoading: false });
        notify.error(e, 'AI Assistant Error');
      });
      return;
    }

    if (key === 'explain-lime' || key === 'explain-shap') {
      if (!modelId || !sessionId) {
        notify.warning('Cannot explain this flow', 'The flow has no session id');
        return;
      }
      const qp = new URLSearchParams({ sampleId: String(sessionId) });
      if (record['meta.direction'] !== undefined && record['meta.direction'] !== '') {
        qp.set('direction', String(record['meta.direction'])); // both directions of a session are flows
      }
      if (predictionId) qp.set('predictionId', predictionId);
      else qp.set('fromPrediction', 'true'); // flow without a saved prediction (cannot be explained)
      const base = key === 'explain-lime' ? '/xai/lime/' : '/xai/shap/';
      goTo(`${base}${encodeURIComponent(modelId)}?${qp.toString()}`);
    }
  }

  // ---- Online mode ----

  /** Follow the capture: analyse and predict each finished slice, one at a time, until it stops. */
  startOnlineLoop() {
    if (this.onlineAbort) this.onlineAbort.abort();
    const controller = new AbortController();
    this.onlineAbort = controller;
    this.onlineLoop(controller.signal).catch((e) => {
      if (!isAbort(e)) console.error('Online prediction stopped:', e);
    }).finally(() => {
      if (this.onlineAbort === controller) this.onlineAbort = null;
      if (!controller.signal.aborted) this.setState({ isProcessingSlice: false });
    });
  }

  async onlineLoop(signal) {
    for (;;) {
      let status;
      let files;
      try {
        const [statusRes, filesRes] = await Promise.all([
          fetch(`${SERVER_URL}/api/online/status`, { signal }),
          fetch(`${SERVER_URL}/api/online/files`, { signal }),
        ]);
        if (!statusRes.ok) throw await apiError(statusRes);
        if (!filesRes.ok) throw await apiError(filesRes);
        status = await statusRes.json();
        const filesData = await filesRes.json();
        files = Array.isArray(filesData.files) ? filesData.files : [];
      } catch (e) {
        if (isAbort(e) || signal.aborted) throw e;
        console.warn('Failed to poll online status:', e.message);
        await sleep(5000, signal);
        continue;
      }
      const prev = this.state.status || {};
      if (prev.running !== status.running || prev.lastFile !== status.lastFile || prev.pid !== status.pid) {
        this.setState({ status, isCapturing: !!status.running });
      }
      const pending = files.filter((f) => !this.processedFiles.has(baseName(f.file)));
      // a slice still being written is younger than 1.5 s
      const next = pending.find((f) => f.ageMs === null || f.ageMs === undefined || f.ageMs >= 1500);
      if (next) {
        this.processedFiles.add(baseName(next.file));
        this.setState({ isProcessingSlice: true });
        await this.processSlice(next.file, status.outputSessionId || null, signal);
        if (!signal.aborted) this.setState({ isProcessingSlice: false });
        continue;
      }
      if (!status.running && pending.length === 0) return;
      await sleep(2000, signal);
    }
  }

  /** Analyse one capture slice, predict its flows (queued job) and add the results. */
  async processSlice(filePath, outputSessionId, signal) {
    const slice = baseName(filePath);
    try {
      const reportId = await analyzeTraffic(outputSessionId ? { filePath, outputSessionId } : { filePath }, { signal });
      // slices of a capture share one report: take the CSV of this slice (MMT names it <ts>_<n>_<pcap>.csv)
      const csvs = await reportCsvFiles(reportId);
      const csv = csvs.find((n) => n === `${slice}.csv` || n.endsWith(`_${slice}.csv`)) || (outputSessionId ? null : csvs[0]);
      if (!csv) {
        console.warn(`No flows report for slice ${slice} in ${reportId}`);
        return;
      }
      const { jobId, predictionId } = await requestPredictOfflineQueued(this.state.modelId, reportId, csv);
      await watchJob(QUEUES.prediction, jobId, { signal });
      await this.appendSlice(predictionId, signal);
    } catch (e) {
      if (isAbort(e) || signal.aborted) throw e;
      console.error(`Prediction of slice ${slice} failed:`, e);
    }
  }

  /** Add a slice's prediction to the totals and its flagged flows to the table (once per prediction). */
  async appendSlice(predictionId, signal) {
    if (!predictionId || this.loadedPredictionIds.has(predictionId)) return;
    this.loadedPredictionIds.add(predictionId);
    const results = await this.loadPredictionResults(predictionId, signal);
    if (signal.aborted) return;
    const { normal, malicious } = parseStats(results.predictStats);
    this.setState((prev) => ({
      predictStats: results.predictStats,
      lastSliceStats: results.predictStats,
      aggregateNormal: prev.aggregateNormal + normal,
      aggregateMalicious: prev.aggregateMalicious + malicious,
      attackRows: results.rows.length > 0 ? [...prev.attackRows, ...results.rows] : prev.attackRows,
      attackFlowColumns: prev.attackFlowColumns.length > 0 ? prev.attackFlowColumns : results.flowColumns,
      mitigationColumns: prev.mitigationColumns.length > 0 ? prev.mitigationColumns : results.mitigationColumns,
      hasResultsShown: true,
    }));
  }

  handleButtonStart = async () => {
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
      if (totalDurationSec !== null && totalDurationSec !== undefined) payload.totalDurationSec = totalDurationSec;
      const res = await fetch(`${SERVER_URL}/api/online/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw await apiError(res);
      const data = await res.json();
      message.success(`Started capture on ${iface} (pid ${data.pid})`);
      this.processedFiles = new Set();
      this.loadedPredictionIds = new Set();
      this.setState({ isCapturing: true, status: data, ...NO_RESULTS });
      this.startOnlineLoop();
    } catch (e) {
      message.error(`Failed to start capture: ${e.message}`);
    }
  }

  handleButtonStop = async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/online/stop`, { method: 'POST' });
      if (!res.ok) throw await apiError(res);
      this.setState((prev) => ({
        isCapturing: false,
        status: { ...(prev.status || {}), running: false },
        hasResultsShown: true,
      }));
      // the loop finishes the remaining slices, then ends
      if (!this.onlineAbort) this.startOnlineLoop();
      message.success('Stopped capture. Processing remaining files...');
    } catch (e) {
      message.error(`Failed to stop capture: ${e.message}`);
    }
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

const mapPropsToStates = ({ models, reports }) => ({ models, reports });

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchAllReports: () => dispatch(requestAllReports()),
});

// Wrap with role check
const PredictPageWithRole = (props) => {
  const userRole = useUserRole();
  return <PredictPage {...props} userRole={userRole} canPerformOnlineActions={userRole.canPerformOnlineActions} isSignedIn={userRole.isSignedIn} isAuthLoaded={userRole.isLoaded} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(PredictPageWithRole);
