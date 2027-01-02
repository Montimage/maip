import React, { Component } from 'react';
import { useNavigate } from 'react-router-dom';
import PageLayout from '../components/PageLayout';
import { connect } from "react-redux";
import { Row, Col, Tooltip, Upload, Button, Form, Select, Typography } from 'antd';
import { UploadOutlined, RocketOutlined } from "@ant-design/icons";
import { useUserRole } from '../hooks/useUserRole';
import { GatedButton, Panel, SectionTitle, StatTiles, StatusTag } from '../components/ui';
import TrainingParams, { DEFAULT_TRAINING_PARAMETERS } from '../components/TrainingParams';
import notify from '../utils/notify';
import { requestAllReports } from "../actions";
import { requestBuildModel, requestMMTOffline } from "../api";
import { FORM_LAYOUT } from "../constants";
import { pcapCustomRequest, validatePcapFile } from '../utils/pcap';
import { pollUntil, waitForMMTRun, isAbort } from '../utils/jobs';
import { fetchBuildStatus, fetchModelIds, rememberJob, recallJob, forgetJob } from '../utils/modelLifecycle';

const BUILD_JOB = 'build';
// Builds of the bundled datasets take minutes; large captures can take much longer
const BUILD_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/* The diagram is black line art on a transparent background: keep it on white so it reads in dark mode */
const BUILD_HELP = (
  <>
    <Typography.Paragraph>
      MMT extracts a numeric feature vector from each flow of the malicious and normal datasets. Two stacked
      autoencoders (SAE), one per class, learn compact representations that a 1D CNN then classifies as normal or malicious.
    </Typography.Paragraph>
    <img src="../../img/architecture.png" alt="Model training architecture" style={{ width: '100%', maxWidth: 440, display: 'block', margin: '0 auto', background: '#fff', padding: 8, borderRadius: 8 }} />
  </>
);

class BuildPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      attackDataset: null,
      attackPcapFile: null,
      normalDataset: null,
      normalPcapFile: null,
      training_ratio: 0.7,
      training_parameters: { ...DEFAULT_TRAINING_PARAMETERS },
      isRunning: false,
      buildId: null, // id of the build this page started (or resumed)
      step: null, // what the build is doing, for the status tile
    };
    this.handleButtonBuild = this.handleButtonBuild.bind(this);
  }

  componentDidMount() {
    this.abort = new AbortController();
    this.props.fetchAllReports();
    this.resumeBuild();
  }

  componentWillUnmount() {
    this.abort.abort();
  }

  /** A build still running on the server (started here before a navigation, or by someone else). */
  async resumeBuild() {
    try {
      const status = await fetchBuildStatus({ signal: this.abort.signal });
      if (!status.isRunning) {
        forgetJob(BUILD_JOB);
        return;
      }
      const mine = recallJob(BUILD_JOB);
      const ours = !!mine && mine.buildId === status.lastBuildId;
      this.setState({ isRunning: true, buildId: status.lastBuildId, step: ours ? 'Training the model' : 'Another build is running' });
      await this.waitForBuild(status.lastBuildId, { notifyResult: ours });
    } catch (error) {
      if (isAbort(error)) return;
      console.error('Could not get the build status:', error);
      this.setState({ isRunning: false, step: null });
    }
  }

  /** Starts an MMT analysis of an uploaded pcap and waits for its report. */
  async analysePcap(pcapFile, label) {
    this.setState({ step: `Analysing the ${label} pcap` });
    const started = await requestMMTOffline(pcapFile);
    if (!started || !started.sessionId) {
      throw new Error((started && started.error) || `Could not start the analysis of the ${label} pcap`);
    }
    await waitForMMTRun(started.sessionId, { signal: this.abort.signal });
    return `report-${started.sessionId}`;
  }

  /**
   * Waits until the build `buildId` is finished: GET /api/build reports another build, or no
   * running one. The server keeps one status for everybody, so the result is checked on the
   * models list when another build has started since.
   */
  async waitForBuild(buildId, { notifyResult = true } = {}) {
    const { signal } = this.abort;
    const status = await pollUntil(async () => {
      const s = await fetchBuildStatus({ signal }).catch((e) => { if (isAbort(e)) throw e; return null; });
      return s && (!s.isRunning || s.lastBuildId !== buildId) ? s : null;
    }, { intervalMs: 2000, maxIntervalMs: 10000, timeoutMs: BUILD_TIMEOUT_MS, signal });
    forgetJob(BUILD_JOB);
    this.setState({ isRunning: false, step: null });
    if (!notifyResult) return;
    if (status.lastBuildId === buildId && status.lastError) {
      notify.error(new Error(status.lastError), 'Build failed');
      return;
    }
    const modelId = `${buildId}.h5`;
    const models = await fetchModelIds({ signal });
    if (!models.includes(modelId)) {
      notify.error(`The build ${buildId} finished without a model: see the server logs`, 'Build failed');
      return;
    }
    notify.success('Success', `The model ${modelId} was built successfully!`);
    this.setState({ attackDataset: null, normalDataset: null });
    if (this.props.navigate) this.props.navigate('/models');
  }

  async handleButtonBuild() {
    const {
      attackDataset,
      normalDataset,
      attackPcapFile,
      normalPcapFile,
      training_ratio,
      training_parameters,
      isRunning,
    } = this.state;
    if (isRunning) return;
    // Disable the button and show the spinner at once; every way out below resets it
    this.setState({ isRunning: true, step: 'Starting' });
    try {
      let datasets = null;
      if (attackDataset && normalDataset) {
        datasets = [
          { datasetId: attackDataset, isAttack: true },
          { datasetId: normalDataset, isAttack: false },
        ];
      } else if (attackPcapFile && normalPcapFile) {
        const attackReport = await this.analysePcap(attackPcapFile, 'malicious');
        this.setState({ attackDataset: attackReport });
        const normalReport = await this.analysePcap(normalPcapFile, 'normal');
        this.setState({ normalDataset: normalReport });
        datasets = [
          { datasetId: attackReport, isAttack: true },
          { datasetId: normalReport, isAttack: false },
        ];
      }
      if (!datasets) {
        notify.error('Select a malicious and a normal dataset, or upload a pcap of each', 'Missing datasets');
        this.setState({ isRunning: false, step: null });
        return;
      }

      this.setState({ step: 'Training the model' });
      const started = await requestBuildModel(datasets, training_ratio, training_parameters);
      const buildId = started && started.lastBuildId;
      if (!buildId) throw new Error('The server did not return a build id');
      rememberJob(BUILD_JOB, { buildId });
      this.setState({ buildId });
      notify.info('Build started', `Building the model ${buildId}.h5 ...`);
      await this.waitForBuild(buildId);
    } catch (error) {
      if (isAbort(error)) return; // left the page: the build goes on and is resumed on return
      console.error('Error during model building:', error);
      notify.error(error.message || 'An error occurred while building the model.', 'Build Failed');
      this.setState({ isRunning: false, step: null });
    }
  }

  handleUploadPcap = async (info, typePcap) => {
    const { status, response } = info.file;

    if (status === 'done') {
      const pcapTypeToFileState = {
        'attack': 'attackPcapFile',
        'normal': 'normalPcapFile'
      };

      if (pcapTypeToFileState[typePcap]) {
        // Use the filename returned by the server (e.g., { pcapFile: 'file.pcap' })
        const uploadedPcapName = (response && response.pcapFile) || (info.file.response && info.file.response.pcapFile) || null;
        this.setState({ [pcapTypeToFileState[typePcap]]: uploadedPcapName });
      } else {
        console.error('Type of pcap file is invalid');
      }
    } else if (status === 'error') {
      notify.error(info.file.error, 'Upload Failed');
    }
  };

  render() {
    const { reports } = this.props;
    const { isRunning } = this.state;

    const reportsOptions = reports ? reports.map(report => ({
      value: report,
      label: report,
    })) : [];


    const isReady = !!((this.state.attackDataset && this.state.normalDataset) || (this.state.attackPcapFile && this.state.normalPcapFile));

    return (
      <PageLayout pageTitle="Build Models" pageSubTitle="Build a new AI model for anomaly detection" pageHelp={BUILD_HELP}>
        
        <div>
        
        <SectionTitle>Configuration</SectionTitle>
        
        <Row gutter={16}>
        <Col xs={24} lg={12}>
        <Panel title="Dataset Selection" description="Select datasets or upload PCAP files for malicious and normal traffic">
        <Form {...FORM_LAYOUT} name="control-hooks" style={{ maxWidth: 700 }} className="bold-labels">
          <Form.Item
            label={<strong>Malicious Dataset</strong>}
            required
            name="attackDataset"
          >
            <Tooltip title="Select MMT's analyzing reports of malicious traffic.">
              <Select
                data-testid="build-malicious-dataset"
                aria-label="Malicious dataset"
                placeholder="Select malicious MMT reports ..."
                value={this.state.attackDataset}
                showSearch allowClear
                onChange={v => this.setState({ attackDataset: v })}
                options={reportsOptions}
                disabled={this.state.attackPcapFile !== null}
              />
            </Tooltip>
            <Upload
              beforeUpload={validatePcapFile}
              onChange={(info) => this.handleUploadPcap(info, "attack")}
              customRequest={pcapCustomRequest}
              onRemove={() => {
                this.setState({ attackPcapFile: null });
              }}
            >
              <Button icon={<UploadOutlined />} style={{ marginTop: '5px' }} disabled={!!this.state.attackDataset}>
                Upload pcaps only
              </Button>
            </Upload>
          </Form.Item>

          <Form.Item label={<strong>Normal Dataset</strong>} name="normalDataset" required
          >
            <Tooltip title="Select MMT's analyzing reports of normal traffic.">
              <Select
                data-testid="build-normal-dataset"
                aria-label="Normal dataset"
                placeholder="Select normal MMT reports ..."
                value={this.state.normalDataset}
                showSearch allowClear
                onChange={v => this.setState({ normalDataset: v })}
                options={reportsOptions}
                disabled={this.state.normalPcapFile !== null}
              />
            </Tooltip>
            <Upload
              beforeUpload={validatePcapFile}
              onChange={(info) => this.handleUploadPcap(info, "normal")}
              customRequest={pcapCustomRequest}
              onRemove={() => {
                this.setState({ normalPcapFile: null });
              }}
            >
              <Button icon={<UploadOutlined />} style={{ marginTop: '5px' }} disabled={!!this.state.normalDataset}>
                Upload pcaps only
              </Button>
            </Upload>
          </Form.Item>
        </Form>
        </Panel>
        
        </Col>

        <Col xs={24} lg={12}>
          <TrainingParams
            trainingRatio={this.state.training_ratio}
            onTrainingRatioChange={(v) => this.setState({ training_ratio: v })}
            params={this.state.training_parameters}
            onParamChange={(key, v) => this.setState((s) => ({ training_parameters: { ...s.training_parameters, [key]: v } }))}
            disabled={isRunning}
            actions={
              <GatedButton
                need="admin"
                data-testid="build-button"
                type="primary"
                icon={<RocketOutlined />}
                loading={isRunning}
                disabled={isRunning || !isReady}
                onClick={this.handleButtonBuild}
              >
                Build Model
              </GatedButton>
            }
          />
        </Col>
        </Row>

        <SectionTitle>Build Status</SectionTitle>
        
        <StatTiles testId="build-status" items={[
          { label: 'Status', testId: 'build-status-tile', value: <StatusTag status={isRunning ? 'running' : (isReady ? 'ready' : 'waiting')}>{isRunning ? (this.state.step || 'Building') : undefined}</StatusTag> },
          { label: 'Model', value: this.state.buildId ? `${this.state.buildId}.h5` : '-' },
          { label: 'Malicious Dataset', value: this.state.attackDataset || this.state.attackPcapFile || 'Not selected' },
          { label: 'Normal Dataset', value: this.state.normalDataset || this.state.normalPcapFile || 'Not selected' },
        ]} />
        </div>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ reports }) => ({
  reports,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllReports: () => dispatch(requestAllReports()),
});

// React Router v6: inject navigate into class component via HOC
function withNavigation(ComponentWithNav) {
  return function WrappedComponent(props) {
    const navigate = useNavigate();
    return <ComponentWithNav {...props} navigate={navigate} />;
  };
}

// Wrap with role check
const BuildPageWithRole = (props) => {
  const userRole = useUserRole();
  return <BuildPage {...props} isAdmin={userRole.isAdmin} isSignedIn={userRole.isSignedIn} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(withNavigation(BuildPageWithRole));
