import React, { Component } from 'react';
import { connect } from "react-redux";
import LayoutPage from './LayoutPage';
import { Select, Col, Row, Button, Card, Statistic } from 'antd';
import { Heatmap } from '../components/charts';
import { SectionTitle, ModelSelect, EmptyState } from '../components/ui';
import { colors } from '../theme';
import notify from '../utils/notify';
import {
  requestAllModels,
  requestModel,
  requestRetrainModel,
  requestRetrainStatus,
} from "../actions";
import {
  requestBuildConfigModel,
  requestPredictionsModel,
  requestAttacksDatasets,
} from "../api";
import {
  ATTACK_DATASETS_MAPPING,
} from "../constants";
import {
  getFilteredModelsOptions,
  getLastPath, isModelIdInPath,
  getConfigConfusionMatrix,
  calculateImpactMetric,
  isRunningApp,
  updateConfusionMatrix,
  removeCsvPath,
} from "../utils";
import './styles.css';

const isModelIdPresent = () => isModelIdInPath("resilience");

class ResilienceMetricsPage extends Component {
  constructor(props) {
    super(props);

    this.state = {
      modelId: null,
      stats: [],
      predictions: [],
      confusionMatrix: null,
      classificationData: [],
      cutoffProb: 0.5,
      selectedAttack: null,
      buildConfig: null,
      attacksDatasets: [],
      attacksPredictions: [],
      attacksConfusionMatrix: null,
      isRunning: false,
      currentJobId: null,  // For queue-based retraining
      retrainId: null,     // Result from completed retrain
    }
  }

  async componentDidMount() {
    let modelId = getLastPath();
    if (isModelIdPresent()) {
      this.setState({ modelId });
      this.props.fetchModel(modelId);
      this.loadPredictions();
      const buildConfig = requestBuildConfigModel(modelId);
      const attacksDatasets = await requestAttacksDatasets(modelId);
      
      // Check for attack_type parameter in URL
      const urlParams = new URLSearchParams(window.location.search);
      const attackType = urlParams.get('attack_type');
      
      if (attackType) {
        const attackDatasetMap = {
          'rsl': 'rsl_poisoned_dataset.csv',
          'tlf': 'tlf_poisoned_dataset.csv',
          'ctgan': 'ctgan_poisoned_dataset.csv'
        };
        const dataset = attackDatasetMap[attackType];
        if (dataset && attacksDatasets && attacksDatasets.includes(dataset)) {
          this.setState({ buildConfig, attacksDatasets, selectedAttack: dataset }, () => {
            // Auto-trigger computation when navigating from Attack page
            notify.info('Auto-computing Impact', `Automatically computing resilience metrics for ${attackType.toUpperCase()} attack...`);
            // Trigger computation automatically after state is set
            setTimeout(() => this.handleButtonComputeMetric(dataset), 1000);
          });
        } else {
          this.setState({ buildConfig, attacksDatasets });
        }
      } else {
        this.setState({ buildConfig, attacksDatasets });
      }
    }
    this.props.fetchAllModels();
  }

  async componentDidUpdate(prevProps, prevState) {
    const { modelId } = this.state;
    const { retrainStatus } = this.props;
    if (modelId && modelId !== prevState.modelId) {
      this.props.fetchModel(modelId);
      this.loadPredictions();
      const buildConfig = await requestBuildConfigModel(modelId);
      const attacksDatasets = await requestAttacksDatasets(modelId);
      
      // Check for attack_type parameter in URL
      const urlParams = new URLSearchParams(window.location.search);
      const attackType = urlParams.get('attack_type');
      
      if (attackType) {
        const attackDatasetMap = {
          'rsl': 'rsl_poisoned_dataset.csv',
          'tlf': 'tlf_poisoned_dataset.csv',
          'ctgan': 'ctgan_poisoned_dataset.csv'
        };
        const dataset = attackDatasetMap[attackType];
        if (dataset && attacksDatasets && attacksDatasets.includes(dataset)) {
          this.setState({ buildConfig, attacksDatasets, selectedAttack: dataset });
        } else {
          this.setState({ buildConfig, attacksDatasets });
        }
      } else {
        this.setState({ buildConfig, attacksDatasets });
      }
    }

    const currentIsRunning = isRunningApp(retrainStatus);
    const prevIsRunning = isRunningApp(prevProps.retrainStatus);

    if (prevIsRunning === true && currentIsRunning === false) {
      this.setState({ isRunning: currentIsRunning });
      clearInterval(this.intervalId);
      const retrainId = retrainStatus.lastRetrainId;
      await this.loadAttacksPredictions(retrainId);
    }
  }

