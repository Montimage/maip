import React, { Component, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import LayoutPage from './LayoutPage';
import { connect } from "react-redux";
import { Row, Col, Tooltip, message, notification, Upload, Spin, Button, InputNumber, Space, Form, Input, Select, Checkbox, Card, Divider, Tag, Statistic } from 'antd';
import { UploadOutlined, RocketOutlined, LockOutlined } from "@ant-design/icons";
import { useUserRole } from '../hooks/useUserRole';
import {
  requestMMTStatus,
  requestBuildModel,
  requestBuildStatus,
  requestAllReports,
} from "../actions";
import {
  FORM_LAYOUT,
  SERVER_URL,
  FEATURES_OPTIONS,
  MAX_PCAP_SIZE_BYTES,
  MAX_PCAP_SIZE_MB,
} from "../constants";

class BuildADPage extends Component {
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

  async requestMMTStatus() {
    const url = `${SERVER_URL}/api/mmt`;
    const response = await fetch(url);
    const data = await response.json();
    if (data.error) {
      throw data.error;
    }
    console.log(data.mmtStatus);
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
    console.log(`MMT offline analysis of pcap file ${file}`);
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
    const { mmtStatus } = this.props;
    console.log(`mmtStatus: ${mmtStatus.isRunning}`);
    let datasets = null;
    if (!isRunning) {
      console.log("update isRunning state!");
      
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
        console.log({ attackDataset, normalDataset });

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
        
        const buildConfig = {
          buildConfig: {
            datasets,
            training_ratio,
            training_parameters,
          }
        };
        console.log(buildConfig);

        // Dispatch build model action
        this.props.fetchBuildModel(datasets, training_ratio, training_parameters);
        // isRunning is already set to true at the beginning
        
      } catch (error) {
        console.error('Error during model building:', error);
        notification.error({
          message: 'Build Failed',
          description: error.message || 'An error occurred while building the model.',
          placement: 'topRight',
        });
        this.setState({ isRunning: false });
        if (this.intervalId) {
          clearInterval(this.intervalId);
        }
      }
    }
  }

  componentDidUpdate(prevProps, prevState) {
    const { isRunning } = this.state;
    const { buildStatus } = this.props;
    console.log(`buildStatus: ${buildStatus.isRunning}`);
    console.log(`build isRunning: ${isRunning}`);
    if (prevProps.buildStatus.isRunning !== this.props.buildStatus.isRunning) {
      console.log('isRunning has been changed');
      this.setState({ isRunning: this.props.buildStatus.isRunning });
      if (!this.props.buildStatus.isRunning) {
        let builtModelId = this.props.buildStatus.lastBuildId;
        console.log('isRunning changed from True to False');
        clearInterval(this.intervalId);
        notification.success({
          message: 'Success',
          description: `The model ${builtModelId} was built successfully!`,
          placement: 'topRight',
        });
        this.setState({
          attackDataset: null,
          normalDataset: null,
        });
        // Navigate to models page after successful build
        if (this.props.navigate) {
          this.props.navigate('/models/all');
        }
      }
    }
  }

  beforeUploadPcap = (file) => {
    if (!file.name.endsWith('.pcap')) {
      message.error(`${file.name} is not a pcap file`);
      return Upload.LIST_IGNORE;
    }
    if (file.size > MAX_PCAP_SIZE_BYTES) {
      message.error(`${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the maximum allowed size of ${MAX_PCAP_SIZE_MB} MB`);
      return Upload.LIST_IGNORE;
    }
    return true;
  }

  handleUploadPcap = async (info, typePcap) => {
    const { status, response, name } = info.file;
    console.log({ status, response, name });

    if (status === 'uploading') {
      console.log(`Uploading ${name}`);
    } else if (status === 'done') {
      const pcapTypeToFileState = {
        'attack': 'attackPcapFile',
        'normal': 'normalPcapFile'
      };

      if (pcapTypeToFileState[typePcap]) {
        // Use the filename returned by the server (e.g., { pcapFile: 'file.pcap' })
        const uploadedPcapName = (response && response.pcapFile) || (info.file.response && info.file.response.pcapFile) || null;
        this.setState({ [pcapTypeToFileState[typePcap]]: uploadedPcapName });
        console.log(`Uploaded successfully ${name}`);
      } else {
        console.error('Type of pcap file is invalid');
      }
    } else if (status === 'error') {
      console.error('Pcap file upload failed');
    }
  };

  processUploadPcap = async ({ file, onProgress, onSuccess, onError }) => {
    const formData = new FormData();
    formData.append('pcapFile', file);

    try {
      const response = await fetch(`${SERVER_URL}/api/pcaps`, {
        method: 'POST',
        body: formData,
      });

      if (response.ok) {
        const data = await response.json();
        onSuccess(data, response);
        console.log(`Uploaded successfully ${file.name}`);
      } else {
        const error = await response.text();
        onError(new Error(error));
        console.error(error);
      }
    } catch (error) {
      onError(error);
      console.error(error);
    }
  }

  render() {
    const { mmtStatus, buildStatus, reports, isSignedIn, isAdmin } = this.props;
    //console.log(reports);
    const {
      attackPcapFile,
      normalPcapFile,
      isRunning
    } = this.state;

    console.log({ attackPcapFile, normalPcapFile, isRunning });

    const reportsOptions = reports ? reports.map(report => ({
      value: report,
      label: report,
    })) : [];

    const featureOptions = FEATURES_OPTIONS ? FEATURES_OPTIONS.map(feature => ({
      value: feature,
      label: feature,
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
      background: 'rgba(255, 255, 255, 0.95)',
      padding: '24px 32px',
      borderRadius: '8px',
      boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
      textAlign: 'center',
      border: '2px solid #ff4d4f',
      maxWidth: '500px',
    };

    return (
      <LayoutPage pageTitle="Build Models" pageSubTitle="Build a new AI model for anomaly detection">
        {/* Overlay message for non-admin users */}
        {!isAdmin && (
          <div style={overlayMessageStyle}>
            <LockOutlined style={{ fontSize: '48px', color: '#ff4d4f', marginBottom: '16px' }} />
            <h3 style={{ fontSize: '20px', marginBottom: '8px', fontWeight: 600 }}>Administrator Access Required</h3>
            <p style={{ fontSize: '14px', color: '#8c8c8c', marginBottom: 0 }}>
              Only administrators can build and train AI models
            </p>
          </div>
        )}
        
        <div style={frozenOverlayStyle}>
        
        <Divider orientation="left">
          <h2 style={{ fontSize: '20px' }}>Configuration</h2>
        </Divider>
        
        <Row gutter={16}>
        <Col span={12}>
        <Card style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 16 }}>
            <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Dataset Selection</h3>
            <span style={{ fontSize: '13px', color: '#8c8c8c' }}>
              Select datasets or upload PCAP files for malicious and normal traffic
            </span>
          </div>
        <Form {...FORM_LAYOUT} name="control-hooks" style={{ maxWidth: 700 }} className="bold-labels">
          <Form.Item
            label={<strong><span style={{ color: 'red' }}>* </span>Malicious Dataset</strong>}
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
              beforeUpload={this.beforeUploadPcap}
              action={`${SERVER_URL}/api/pcaps`}
              onChange={(info) => this.handleUploadPcap(info, "attack")}
              customRequest={this.processUploadPcap}
              onRemove={() => {
                this.setState({ attackPcapFile: null });
              }}
            >
              <Button icon={<UploadOutlined />} style={{ marginTop: '5px' }} disabled={!!this.state.attackDataset}>
                Upload pcaps only
              </Button>
            </Upload>
          </Form.Item>

          <Form.Item label={<strong><span style={{ color: 'red' }}>* </span>Normal Dataset</strong>} name="normalDataset"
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
              beforeUpload={this.beforeUploadPcap}
              action={`${SERVER_URL}/api/pcaps`}
              onChange={(info) => this.handleUploadPcap(info, "normal")}
              customRequest={this.processUploadPcap}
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
        </Card>
        
        <Card style={{ marginBottom: 16 }}>
          <div style={{ marginBottom: 16 }}>
            <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Training Configuration</h3>
            <span style={{ fontSize: '13px', color: '#8c8c8c' }}>
              Configure feature selection and training parameters
            </span>
          </div>
        <Form {...FORM_LAYOUT} name="control-hooks-2" style={{ maxWidth: 700 }} className="bold-labels">
          <Form.Item label={<strong>Feature List</strong>} name="featureList">
            <Tooltip title="Select feature lists used to build models.">
              <Select
                value={this.state.featureList}
                onChange={v => this.setState({ featureList: v })}
                options={featureOptions}
              />
            </Tooltip>
          </Form.Item>
          <Form.Item label={<strong>Training Ratio</strong>} name="training_ratio">
            <Tooltip title="The training ratio refers to the proportion of data used for training a machine learning model compared to the total dataset. The training ratio is 0.7, meaning 70% for training and 30% for testing/validation.">
              <InputNumber
                name="training_ratio"
                value={this.state.training_ratio}
                min={0} max={1} step={0.1} defaultValue={0.7}
                onChange={v => this.setState({ training_ratio: v })}
              />
            </Tooltip>
          </Form.Item>
          
          <Divider style={{ margin: '20px 0 16px 0' }}>Training Parameters</Divider>
          
          <Row gutter={24}>
            <Col span={12}>
              <Form.Item label={<strong>Epochs (CNN)</strong>} name="nb_epoch_cnn" style={{ marginBottom: '16px' }}>
                <Tooltip title="In convolutional neural networks (CNN), the number of epochs determines how many times the model will iterate over the training data during the training process.">
                  <InputNumber
                    name="nb_epoch_cnn"
                    value={this.state.nb_epoch_cnn}
                    min={1} max={1000} defaultValue={5}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        training_parameters: { ...this.state.training_parameters, nb_epoch_cnn: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label={<strong>Batch Size</strong>} name="batch_size_cnn" style={{ marginBottom: '16px' }}>
                <Tooltip title="Batch size in CNN refers to the number of samples that are processed together in a single forward and backward pass during each epoch of training. The training dataset is divided into smaller batches, and the model's parameters are updated based on the average gradients computed from each batch.">
                  <InputNumber
                    name="batch_size_cnn"
                    value={this.state.batch_size_cnn}
                    min={1} max={1000} defaultValue={16}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        training_parameters: { ...this.state.training_parameters, batch_size_cnn: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
          </Row>
          
          <Row gutter={24}>
            <Col span={12}>
              <Form.Item label={<strong>Epochs (SAE)</strong>} name="nb_epoch_sae" style={{ marginBottom: '8px' }}>
                <Tooltip title="In Stacked Autoencoder (SAE), the number of epochs determines how many times this encoding-decoding process is repeated during training.">
                  <InputNumber
                    name="nb_epoch_sae"
                    value={this.state.nb_epoch_sae}
                    min={1} max={1000} defaultValue={3}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        training_parameters: { ...this.state.training_parameters, nb_epoch_sae: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label={<strong>Batch Size</strong>} name="batch_size_sae" style={{ marginBottom: '8px' }}>
                <Tooltip title="Batch size in a SAE determines the number of samples processed together in each training iteration.">
                  <InputNumber
                    name="batch_size_sae"
                    value={this.state.batch_size_sae}
                    min={1} max={1000} defaultValue={32}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        training_parameters: { ...this.state.training_parameters, batch_size_sae: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
          </Row>
          <div style={{ textAlign: 'center', marginTop: '24px' }}>
            <Tooltip title={!this.props.isAdmin ? "Administrator privileges required to build models" : ""}>
              <Button
                type="primary"
                icon={!this.props.isAdmin ? <LockOutlined /> : <RocketOutlined />}
                loading={isRunning}
                disabled={ isRunning ||
                  !this.props.isAdmin ||
                  !((this.state.attackDataset && this.state.normalDataset) ||
                  (this.state.attackPcapFile && this.state.normalPcapFile))
                }
                onClick={this.handleButtonBuild}
              >
                Build Model {!this.props.isAdmin && '(Admin Only)'}
              </Button>
            </Tooltip>
          </div>
        </Form>
        </Card>
        </Col>
        
        <Col span={12}>
          <Card style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 16 }}>
              <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Model Training Architecture</h3>
              <span style={{ fontSize: '13px', color: '#8c8c8c' }}>
                Dataset preparation, feature extraction, model training, and evaluation pipeline
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'flex-start' }}>
              <Tooltip title="CNN and SAE models process network traffic data through feature extraction and classification stages" placement="bottom">
                <img src="../../img/architecture.png" style={{ width: '100%', maxWidth: '320px', cursor: 'help' }} alt="Model Architecture Diagram" />
              </Tooltip>
            </div>
          </Card>
        </Col>
        </Row>
        
        <Divider orientation="left">
          <h2 style={{ fontSize: '20px' }}>Build Status</h2>
        </Divider>
        
        <Card style={{ marginBottom: 24 }}>
          <Row gutter={16}>
            <Col span={8}>
              <Statistic
                title="Status"
                value={
                  isRunning ? 'Building' : 
                  ((this.state.attackDataset && this.state.normalDataset) || 
                   (this.state.attackPcapFile && this.state.normalPcapFile)) ? 'Ready' : 'Waiting'
                }
                valueStyle={{ 
                  color: isRunning ? '#1890ff' : 
                         ((this.state.attackDataset && this.state.normalDataset) || 
                          (this.state.attackPcapFile && this.state.normalPcapFile)) ? '#52c41a' : '#faad14',
                  fontSize: '20px' 
                }}
              />
            </Col>
            <Col span={8}>
              <Statistic
                title="Malicious Dataset"
                value={this.state.attackDataset || this.state.attackPcapFile || 'Not selected'}
                valueStyle={{ fontSize: '14px' }}
              />
            </Col>
            <Col span={8}>
              <Statistic
                title="Normal Dataset"
                value={this.state.normalDataset || this.state.normalPcapFile || 'Not selected'}
                valueStyle={{ fontSize: '14px' }}
              />
            </Col>
          </Row>
        </Card>
        </div>
      </LayoutPage>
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
const BuildADPageWithRole = (props) => {
  const userRole = useUserRole();
  return <BuildADPage {...props} isAdmin={userRole.isAdmin} isSignedIn={userRole.isSignedIn} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(withNavigation(BuildADPageWithRole));
