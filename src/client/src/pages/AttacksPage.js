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
  requestCTGANInfo,
  requestGenerateCTGAN,
} from "../api";
import Papa from "papaparse";
import { Column } from '../components/charts';
import { Col, Row, Slider, Form, Button, Checkbox, Select, Tooltip, Flex, Typography, InputNumber, Alert } from 'antd';
import { SectionTitle, ModelSelect, EmptyState, Panel, StatTiles } from '../components/ui';
import notify from '../utils/notify';
import {
  ATTACK_OPTIONS, ATTACKS_SLIDER_MARKS, 
  AD_OUTPUT_LABELS,
  AD_CLASS_MAPPING,
} from "../constants";
import { goTo } from "../utils/navigation";

const isModelIdPresent = () => isModelIdInPath("attacks");


const ATTACKS_HELP = (
  <>
    <Typography.Paragraph>Poisoning attacks corrupt a model's training data to test how robust it is:</Typography.Paragraph>
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      <li><strong>GAN-driven data poisoning</strong> trains a CTGAN on the model's malicious training flows and adds synthetic look-alikes labelled as normal traffic, so the model learns to let such flows through. The synthetic flows are generated once per model (this takes a few minutes), then reused by every attack.</li>
      <li><strong>Random swapping labels</strong> exchanges labels between random samples to inject noise into the learning signal.</li>
      <li><strong>Target labels flipping</strong> flips labels from or to a chosen class to bias predictions toward an attacker-defined outcome.</li>
    </ul>
    <Typography.Paragraph style={{ marginTop: 12, marginBottom: 0 }}>
      Run an attack, then use Compute Impact to see how the poisoned data changes the model's results.
    </Typography.Paragraph>
  </>
);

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
      ctgan: null, // synthetic flows of the selected model, see requestCTGANInfo
      ctganEpochs: 100,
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
    this.unmounted = true;
    clearInterval(this.intervalId);
    clearTimeout(this.ctganTimer);
  }

  async refreshCTGAN() {
    clearTimeout(this.ctganTimer);
    const { modelId, selectedAttack } = this.state;
    if (!modelId || selectedAttack !== 'ctgan') return;
    try {
      const ctgan = await requestCTGANInfo(modelId);
      if (this.unmounted || modelId !== this.state.modelId) return;
      const prev = this.state.ctgan;
      this.setState({ ctgan });
      if (prev?.isRunning && !ctgan.isRunning) {
        if (ctgan.lastError) notify.error(ctgan.lastError, 'CTGAN generation failed', { duration: 6 });
        else notify.success('Synthetic flows ready', `${ctgan.samples} flows generated for ${modelId}`, { duration: 4 });
      }
      if (ctgan.isRunning) this.ctganTimer = setTimeout(() => this.refreshCTGAN(), 5000);
    } catch (error) {
      console.error('Failed to get the CTGAN dataset:', error);
    }
  }

  async handleGenerateCTGAN() {
    const { modelId, ctganEpochs } = this.state;
    try {
      const ctgan = await requestGenerateCTGAN(modelId, { epochs: ctganEpochs });
      this.setState({ ctgan });
      this.ctganTimer = setTimeout(() => this.refreshCTGAN(), 5000);
    } catch (error) {
      notify.error(error.message, 'CTGAN generation', { duration: 6 });
    }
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

    if (selectedAttack === 'ctgan' && (prevState.modelId !== modelId || prevState.selectedAttack !== selectedAttack)) {
      this.setState({ ctgan: null });
      this.refreshCTGAN();
    }
    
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
        if (this.unmounted) return; // left the page while waiting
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
      ctgan,
      ctganEpochs,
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
      <PageLayout pageTitle="Adversarial Attacks" pageSubTitle={subTitle} pageHelp={ATTACKS_HELP}>
        
        <SectionTitle>Configuration</SectionTitle>
        
        <Panel>
          <Form layout="vertical" name="control-hooks">
            <Row gutter={24}>
              <Col xs={24} lg={12}>
                <Form.Item name="model" label="Model" required>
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
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item name="attack" label="Attack type" required>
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
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Poisoning rate">
                  <Slider
                    marks={ATTACKS_SLIDER_MARKS}
                    min={0}
                    max={100}
                    value={poisoningRate}
                    onChange={value => this.setState({ poisoningRate: value })}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Target class">
                  <Checkbox.Group
                    options={targetOptions}
                    value={this.state.checkboxValues}
                    disabled={this.state.selectedAttack !== 'tlf'}
                    onChange={this.handleTargetClass}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Form>
          {selectedAttack === 'ctgan' && modelId && (
            <Alert
              style={{ marginBottom: 16 }}
              type={ctgan?.exists ? 'success' : 'info'}
              showIcon
              message={ctgan?.isRunning
                ? `Generating synthetic flows (${ctgan.config?.epochs} epochs, started ${new Date(ctgan.startedAt).toLocaleTimeString()}) ...`
                : ctgan?.exists
                  ? `${ctgan.samples} synthetic flows, generated ${new Date(ctgan.createdAt).toLocaleString()}`
                  : 'No synthetic flows for this model yet: generate them first (a few minutes on CPU).'}
              description={ctgan?.lastError ? `Last generation failed: ${ctgan.lastError}` : undefined}
              action={(
                <Flex gap={8} align="center">
                  <Tooltip title="CTGAN training epochs: more epochs give more realistic flows but take longer">
                    <InputNumber min={1} max={1000} value={ctganEpochs} addonAfter="epochs" style={{ width: 150 }}
                      disabled={ctgan?.isRunning} onChange={(v) => this.setState({ ctganEpochs: v || 100 })} />
                  </Tooltip>
                  <Button loading={ctgan?.isRunning} disabled={ctgan?.isRunning} onClick={() => this.handleGenerateCTGAN()}>
                    {ctgan?.exists ? 'Regenerate' : 'Generate'}
                  </Button>
                </Flex>
              )}
            />
          )}
          <Flex justify="flex-end" gap={8} wrap="wrap">
            <Button
              onClick={() => {
                goTo(`/metrics/resilience/${modelId}?attack_type=${selectedAttack}`);
              }}
              disabled={!csvDataPoisoned || csvDataPoisoned.length === 0}
            >
              Compute Impact
            </Button>
            <Button
              type="primary"
              loading={isRunning}
              onClick={() => {
                this.handlePerformAttackClick(modelId, selectedAttack, poisoningRate, targetClass);
              }}
              disabled={ isRunning || !this.state.modelId || !this.state.selectedAttack ||
                (this.state.selectedAttack === 'tlf' && this.state.targetClass === null) ||
                (this.state.selectedAttack === 'ctgan' && (!ctgan?.exists || ctgan?.isRunning)) }
            >
              Perform Attack
            </Button>
          </Flex>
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