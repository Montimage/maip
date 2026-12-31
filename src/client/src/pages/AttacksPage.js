import React, { Component } from "react";
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { useUserRole } from "../hooks/useUserRole";
import {
  requestAllModels,
  requestPerformAttack,
  requestAttacksStatus,
} from "../actions";
import { 
  getLastPath, isModelIdInPath,
  getFilteredModelsOptions,
  getLabelsList,
  getConfigLabelsColumn,
} from "../utils";
import {
  requestViewModelDatasets,
  requestViewPoisonedDatasets,
  requestQueueAttack,
  requestAttackJobStatus,
} from "../api";
import Papa from "papaparse";
import { Column } from '../components/charts';
import { Col, Row, Slider, Form, Button, Checkbox, Select, Tooltip, Flex, Alert } from 'antd';
import { SectionTitle, ModelSelect, EmptyState, Panel, StatTiles } from '../components/ui';
import notify from '../utils/notify';
import {
  FORM_LAYOUT,
  ATTACK_OPTIONS, ATTACKS_SLIDER_MARKS, 
  AD_OUTPUT_LABELS,
  AD_CLASS_MAPPING,
} from "../constants";
import { goTo } from "../utils/navigation";

const isModelIdPresent = () => isModelIdInPath("attacks");

class AttacksPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      csvDataOriginal: [],
      csvDataPoisoned: [],
      poisoningRate: 10,
      selectedAttack: null,
      targetClass: null,
      checkboxValues: [],
      isRunning: false,
      currentJobId: null,
      jobStatus: null,
      queuePosition: null,
      progress: 0,
    };
    this.handleTargetClass = this.handleTargetClass.bind(this);
  }

  componentDidMount() {
    let modelId = getLastPath();
    if (isModelIdPresent()) {
      this.setState({ modelId });
    }
    this.props.fetchAllModels();
  }

  componentWillUnmount() {
    clearInterval(this.intervalId);
  }

  handleTargetClass = (checkedValues) => {
    let targetClass = null;
    if (checkedValues.length > 1) {
      notify.error('You can only select one option', 'Invalid Selection', { duration: 2 });
      this.setState({ targetClass: null, checkboxValues: [] });
    } else {
      if (checkedValues.length === 1) {
        const labelMapping = AD_CLASS_MAPPING;
        const targetClasses = Object.keys(labelMapping).filter(
                                key => labelMapping[key] === checkedValues[0]);
        
        if (targetClasses.length > 0) {
            targetClass = parseInt(targetClasses[0]);
        } else {
            notify.error('Invalid option for AD model', 'Invalid Option', { duration: 2 });
        }
      }
      this.setState({ targetClass, checkboxValues: checkedValues });
    }
  }

  async fetchCSVPoisonedDataset(modelId, selectedAttack) {
    try {
      const csvDataPoisonedString = await requestViewPoisonedDatasets(modelId, selectedAttack);
  
      Papa.parse(csvDataPoisonedString, {
        header: true,
        skipEmptyLines: true,
        delimiter: ';',
        complete: (results) => {
          const csvDataPoisoned = results.data;
          this.setState({ csvDataPoisoned });
        },
        error: () => {
          console.error('Error parsing CSV file');
        },
      });
    } catch (error) {
      console.error("Failed to fetch model dataset:", error);
    }
  }

  async componentDidUpdate(prevProps, prevState) {
    const { modelId, selectedAttack } = this.state;
    const { attacksStatus } = this.props;
    const datasetType = "train";
    
    if (prevProps.attacksStatus.isRunning === true && attacksStatus.isRunning === false) {
      this.setState({ isRunning: false });
      if (selectedAttack) {
        this.fetchCSVPoisonedDataset(modelId, selectedAttack);
      }
    }

    if (prevState.modelId !== this.state.modelId && modelId) {
      try {
        const csvDataString = await requestViewModelDatasets(modelId, datasetType);
    
        Papa.parse(csvDataString, {
          header: true,
          skipEmptyLines: true,
          delimiter: ';',
          complete: (results) => {
            const csvDataOriginal = results.data;
            this.setState({ csvDataOriginal });
          },
          error: () => {
            console.error('Error parsing CSV file');
          },
        });
      } catch (error) {
        console.error("Failed to fetch model dataset:", error);
      }
    }

    // Check if csvDataPoisoned state is updated and clear the interval if it is
    if (prevState.csvDataPoisoned !== this.state.csvDataPoisoned) {
      clearInterval(this.intervalId);
    }
  }

  async handlePerformAttackClick(modelId, selectedAttack, poisoningRate, targetClass) {
    const { isRunning } = this.state;
    if (!isRunning) {
      // Clear previous results
      this.setState({ 
        isRunning: true, 
        progress: 0, 
        queuePosition: null, 
        jobStatus: 'queuing',
        csvDataPoisoned: [] // Clear previous attack results
      });
      
      try {
        // Queue the attack
        const queueResponse = await requestQueueAttack(modelId, selectedAttack, poisoningRate, targetClass);
        const { jobId, position, estimatedTime } = queueResponse;
        
        
        this.setState({
          currentJobId: jobId,
          queuePosition: position,
          jobStatus: 'queued',
        });
        
        notify.success('Attack Job Queued', position > 1
          ? `Your attack is #${position} in queue. Estimated wait: ${estimatedTime}s`
          : 'Attack has been queued successfully.', { duration: 2 });
        
        // Poll job status
        this.intervalId = setInterval(async () => {
          try {
            const jobStatus = await requestAttackJobStatus(this.state.currentJobId);
            
            this.setState({
              jobStatus: jobStatus.status,
              progress: jobStatus.progress || 0,
              queuePosition: jobStatus.queuePosition,
            });
            
            if (jobStatus.status === 'completed') {
              clearInterval(this.intervalId);
              this.intervalId = null;
              
              // Load results - use state values to ensure they're current
              const currentModelId = this.state.modelId;
              const currentAttack = this.state.selectedAttack;
              
              this.setState({ 
                isRunning: false, 
                progress: 100,
                jobStatus: 'completed',
                queuePosition: null,
              });
              
              notify.success('Attack Completed', `${currentAttack.toUpperCase()} attack completed successfully for model ${currentModelId}`, { duration: 5 });
              
              if (currentModelId && currentAttack) {
                await this.fetchCSVPoisonedDataset(currentModelId, currentAttack);
              }
              
            } else if (jobStatus.status === 'failed') {
              clearInterval(this.intervalId);
              this.intervalId = null;
              this.setState({ 
                isRunning: false,
                jobStatus: 'failed',
                queuePosition: null,
              });
              console.error('Attack failed:', jobStatus.failedReason);
              notify.error(jobStatus.failedReason || 'Unknown error occurred', 'Attack Failed', { duration: 6 });
            }
          } catch (error) {
            console.error('Error polling attack job status:', error);
            // Don't stop polling on transient errors
          }
        }, 5000); // Poll every 5 seconds
        
      } catch (error) {
        console.error('Error queueing attack:', error);
        this.setState({ 
          isRunning: false,
          jobStatus: 'failed',
        });
        notify.error(error.message, 'Failed to Queue Attack', { duration: 6 });
      }
    }
  }

  handleChangeSelectedAttack = selectedAttack => {
    this.setState({ selectedAttack, csvDataPoisoned: [] });
    if (selectedAttack !== 'tlf') {
      this.setState({ checkboxValues: [] });
    }
  }

  updateData(modelId, csvDataOriginal, csvDataPoisoned) {
    const CLASS_LABELS = AD_OUTPUT_LABELS;
    const CLASS_MAPPING = AD_CLASS_MAPPING;

    const labelsDataOriginal = csvDataOriginal.map((row) => CLASS_MAPPING[row.malware]);
    const labelsDataPoisoned = csvDataPoisoned.map((row) => CLASS_MAPPING[parseInt(row.malware)]);

    const totalSamples = labelsDataOriginal.length;
    const groupedDataOriginal = labelsDataOriginal.reduce((acc, label) => {
      acc[label] = (acc[label] || 0) + 1;
      return acc;
    }, {});
    const groupedDataPoisoned = labelsDataPoisoned.reduce((acc, label) => {
      acc[label] = (acc[label] || 0) + 1;
      return acc;
    }, {});

    const dataLabelsColumn = [];
    // Generate data for each class label for both the original and poisoned datasets
    CLASS_LABELS.forEach(label => {
      dataLabelsColumn.push(
        {
          "datasetType": "original",
          "class": label,
          "count": (groupedDataOriginal[label] || 0),
          "value": ((groupedDataOriginal[label] || 0) * 100) / totalSamples
        },
        {
          "datasetType": "poisoned",
          "class": label,
          "count": (groupedDataPoisoned[label] || 0),
          "value": ((groupedDataPoisoned[label] || 0) * 100) / totalSamples
        }
      );
    });


    return dataLabelsColumn;
  }

  render() {
    const {
      modelId,
      csvDataOriginal,
      csvDataPoisoned,
      poisoningRate, 
      selectedAttack,
      targetClass,
      isRunning,
    } = this.state;
    const {
      models,
    } = this.props;
    
    const modelsOptions = getFilteredModelsOptions(models);
    const targetOptions = getLabelsList(modelId);
    const dataLabelsColumn = this.updateData(modelId, csvDataOriginal, csvDataPoisoned);
    const configLabelsColumn = getConfigLabelsColumn(dataLabelsColumn); 

    const subTitle = isModelIdPresent() ? 
      `Adversarial attacks against model ${modelId}` : 
      'Adversarial attacks against models';

    return (
      <PageLayout pageTitle="Adversarial Attacks" pageSubTitle={subTitle}>
        
        <SectionTitle>Configuration</SectionTitle>
        
        <Panel>
              <Row gutter={[24, 16]}>
                <Col xs={24} lg={12}>
                  <Form {...FORM_LAYOUT} name="control-hooks" style={{ maxWidth: 560, width: '100%' }}>
            <Form.Item 
              name="model" 
              label={<strong>Model</strong>}
              required
            > 
              <Tooltip title="Select a model to perform attacks.">
                <ModelSelect
                  models={modelsOptions}
                  value={this.state.modelId}
                  disabled={isModelIdPresent()}
                  onClear={() => this.setState({ csvDataOriginal: [], csvDataPoisoned: [] })}
                  onChange={(value) => {
                    this.setState({ modelId: value });
                  }}
                />
              </Tooltip>
            </Form.Item>
            
            <Form.Item 
              name="slider" 
              label={<strong>Poisoning Rate</strong>}
            >
              <Slider
                marks={ATTACKS_SLIDER_MARKS}
                min={0} 
                max={100} 
                defaultValue={poisoningRate}
                value={poisoningRate}
                onChange={value => this.setState({ poisoningRate: value })}
              />
            </Form.Item>

            <Form.Item 
              name="attack" 
              label={<strong>Attack Type</strong>}
              required
            >
              <Tooltip title="Select an adversarial attack to be performed against the model.">
                <Select
                  style={{ width: '100%' }}
                  allowClear
                  placeholder="Select an attack ..."
                  onChange={this.handleChangeSelectedAttack}
                  onClear={() => this.setState({ csvDataPoisoned: [] })}
                  optionLabelProp="label"
                  options={ATTACK_OPTIONS}
                />
              </Tooltip>
            </Form.Item>
            
            <Form.Item 
              name="checkbox" 
              label={<strong>Target Class</strong>}
              valuePropName="checked"
            >
              <Checkbox.Group 
                options={targetOptions}
                value={this.state.checkboxValues}
                disabled={this.state.selectedAttack !== 'tlf'}
                onChange={this.handleTargetClass}
              />
            </Form.Item>
            
            <Flex justify="flex-end" gap={8}>
              <Button 
                type="primary"
                loading={isRunning}
                onClick={() => {
                  this.handlePerformAttackClick(modelId, selectedAttack, poisoningRate, targetClass);
                }}
                disabled={ !this.props.isAdmin || isRunning || !this.state.modelId || !this.state.selectedAttack || 
                  (this.state.selectedAttack === 'tlf' && this.state.targetClass === null) }
              >
                {this.props.isAdmin ? 'Perform Attack' : 'Perform Attack (admin only)'}
              </Button>
              
              <Button
                onClick={() => {
                  goTo(`/metrics/resilience/${modelId}?attack_type=${selectedAttack}`);
                }}
                disabled={!csvDataPoisoned || csvDataPoisoned.length === 0}
              >
                Compute Impact
              </Button>
            </Flex>
                  </Form>
                </Col>
                <Col xs={24} lg={12}>
                  <Alert
                    type="info"
                    showIcon
                    message="Adversarial Attacks Overview"
                    description={
                      <ul style={{ margin: 0, paddingLeft: 18 }}>
                        <li><strong>GAN-driven data poisoning:</strong> Generates synthetic adversarial samples to shift the training distribution and quietly degrade model reliability.</li>
                        <li><strong>Random swapping labels:</strong> Randomly exchanges labels between samples to inject noise and weaken the model's learning signal.</li>
                        <li><strong>Target labels flipping:</strong> Flips labels from/to a chosen class to bias predictions toward an attacker-defined outcome.</li>
                      </ul>
                    }
                  />
                </Col>
              </Row>
        </Panel>

        {/* Results Section */}
        <SectionTitle>Results</SectionTitle>
        {(!csvDataPoisoned || csvDataPoisoned.length === 0) && (
          <Panel>
            <EmptyState description="Run an attack to see the poisoned dataset compared with the original" />
          </Panel>
        )}
        {csvDataPoisoned && csvDataPoisoned.length > 0 && (
          <>
            <Panel title="Attack Summary">
              <StatTiles style={{ marginBottom: 0 }} items={[
                { label: 'Attack Type', value: ATTACK_OPTIONS.find(a => a.value === selectedAttack)?.label || selectedAttack },
                { label: 'Poisoning Rate', value: poisoningRate.toFixed(1), suffix: '%' },
                { label: 'Poisoned Samples', value: Math.round(csvDataOriginal.length * (poisoningRate / 100)), suffix: `/ ${csvDataOriginal.length}` },
                { label: 'Poisoned Dataset', value: csvDataPoisoned.length, suffix: 'samples' },
              ]} />
            </Panel>

            <Panel title="Dataset Comparison" description="Label distribution of the original and the poisoned training datasets">
              <Column {...configLabelsColumn} />
            </Panel>
          </>
        )}
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ models, attacksStatus }) => ({
  models, attacksStatus,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchAttacksStatus: () => dispatch(requestAttacksStatus()),
  fetchPerformAttack: (modelId, selectedAttack, poisoningRate, targetClass) =>
    dispatch(requestPerformAttack({ modelId, selectedAttack, poisoningRate, targetClass })),
});

const ConnectedAttacksPage = connect(mapPropsToStates, mapDispatchToProps)(AttacksPage);

const AttacksPageWithRole = (props) => {
  const { isAdmin } = useUserRole();
  return <ConnectedAttacksPage {...props} isAdmin={isAdmin} />;
};

export default AttacksPageWithRole;