  componentWillUnmount() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
    }
  }

  async loadAttacksPredictions(modelId) {
    const predictionsValues = await requestPredictionsModel(modelId);
    const predictions = (predictionsValues || '').split('\n').map((d) => ({
      prediction: parseFloat(d.split(',')[0]),
      trueLabel: parseInt(d.split(',')[1]),
    }));
    this.setState({ attacksPredictions: predictions });
    const attCM = updateConfusionMatrix(predictions, this.state.cutoffProb);
    this.setState({
      stats: attCM.stats,
      attacksConfusionMatrix: attCM.confusionMatrix,
      classificationData: attCM.classificationData
    });
  }

  async loadRetrainedResults(retrainId, attackName) {
    try {
      const { requestRetrainedPredictions } = require('../api');
      const predictionsValues = await requestRetrainedPredictions(retrainId);
      
      if (!predictionsValues || predictionsValues.trim() === '') {
        throw new Error('No prediction data received');
      }
      
      const predictions = (predictionsValues || '').split('\n')
        .filter(line => line.trim() !== '')
        .map((d) => ({
          prediction: parseFloat(d.split(',')[0]),
          trueLabel: parseInt(d.split(',')[1]),
        }));
      
      this.setState({ attacksPredictions: predictions });
      const attCM = updateConfusionMatrix(predictions, this.state.cutoffProb);
      
      this.setState({
        stats: attCM.stats,
        attacksConfusionMatrix: attCM.confusionMatrix,
        classificationData: attCM.classificationData,
        selectedAttack: attackName
      });
      
      notify.success('Success', 'Impact metrics computed successfully!');
      
    } catch (error) {
      console.error('Error loading retrained results:', error);
      notify.error('Failed to load impact metrics: ' + error.message, 'Error');
    }
  }

  async loadPredictions() {
    const { modelId, cutoffProb } = this.state;

    if (modelId) {
      const predictionsValues = await requestPredictionsModel(modelId);
      const predictions = (predictionsValues || '').split('\n').map((d) => ({
        prediction: parseFloat(d.split(',')[0]),
        trueLabel: parseInt(d.split(',')[1]),
      }));

      this.setState({ predictions }, () => {
        const cm = updateConfusionMatrix(predictions, cutoffProb);
        this.setState({
          stats: cm.stats,
          confusionMatrix: cm.confusionMatrix,
          classificationData: cm.classificationData
        });
      });
    }
  }

  async handleButtonComputeMetric(selectedAttack) {
    const { modelId, buildConfig, isRunning } = this.state;
    const testingDataset = "Test_samples.csv";
    const trainingDataset = `${selectedAttack}`;

    if (this.intervalId) {
      clearInterval(this.intervalId);
    }

    if (!isRunning) {
      this.setState({ isRunning: true });

      try {
        const { requestRetrainOfflineQueued, requestRetrainJobStatus } = require('../api');
        
        let params = {};
        if (buildConfig) {
          try {
            const transformedBuildConfig = removeCsvPath(JSON.parse(buildConfig));
            params = transformedBuildConfig.training_parameters || {};
          } catch (e) {
            params = {
              nb_epoch_cnn: 50,
              nb_epoch_sae: 50,
              batch_size_cnn: 32,
              batch_size_sae: 32
            };
          }
        }
        
        // Queue the retrain job
        const queueResponse = await requestRetrainOfflineQueued(
          modelId, 
          trainingDataset, 
          testingDataset, 
          params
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
              const retrainId = jobStatus.result?.retrainId;
              
              this.setState({ 
                isRunning: false,
                retrainId 
              });
              
              // Load the confusion matrix from the retrained model
              if (retrainId) {
                this.loadRetrainedResults(retrainId, selectedAttack);
              } else {
                notify.error('Failed to load retrain results: No retrainId found', 'Error');
              }
              
            } else if (jobStatus.status === 'failed') {
              clearInterval(this.intervalId);
              this.intervalId = null;
              this.setState({ isRunning: false });
              console.error('Retrain failed:', jobStatus.failedReason);
              notify.error(jobStatus.failedReason, 'Retrain Failed');
            }
          } catch (error) {
            console.error('Error polling retrain job status:', error);
          }
        }, 5000); // Poll every 5 seconds
        
      } catch (error) {
        console.error('Error starting retrain:', error);
        this.setState({ isRunning: false });
        notify.error('Failed to start retrain: ' + error.message, 'Error');
      }
    }
  }

  render() {
    const { models } = this.props;
    const {
      isRunning,
      modelId,
      confusionMatrix,
      attacksDatasets,
      attacksConfusionMatrix,
    } = this.state;

    let configAttacksCM = null, impact = null;

    const modelsOptions = getFilteredModelsOptions(models);
    const attacksDatasetsOptions = attacksDatasets ? attacksDatasets
      .filter(dataset => ATTACK_DATASETS_MAPPING.hasOwnProperty(dataset))
      .map(dataset => ({
        value: dataset,
        label: ATTACK_DATASETS_MAPPING[dataset] || dataset,
    })) : [];
    const configCM = confusionMatrix && getConfigConfusionMatrix(modelId, confusionMatrix);
    const cmStyle = "cmAD";

    if (attacksConfusionMatrix) {
      configAttacksCM = getConfigConfusionMatrix(modelId, attacksConfusionMatrix);
      impact = calculateImpactMetric(confusionMatrix, attacksConfusionMatrix);
    }
    const impactColor = impact > 10 ? colors.error : impact > 5 ? colors.warning : colors.success;

    const subTitle = isModelIdPresent() ?
      `Resilience metrics for model ${modelId}` :
      'Analyze model resilience against adversarial attacks';

    return (
      <LayoutPage pageTitle="Resilience Metrics" pageSubTitle={subTitle}>
        <SectionTitle>Configuration</SectionTitle>

        <Card style={{ marginBottom: 16 }}>
          <Row gutter={16} align="middle" justify="center">
            <Col flex="none">
              <strong style={{ marginRight: 4 }}><span style={{ color: colors.error }}>* </span>Model:</strong>
            </Col>
            <Col>
              <ModelSelect
                models={modelsOptions}
                style={{ width: 300 }}
                value={this.state.modelId}
                disabled={isModelIdPresent()}
                onChange={(value) => {
                  this.setState({ modelId: value }, async () => {
                    try {
                      if (value) {
                        const attacksDatasets = await requestAttacksDatasets(value);
                        this.setState({ attacksDatasets });
                      }
                    } catch (error) {
                      console.error("Error loading attacks datasets:", error);
                    }
                  });
                }}
                onClear={() => this.setState({
                                selectedAttack: null,
                                attacksConfusionMatrix: null,
                                attacksDatasets: null
                              })}
              />
            </Col>

            <Col flex="none" style={{ marginLeft: 24 }}>
              <strong style={{ marginRight: 4 }}><span style={{ color: colors.error }}>* </span>Attack:</strong>
            </Col>
            <Col>
              <Select
                style={{ width: 280 }}
                value={this.state.selectedAttack}
                allowClear
                showSearch
                placeholder="Select an attack ..."
                disabled={new URLSearchParams(window.location.search).has('attack_type')}
                onChange={value => {
                  if (value) {
                    this.setState({ selectedAttack: value });
                  }
                  this.setState({ attacksConfusionMatrix: null });
                }}
                onClear={() => this.setState({ selectedAttack: null, attacksConfusionMatrix: null })}
                options={attacksDatasetsOptions}
              />
            </Col>

            <Col style={{ marginLeft: 24 }}>
              <Button
                type="primary"
                loading={isRunning}
                disabled={!this.state.modelId || !this.state.selectedAttack}
                onClick={() => this.handleButtonComputeMetric(this.state.selectedAttack)}
              >
                Compute Impact
              </Button>
            </Col>
          </Row>
        </Card>

        <SectionTitle>Impact Metrics</SectionTitle>

        <Row gutter={[24, 24]}>
          {attacksConfusionMatrix && (
            <Col span={24}>
              <Card style={{ marginBottom: 16 }}>
                <div style={{ textAlign: 'center', marginBottom: 16 }}>
                  <strong style={{ fontSize: 16 }}>Impact Metrics Summary</strong>
                </div>
                <Row gutter={16}>
                  <Col span={6}>
                    <Card hoverable size="small" style={{ textAlign: 'center' }}>
                      <Statistic 
                        title="Accuracy Drop" 
                        value={impact} 
                        precision={2} 
                        suffix="%" 
                        valueStyle={{ 
                          fontSize: 20,
                          fontWeight: 'bold',
                          color: impactColor
                        }}
                      />
                    </Card>
                  </Col>
                  <Col span={6}>
                    <Card hoverable size="small" style={{ textAlign: 'center' }}>
                      <Statistic 
                        title="Resilience Level" 
                        value={impact > 10 ? 'Low' : impact > 5 ? 'Medium' : 'High'}
                        valueStyle={{ 
                          fontSize: 20,
                          fontWeight: 'bold',
                          color: impactColor
                        }}
                      />
                    </Card>
                  </Col>
                  <Col span={6}>
                    <Card hoverable size="small" style={{ textAlign: 'center' }}>
                      <Statistic 
                        title="Impact Category" 
                        value={impact > 10 ? 'Critical' : impact > 5 ? 'Moderate' : 'Minor'}
                        valueStyle={{ 
                          fontSize: 20,
                          fontWeight: 'bold',
                          color: impactColor
                        }}
                      />
                    </Card>
                  </Col>
                  <Col span={6}>
                    <Card hoverable size="small" style={{ textAlign: 'center' }}>
                      <Statistic 
                        title="Risk Assessment" 
                        value={impact > 10 ? 'High Risk' : impact > 5 ? 'Medium Risk' : 'Low Risk'}
                        valueStyle={{ 
                          fontSize: 20,
                          fontWeight: 'bold',
                          color: impactColor
                        }}
                      />
                    </Card>
                  </Col>
                </Row>
              </Card>
            </Col>
          )}

          <Col span={12}>
            <Card style={{ marginBottom: 16, height: '100%' }}>
              <div style={{ marginBottom: 16 }}>
                <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Model Before Attack</h3>
                <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                  Original model confusion matrix on test data
                </span>
              </div>
              {attacksConfusionMatrix && (
                <div style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                  <div className={cmStyle}>
                    <Heatmap {...configCM} />
                  </div>
                </div>
              )}
              {!attacksConfusionMatrix && (
                <EmptyState description="Select a model and an attack, then compute the impact" />
              )}
            </Card>
          </Col>

          <Col span={12}>
            <Card style={{ marginBottom: 16, height: '100%' }}>
              <div style={{ marginBottom: 16 }}>
                <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Model After Attack</h3>
                <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                  Compromised model confusion matrix after poisoning
                </span>
              </div>
              {attacksConfusionMatrix && (
                <div style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                  <div className={cmStyle}>
                    <Heatmap {...configAttacksCM} />
                  </div>
                </div>
              )}
              {!attacksConfusionMatrix && (
                <EmptyState description="Select a model and an attack, then compute the impact" />
              )}
            </Card>
          </Col>
        </Row>
      </LayoutPage>
    );
  }
}

const mapPropsToStates = ({ models, model, metrics, retrainStatus }) => ({
  models, model, metrics, retrainStatus
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchRetrainStatus: () => dispatch(requestRetrainStatus()),
  fetchModel: (modelId) => dispatch(requestModel(modelId)),
  fetchRetrainModel: (modelId, trainingDataset, testingDataset, params) =>
    dispatch(requestRetrainModel({ modelId, trainingDataset, testingDataset, params })),
});

export default connect(mapPropsToStates, mapDispatchToProps)(ResilienceMetricsPage);