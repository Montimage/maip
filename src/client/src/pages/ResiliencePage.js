import React, { Component } from 'react';
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { Select, Col, Row, Button, Flex, Tag } from 'antd';
import { Heatmap } from '../components/charts';
import { SectionTitle, ModelSelect, EmptyState, Panel, Field, StatTiles } from '../components/ui';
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

const isModelIdPresent = () => isModelIdInPath("resilience");

class ResiliencePage extends Component {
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
            setTimeout(() => !this.unmounted && this.handleButtonComputeMetric(dataset), 1000);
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
    this.unmounted = true;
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
        if (this.unmounted) return; // left the page while waiting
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
    const impactTag = impact > 10 ? 'error' : impact > 5 ? 'warning' : 'success';

    const subTitle = isModelIdPresent() ?
      `Resilience metrics for model ${modelId}` :
      'Analyze model resilience against adversarial attacks';

    return (
      <PageLayout pageTitle="Resilience Metrics" pageSubTitle={subTitle} pageHelp="Compares the model before and after a poisoning attack (run it on the Attacks page). The accuracy drop on the test set measures resilience: under 5% is high, 5-10% medium, over 10% low.">
        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Flex gap={24} align="center" wrap="wrap">
            <Field label="Model" required>
              <ModelSelect
                models={modelsOptions}
                style={{ width: 300, maxWidth: '100%' }}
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
            </Field>

            <Field label="Attack" required>
              <Select
                style={{ width: 280, maxWidth: '100%' }}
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
            </Field>

            <Button
                type="primary"
                loading={isRunning}
                disabled={!this.state.modelId || !this.state.selectedAttack}
                onClick={() => this.handleButtonComputeMetric(this.state.selectedAttack)}
              >
                Compute Impact
              </Button>
          </Flex>
        </Panel>

        <SectionTitle>Impact Metrics</SectionTitle>

        {attacksConfusionMatrix && (
          <Row gutter={16}>
            <Col xs={24} md={12} lg={8}>
              <StatTiles items={[{
                label: 'Accuracy drop',
                value: (
                  <Flex align="center" gap={12}>
                    <span style={{ color: impactColor }}>{Number(impact).toFixed(2)}%</span>
                    <Tag color={impactTag}>{impact > 10 ? 'Low' : impact > 5 ? 'Medium' : 'High'} resilience</Tag>
                  </Flex>
                ),
              }]} />
            </Col>
          </Row>
        )}

        <Row gutter={16}>
          <Col xs={24} lg={12}>
            <Panel title="Model Before Attack" description="Original model confusion matrix on test data" style={{ height: 'calc(100% - 16px)' }}>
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
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel title="Model After Attack" description="Compromised model confusion matrix after poisoning" style={{ height: 'calc(100% - 16px)' }}>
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
            </Panel>
          </Col>
        </Row>
      </PageLayout>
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

export default connect(mapPropsToStates, mapDispatchToProps)(ResiliencePage);