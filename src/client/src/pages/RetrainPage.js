import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { connect } from "react-redux";
import { Row, Col, Tooltip, Button, InputNumber, Form, Select, Typography } from 'antd';
import { LockOutlined, RocketOutlined } from '@ant-design/icons';
import { useUserRole } from '../hooks/useUserRole';
import { Panel, SectionTitle, ModelSelect, StatTiles, StatusTag } from '../components/ui';
import { colors } from '../theme';
import notify from '../utils/notify';
import {
  requestAllModels,
  requestRetrainModel,
  requestRetrainStatus,
} from "../actions";
import {
  requestModelDatasets,
  requestAttacksDatasets,
} from "../api";

import {
  FORM_LAYOUT,
  FEATURES_OPTIONS,
} from "../constants";
import { 
  getLastPath, isModelIdInPath,
  getFilteredModelsOptions,
  isRunningApp,
} from "../utils";
import { goTo } from "../utils/navigation";

const isModelIdPresent = () => isModelIdInPath("retrain");

class RetrainPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      modelDatasets: [],
      attacksDatasets: [],
      trainingDataset: null,
      testingDataset: null,
      featureList: "Raw Features",
      trainingParameters: {
        nb_epoch_cnn: 2,
        nb_epoch_sae: 5,
        batch_size_cnn: 32,
        batch_size_sae: 16,
      },
      isRunning: isRunningApp(this.props.retrainStatus),
      currentJobId: null,  // For queue-based retraining
      retrainId: null,     // Result from completed retrain
      retrainResult: null, // Full result data from retrain job
    };
    this.handleInputChange = this.handleInputChange.bind(this);
    this.handleButtonRetrain = this.handleButtonRetrain.bind(this);
  }

  async componentDidMount() {
    if (isModelIdPresent()) {
      const modelId = getLastPath();
      this.setState({ modelId });
      try {
        const modelDatasets = (await requestModelDatasets(modelId)) || [];
        this.setState({ modelDatasets });
  
        const attacksDatasets = (await requestAttacksDatasets(modelId)) || [];
        this.setState({ attacksDatasets });
      } catch (error) {
        console.error("Error fetching datasets:", error);
      }
    } 
    this.props.fetchAllModels(); 
  }

  async handleButtonRetrain() {
    const { modelId, trainingDataset, testingDataset, trainingParameters, isRunning } = this.state;

    if (!isRunning) {
      const fetchModelId = isModelIdPresent() ? getLastPath() : modelId;
      
      // Clear previous results and start new retrain
      this.setState({ 
        isRunning: true,
        retrainResult: null,
        retrainId: null
      });

      try {
        const { requestRetrainOfflineQueued, requestRetrainJobStatus } = require('../api');
        
        // Queue the retrain job
        const queueResponse = await requestRetrainOfflineQueued(
          fetchModelId, 
          trainingDataset, 
          testingDataset, 
          trainingParameters
        );
        
        this.setState({ 
          currentJobId: queueResponse.jobId,
        });
        
        notify.success('Retrain Job Queued', 'Model retraining has been queued successfully.', { duration: 2 });
        
        // Poll job status
        this.intervalId = setInterval(async () => {
          try {
            const jobStatus = await requestRetrainJobStatus(this.state.currentJobId);
            
            if (jobStatus.status === 'completed') {
              clearInterval(this.intervalId);
              this.intervalId = null;
              this.setState({ 
                isRunning: false,
                retrainId: jobStatus.result?.retrainId,
                retrainResult: jobStatus.result
              });
              
              notify.success('Retrain Completed', 'Model retrained successfully! View the results below.', { duration: 6 });
              
            } else if (jobStatus.status === 'failed') {
              clearInterval(this.intervalId);
              this.intervalId = null;
              this.setState({ isRunning: false });
              
              notify.error(jobStatus.failedReason || 'Unknown error occurred', 'Retrain Failed', { duration: 6 });
            }
          } catch (error) {
            console.error('Error polling retrain job status:', error);
          }
        }, 5000); // Poll every 5 seconds
        
      } catch (error) {
        console.error('Error starting retrain:', error);
        this.setState({ isRunning: false });
        notify.error(error.message, 'Failed to Queue Retrain', { duration: 6 });
      }
    }
  }

  componentWillUnmount() {
    // Clean up polling interval
    if (this.intervalId) {
      clearInterval(this.intervalId);
    }
  }

  handleInputChange = (event) => {
    const { name, value, type, checked } = event.target;
    this.setState({
      [name]: type === 'checkbox' ? checked : value,
    });
  };

  render() {
    const { modelId, modelDatasets, attacksDatasets } = this.state;
    const { models, isAdmin } = this.props;

    let trainingDatasetsOptions = [], testingDatasetsOptions = []; 
    let allDatasets = [...modelDatasets];
    if (attacksDatasets.length) {
      allDatasets = [...modelDatasets, ...attacksDatasets];
    }
    trainingDatasetsOptions = allDatasets ? allDatasets.map(dataset => ({
      value: dataset,
      label: dataset,
    })) : [];
    testingDatasetsOptions = modelDatasets ? modelDatasets.map(dataset => ({
      value: dataset,
      label: dataset,
    })) : [];

    const featureOptions = FEATURES_OPTIONS ? FEATURES_OPTIONS.map(feature => ({
      value: feature,
      label: feature,
    })) : [];

    const modelsOptions = getFilteredModelsOptions(models);

    const subTitle = isModelIdPresent() ? 
      `Retrain the model ${modelId} using different datasets and hyperparameters` : 
      'Retrain models using different datasets and hyperparameters';

    // Use queue-based isRunning state
    const isRunningNow = this.state.isRunning;
    const isReady = this.state.modelId && this.state.trainingDataset && this.state.testingDataset;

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

    return (
      <PageLayout pageTitle="Models Retraining" pageSubTitle={subTitle}>
        {/* Overlay message for non-admin users */}
        {!isAdmin && (
          <div style={overlayMessageStyle}>
            <LockOutlined style={{ fontSize: '48px', color: colors.error, marginBottom: '16px' }} />
            <Typography.Title level={4} style={{ marginTop: 0 }}>Administrator Access Required</Typography.Title>
            <Typography.Text type="secondary">Only administrators can retrain AI models</Typography.Text>
          </div>
        )}
        
        <div style={frozenOverlayStyle}>
        
        <SectionTitle>Configuration</SectionTitle>
        
        <Row gutter={16}>
        <Col span={12}>
        <Panel title="Model & Dataset Selection" description="Select the model to retrain and choose training/testing datasets">
        <Form {...FORM_LAYOUT} name="control-hooks" style={{ maxWidth: 700 }} className="bold-labels">
          <Form.Item name="model" label={<strong>Model</strong>} required> 
            <Tooltip title="Select a model to retrain.">
              <ModelSelect
                models={modelsOptions}
                value={this.state.modelId}
                disabled={isModelIdPresent() || isRunningNow}
                onClear={() => this.setState({ 
                  modelDatasets: [], attacksDatasets: [],
                  trainingDataset: null, testingDataset: null  
                })}
                onChange={async (value) => {
                  this.setState({ modelId: value }, async () => {
                    try {
                      if (value) {
                        const modelDatasets = (await requestModelDatasets(value)) || [];
                        const attacksDatasets = (await requestAttacksDatasets(value)) || [];
                        this.setState({ modelDatasets, attacksDatasets });
                      } 
                    } catch (error) {
                      console.error("Error loading datasets:", error);
                    }
                  });
                }}
              />
            </Tooltip>
          </Form.Item>
          <Form.Item
            label={<strong>Training Dataset</strong>} required name="trainingDataset"
          >
            <Tooltip title="Select a training dataset.">
              <Select
                placeholder="Select a training dataset ..."
                showSearch allowClear
                disabled={isRunningNow}
                value={this.state.trainingDataset}
                onChange={value => this.setState({ trainingDataset: value })}
                options={trainingDatasetsOptions}
              />
            </Tooltip>
          </Form.Item>
          <Form.Item
            label={<strong>Testing Dataset</strong>} required name="testingDataset"
          >
            <Tooltip title="Select a testing dataset.">
              <Select
                placeholder="Select a testing dataset ..."
                showSearch allowClear
                disabled={isRunningNow}
                value={this.state.testingDataset}
                onChange={value => this.setState({ testingDataset: value })}
                options={testingDatasetsOptions}
              />
            </Tooltip>
          </Form.Item>
        </Form>
        </Panel>
        </Col>
        
        <Col span={12}>
        <Panel title="Training Configuration" description="Configure feature selection and training parameters">
        <Form {...FORM_LAYOUT} name="control-hooks-2" style={{ maxWidth: 700 }} className="bold-labels">
          <Form.Item label={<strong>Feature List</strong>} name="featureList">
            <Tooltip title="Select feature lists used to build models.">
              <Select
                disabled={isRunningNow}
                value={this.state.featureList}
                onChange={value => this.setState({ featureList: value })}
                options={featureOptions}
              />
            </Tooltip>
          </Form.Item>
          
          <Typography.Text strong style={{ display: 'block', margin: '8px 0 16px' }}>Training Parameters</Typography.Text>
          
          <Row gutter={24}>
            <Col span={12}>
              <Form.Item label={<strong>Epochs (CNN)</strong>} labelCol={{ span: 10 }} wrapperCol={{ span: 14 }} name="nb_epoch_cnn">
                <Tooltip title="In convolutional neural networks (CNN), the number of epochs determines how many times the model will iterate over the training data during the training process.">
                  <InputNumber
                    name="nb_epoch_cnn"
                    disabled={isRunningNow}
                    value={this.state.nb_epoch_cnn}
                    min={1} max={1000} defaultValue={2}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        trainingParameters: { ...this.state.trainingParameters, nb_epoch_cnn: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label={<strong>Batch Size</strong>} name="batch_size_cnn">
                <Tooltip title="Batch size in CNN refers to the number of samples that are processed together in a single forward and backward pass during each epoch of training.">
                  <InputNumber
                    name="batch_size_cnn"
                    disabled={isRunningNow}
                    value={this.state.batch_size_cnn}
                    min={1} max={1000} defaultValue={32}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        trainingParameters: { ...this.state.trainingParameters, batch_size_cnn: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
          </Row>
          
          <Row gutter={24}>
            <Col span={12}>
              <Form.Item label={<strong>Epochs (SAE)</strong>} labelCol={{ span: 10 }} wrapperCol={{ span: 14 }} name="nb_epoch_sae">
                <Tooltip title="In Stacked Autoencoder (SAE), the number of epochs determines how many times this encoding-decoding process is repeated during training.">
                  <InputNumber
                    name="nb_epoch_sae"
                    disabled={isRunningNow}
                    value={this.state.nb_epoch_sae}
                    min={1} max={1000} defaultValue={5}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        trainingParameters: { ...this.state.trainingParameters, nb_epoch_sae: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label={<strong>Batch Size</strong>} name="batch_size_sae">
                <Tooltip title="Batch size in a SAE determines the number of samples processed together in each training iteration.">
                  <InputNumber
                    name="batch_size_sae"
                    disabled={isRunningNow}
                    value={this.state.batch_size_sae}
                    min={1} max={1000} defaultValue={16}
                    style={{ width: '100%' }}
                    onChange={(v) =>
                      this.setState({
                        trainingParameters: { ...this.state.trainingParameters, batch_size_sae: v },
                      })
                    }
                  />
                </Tooltip>
              </Form.Item>
            </Col>
          </Row>
          
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
            <Button
              type="primary"
              icon={<RocketOutlined />}
              loading={isRunningNow}
              onClick={ this.handleButtonRetrain } 
              disabled={ isRunningNow || !isReady }
            >
              Retrain Model
            </Button>
            <Button
              disabled={!this.state.retrainId}
              onClick={() => {
                const originalModelId = this.state.modelId;
                const retrainId = this.state.retrainId;
                goTo(`/models/compare?model1=${originalModelId}&model2=${retrainId}`);
              }}
            >
              Compare with Original Model
            </Button>
          </div>
        </Form>
        </Panel>
        </Col>
        </Row>
        
        <SectionTitle>Retraining Results</SectionTitle>
        
        <StatTiles items={[
          { label: 'Status', value: <StatusTag status={isRunningNow ? 'running' : this.state.retrainId ? 'completed' : isReady ? 'ready' : 'waiting'}>{isRunningNow ? 'Retraining' : undefined}</StatusTag> },
          { label: 'Original Model', value: this.state.modelId || 'Not selected' },
          { label: 'Retrain ID', value: this.state.retrainId || 'N/A' },
        ]} />
        </div>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ models, retrainStatus }) => ({
  models, retrainStatus
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchRetrainStatus: () => dispatch(requestRetrainStatus()),
  fetchRetrainModel: (modelId, trainingDataset, testingDataset, params) =>
    dispatch(requestRetrainModel({ modelId, trainingDataset, testingDataset, params })),
});

// Wrap with role check
const RetrainPageWithRole = (props) => {
  const userRole = useUserRole();
  return <RetrainPage {...props} isAdmin={userRole.isAdmin} isSignedIn={userRole.isSignedIn} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(RetrainPageWithRole);
