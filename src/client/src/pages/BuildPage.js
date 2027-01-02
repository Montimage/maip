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
import { watchJob, waitForAnalysis, isAbort, QUEUES } from '../utils/jobs';
import { rememberJob, recallJob, forgetJob } from '../utils/modelLifecycle';

const BUILD_JOB = 'build';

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

  /** The build started here before a navigation or a reload, if it is still queued or running. */
  async resumeBuild() {
    const mine = recallJob(BUILD_JOB);
    if (!mine || !mine.jobId || !mine.buildId) return;
    this.setState({ isRunning: true, buildId: mine.buildId, step: 'Training the model' });
    try {
      await this.waitForBuild(mine);
    } catch (error) {
      if (isAbort(error)) return;
      forgetJob(BUILD_JOB);
      this.setState({ isRunning: false, step: null });
      if (error.status === 'not-found') return; // finished long ago
      notify.error(error.message || 'The build failed', 'Build failed');
    }
  }

  /** Starts an MMT analysis of an uploaded pcap and waits for its report. */
  async analysePcap(pcapFile, label) {
    this.setState({ step: `Analysing the ${label} pcap` });
    const started = await requestMMTOffline(pcapFile);
    return waitForAnalysis(started, {
      signal: this.abort.signal,
      onProgress: (p) => this.setState({ step: `Analysing the ${label} pcap (${p}%)` }),
    });
  }

  /**
   * Follows the build job { buildId, jobId } on the model-training queue until the model is
   * written (the queue runs one build at a time: it may wait for others first). Rejects when the
   * build failed.
   */
  async waitForBuild({ buildId, jobId }) {
    await watchJob(QUEUES.training, jobId, {
      signal: this.abort.signal,
      onProgress: (s) => {
        if (!s) return;
        let step = 'Training the model';
        if (s.status === 'waiting' || s.status === 'delayed') step = s.position ? `Waiting for ${s.position} other build(s)` : 'Waiting in the queue';
        else if (Number(s.progress) > 0) step = `Training the model (${Math.round(Number(s.progress))}%)`;
        this.setState({ step });
      },
    });
    forgetJob(BUILD_JOB);
    const modelId = `${buildId}.h5`;
    this.setState({ isRunning: false, step: null, attackDataset: null, normalDataset: null });
    notify.success('Success', `The model ${modelId} was built successfully!`);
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
      if (!started || !started.buildId || !started.jobId) throw new Error('The server did not return a build job');
      const job = { buildId: started.buildId, jobId: started.jobId };
      rememberJob(BUILD_JOB, job);
      this.setState({ buildId: started.buildId });
      notify.info('Build queued', `Building the model ${started.buildId}.h5 ...`);
      await this.waitForBuild(job);
    } catch (error) {
      if (isAbort(error)) return; // left the page: the build goes on and is resumed on return
      if (error.status) forgetJob(BUILD_JOB); // the job failed: do not resume it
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
