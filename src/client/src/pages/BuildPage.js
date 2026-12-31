import React, { Component } from 'react';
import { useNavigate } from 'react-router-dom';
import PageLayout from '../components/PageLayout';
import { connect } from "react-redux";
import { Row, Col, Tooltip, Upload, Button, Form, Select, Typography } from 'antd';
import { UploadOutlined, RocketOutlined, LockOutlined } from "@ant-design/icons";
import { useUserRole } from '../hooks/useUserRole';
import { Panel, SectionTitle, StatTiles, StatusTag } from '../components/ui';
import TrainingParams from '../components/TrainingParams';
import { colors } from '../theme';
import notify from '../utils/notify';
import { requestMMTStatus, requestBuildModel, requestBuildStatus, requestAllReports } from "../actions";
import { FORM_LAYOUT, SERVER_URL } from "../constants";
import { pcapCustomRequest, validatePcapFile } from '../utils/pcap';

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
      featureList: "Raw Features",
      training_ratio: 0.7,
      training_parameters: {
        nb_epoch_cnn: 5,
        nb_epoch_sae: 3,
        batch_size_cnn: 16,
        batch_size_sae: 32,
      },
      isRunning: props.buildStatus.isRunning,
    };
    this.handleButtonBuild = this.handleButtonBuild.bind(this);
  }

  componentDidMount() {
    this.props.fetchAllReports();
  }

  componentWillUnmount() {
    // Stop polling the build status when leaving the page
    if (this.intervalId) clearInterval(this.intervalId);
  }

  async requestMMTStatus() {
    const url = `${SERVER_URL}/api/mmt`;
    const response = await fetch(url);
    const data = await response.json();
    if (data.error) {
      throw data.error;
    }
    return data.mmtStatus;
  };

  async requestMMTOffline(file) {
    const url = `${SERVER_URL}/api/mmt/offline`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fileName: file }),
    });
    const data = await response.json();
    return data;
  }

  async handleButtonBuild() {
    const delay = ms => new Promise(res => setTimeout(res, ms));
    const {
      attackDataset,
      normalDataset,
      attackPcapFile,
      normalPcapFile,
      training_ratio,
      training_parameters,
      isRunning,
    } = this.state;
    let datasets = null;
    if (!isRunning) {
      // Disable button and show spinner immediately
      this.setState({ isRunning: true });
      
      try {

      if (attackDataset && normalDataset) {
        datasets = [
          { datasetId: attackDataset, isAttack: true },
          { datasetId: normalDataset, isAttack: false },
        ];
      } else if (attackPcapFile && normalPcapFile) {
        // Start MMT for attack pcap and wait until completion
        const startAttack = await this.requestMMTOffline(attackPcapFile);
        if (!startAttack || !startAttack.sessionId) {
          console.error('Failed to start MMT for attack pcap');
          return;
        }
        {
          const targetSessionId = startAttack.sessionId;
          const maxAttempts = 60; // ~2 minutes
          const intervalMs = 2000;
          let attempt = 0;
          while (attempt < maxAttempts) {
            const status = await this.requestMMTStatus();
            if (!status.isRunning && status.sessionId === targetSessionId) break;
            await delay(intervalMs);
            attempt += 1;
          }
          this.setState({ attackDataset: `report-${targetSessionId}` });
        }

        // Start MMT for normal pcap and wait until completion
        const startNormal = await this.requestMMTOffline(normalPcapFile);
        if (!startNormal || !startNormal.sessionId) {
          console.error('Failed to start MMT for normal pcap');
          return;
        }
        {
          const targetSessionId = startNormal.sessionId;
          const maxAttempts = 60; // ~2 minutes
          const intervalMs = 2000;
          let attempt = 0;
          while (attempt < maxAttempts) {
            const status = await this.requestMMTStatus();
            if (!status.isRunning && status.sessionId === targetSessionId) break;
            await delay(intervalMs);
            attempt += 1;
          }
          this.setState({ normalDataset: `report-${targetSessionId}` });
        }

        const { attackDataset, normalDataset } = this.state;

        datasets = [
          { datasetId: attackDataset, isAttack: true },
          { datasetId: normalDataset, isAttack: false },
        ];
      }

        if (!datasets) {
          console.error('No valid datasets or pcap files provided');
          this.setState({ isRunning: false });
          return;
        }
        
        // Start polling for build status
        this.intervalId = setInterval(() => {
          this.props.fetchBuildStatus();
        }, 5000);
        
        // Dispatch build model action
        this.props.fetchBuildModel(datasets, training_ratio, training_parameters);
        // isRunning is already set to true at the beginning
        
      } catch (error) {
        console.error('Error during model building:', error);
        notify.error(error.message || 'An error occurred while building the model.', 'Build Failed');
        this.setState({ isRunning: false });
        if (this.intervalId) {
          clearInterval(this.intervalId);
        }
      }
    }
  }

  componentDidUpdate(prevProps, prevState) {
    if (prevProps.buildStatus.isRunning !== this.props.buildStatus.isRunning) {
      this.setState({ isRunning: this.props.buildStatus.isRunning });
      if (!this.props.buildStatus.isRunning) {
        let builtModelId = this.props.buildStatus.lastBuildId;
        clearInterval(this.intervalId);
        notify.success('Success', `The model ${builtModelId} was built successfully!`);
        this.setState({
          attackDataset: null,
          normalDataset: null,
        });
        // Navigate to models page after successful build
        if (this.props.navigate) {
          this.props.navigate('/models');
        }
      }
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
    const { reports, isAdmin } = this.props;
    const { isRunning } = this.state;

    const reportsOptions = reports ? reports.map(report => ({
      value: report,
      label: report,
    })) : [];

    // Frozen overlay style for non-admin users
    const frozenOverlayStyle = {
      position: 'relative',
      pointerEvents: isAdmin ? 'auto' : 'none',
      opacity: isAdmin ? 1 : 0.5,
    };

    const overlayMessageStyle = {
      position: 'fixed',
      top: '50%',
      left: 'calc(50% + 135px)',
      transform: 'translate(-50%, -50%)',
      zIndex: 1000,
      background: 'var(--maip-bg-container)',
      padding: '24px 32px',
      borderRadius: '8px',
      boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
      textAlign: 'center',
      border: `2px solid ${colors.error}`,
      maxWidth: '500px',
    };

    const isReady = !!((this.state.attackDataset && this.state.normalDataset) || (this.state.attackPcapFile && this.state.normalPcapFile));

    return (
      <PageLayout pageTitle="Build Models" pageSubTitle="Build a new AI model for anomaly detection" pageHelp={BUILD_HELP}>
        {/* Overlay message for non-admin users */}
        {!isAdmin && (
          <div style={overlayMessageStyle}>
            <LockOutlined style={{ fontSize: '48px', color: colors.error, marginBottom: '16px' }} />
            <Typography.Title level={4} style={{ marginTop: 0 }}>Administrator Access Required</Typography.Title>
            <Typography.Text type="secondary">Only administrators can build and train AI models</Typography.Text>
          </div>
        )}
        
        <div style={frozenOverlayStyle}>
        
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
            featureList={this.state.featureList}
            onFeatureListChange={(v) => this.setState({ featureList: v })}
            trainingRatio={this.state.training_ratio}
            onTrainingRatioChange={(v) => this.setState({ training_ratio: v })}
            params={this.state.training_parameters}
            onParamChange={(key, v) => this.setState((s) => ({ training_parameters: { ...s.training_parameters, [key]: v } }))}
            actions={
              <Tooltip title={!isAdmin ? "Administrator privileges required to build models" : ""}>
                <Button
                  type="primary"
                  icon={!isAdmin ? <LockOutlined /> : <RocketOutlined />}
                  loading={isRunning}
                  disabled={isRunning || !isAdmin || !isReady}
                  onClick={this.handleButtonBuild}
                >
                  Build Model {!isAdmin && '(Admin Only)'}
                </Button>
              </Tooltip>
            }
          />
        </Col>
        </Row>

        <SectionTitle>Build Status</SectionTitle>
        
        <StatTiles items={[
          { label: 'Status', value: <StatusTag status={isRunning ? 'running' : (isReady ? 'ready' : 'waiting')}>{isRunning ? 'Building' : undefined}</StatusTag> },
          { label: 'Malicious Dataset', value: this.state.attackDataset || this.state.attackPcapFile || 'Not selected' },
          { label: 'Normal Dataset', value: this.state.normalDataset || this.state.normalPcapFile || 'Not selected' },
        ]} />
        </div>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ mmtStatus, buildStatus, reports }) => ({
  mmtStatus, buildStatus, reports,
});

const mapDispatchToProps = (dispatch) => ({
  fetchMMTStatus: () => dispatch(requestMMTStatus()),
  fetchBuildStatus: () => dispatch(requestBuildStatus()),
  fetchBuildModel: (datasets, ratio, params) =>
    dispatch(requestBuildModel({ datasets, ratio, params })),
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
