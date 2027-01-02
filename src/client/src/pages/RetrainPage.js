import React, { Component } from 'react';
import PageLayout from '../components/PageLayout';
import { connect } from "react-redux";
import { Row, Col, Tooltip, Button, Form, Select, Typography, Alert, Progress } from 'antd';
import { RocketOutlined } from '@ant-design/icons';
import { useUserRole } from '../hooks/useUserRole';
import { GatedButton, Panel, SectionTitle, ModelSelect, StatTiles, StatusTag } from '../components/ui';
import TrainingParams, { DEFAULT_TRAINING_PARAMETERS } from '../components/TrainingParams';
import notify from '../utils/notify';
import { requestAllModels } from "../actions";
import {
  fetchRetrainDatasets, queueRetrainAndWait, waitForRetrain, rememberJob, recallJob, forgetJob,
} from "../utils/modelLifecycle";
import { isAbort } from "../utils/jobs";

import {
  FORM_LAYOUT,
} from "../constants";
import {
  getLastPath, isModelIdInPath,
  getFilteredModelsOptions,
} from "../utils";
import { goTo } from "../utils/navigation";

const isModelIdPresent = () => isModelIdInPath("retrain");
const RETRAIN_JOB = 'retrain'; // sessionStorage record of the last retrain started on this page
const DEFAULT_TEST_SET = 'Test_samples.csv';

const RETRAIN_HELP = (
  <Typography.Paragraph style={{ margin: 0 }}>
    Retraining builds a new model with the same architecture as the selected one, using another training and
    testing dataset (for example a poisoned dataset from the Attacks page) and your own training parameters.
    When it finishes, compare the new model with the original to see how its performance changed.
  </Typography.Paragraph>
);

class RetrainPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      modelDatasets: [],
      attacksDatasets: [],
      trainingDataset: null,
      testingDataset: null,
      trainingParameters: { epochs: DEFAULT_TRAINING_PARAMETERS.epochs, batch_size: DEFAULT_TRAINING_PARAMETERS.batch_size },
      isRunning: false,
      progress: 0,
      retrainId: null, // result of the completed retrain
      failed: false,
    };
    this.datasetsToken = 0;
    this.handleButtonRetrain = this.handleButtonRetrain.bind(this);
  }

  componentDidMount() {
    this.abort = new AbortController();
    this.props.fetchAllModels();
    const pathModel = isModelIdPresent() ? getLastPath() : null;
    const job = recallJob(RETRAIN_JOB);
    if (job && job.jobId && (!pathModel || job.modelId === pathModel)) {
      this.resume(job);
    } else if (pathModel) {
      this.selectModel(pathModel);
    }
  }

  componentWillUnmount() {
    this.abort.abort();
  }

  /** Selects a model: its datasets replace the previous choices; the test samples are preselected. */
  async selectModel(modelId, keep = {}) {
    this.datasetsToken += 1;
    const token = this.datasetsToken;
    this.setState({
      modelId, modelDatasets: [], attacksDatasets: [],
      trainingDataset: null, testingDataset: null, retrainId: null, failed: false,
      ...keep,
    });
    if (!modelId) return;
    try {
      const { modelDatasets, attacksDatasets } = await fetchRetrainDatasets(modelId, { signal: this.abort.signal });
      if (token !== this.datasetsToken) return; // another model was selected meanwhile
      this.setState((s) => ({
        modelDatasets,
        attacksDatasets,
        testingDataset: s.testingDataset || (modelDatasets.includes(DEFAULT_TEST_SET) ? DEFAULT_TEST_SET : null),
      }));
    } catch (error) {
      if (!isAbort(error)) console.error('Error loading datasets:', error);
    }
  }

  /** Re-attaches to the retrain started here before a navigation or a reload. */
  resume(job) {
    this.selectModel(job.modelId, {
      trainingDataset: job.trainingDataset,
      testingDataset: job.testingDataset,
      trainingParameters: { ...this.state.trainingParameters, ...(job.params || {}) },
      retrainId: job.retrainId || null,
    });
    this.follow(job.jobId, { quiet: true });
  }

  /** Follows a queued retrain until it ends. quiet: no toast when it was already finished. */
  async follow(jobId, { quiet = false } = {}) {
    let sawRunning = !quiet;
    this.setState({ isRunning: true, failed: false });
    try {
      const result = await waitForRetrain(jobId, {
        signal: this.abort.signal,
        onProgress: (progress) => {
          if (progress < 100) sawRunning = true;
          this.setState({ progress });
        },
      });
      const job = recallJob(RETRAIN_JOB);
      if (job && job.jobId === jobId) rememberJob(RETRAIN_JOB, { ...job, retrainId: result.retrainId });
      this.setState({ isRunning: false, progress: 100, retrainId: result.retrainId });
      if (sawRunning) notify.success('Retrain Completed', 'Model retrained: compare it with the original model.', { duration: 6 });
    } catch (error) {
      if (isAbort(error)) return;
      this.setState({ isRunning: false, progress: 0 });
      if (error.status === 'not-found' && quiet) { // expired from the queue: nothing to show
        forgetJob(RETRAIN_JOB);
        return;
      }
      forgetJob(RETRAIN_JOB);
      this.setState({ failed: true });
      notify.error(error.message || 'Unknown error occurred', 'Retrain Failed', { duration: 6 });
    }
  }

  async handleButtonRetrain() {
    const { modelId, trainingDataset, testingDataset, trainingParameters, isRunning } = this.state;
    if (isRunning || !modelId) return;
    this.setState({ isRunning: true, progress: 0, retrainId: null, failed: false });
    let jobId = null;
    const record = { modelId, trainingDataset, testingDataset, params: trainingParameters };
    try {
      const result = await queueRetrainAndWait(modelId, trainingDataset, testingDataset, trainingParameters, {
        signal: this.abort.signal,
        onQueued: (queued) => {
          jobId = queued.jobId;
          rememberJob(RETRAIN_JOB, { ...record, jobId });
          notify.success('Retrain Job Queued', 'Model retraining has been queued.', { duration: 2 });
        },
        onProgress: (progress) => this.setState({ progress }),
      });
      rememberJob(RETRAIN_JOB, { ...record, jobId, retrainId: result.retrainId });
      this.setState({ isRunning: false, progress: 100, retrainId: result.retrainId });
      notify.success('Retrain Completed', 'Model retrained: compare it with the original model.', { duration: 6 });
    } catch (error) {
      if (isAbort(error)) return; // left the page: resumed on return
      console.error('Error retraining:', error);
      if (jobId) forgetJob(RETRAIN_JOB);
      this.setState({ isRunning: false, progress: 0, failed: true });
      notify.error(error.message, jobId ? 'Retrain Failed' : 'Failed to Queue Retrain', { duration: 6 });
    }
  }

  render() {
    const { modelId, modelDatasets, attacksDatasets, trainingDataset, testingDataset, progress, failed } = this.state;
    const { models } = this.props;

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

    const modelsOptions = getFilteredModelsOptions(models);

    const subTitle = isModelIdPresent() ? 
      `Retrain the model ${modelId} using different datasets and hyperparameters` : 
      'Retrain models using different datasets and hyperparameters';

    // Use queue-based isRunning state
    const isRunningNow = this.state.isRunning;
    const isReady = !!(this.state.modelId && this.state.trainingDataset && this.state.testingDataset);
    const sameDataset = !!trainingDataset && trainingDataset === testingDataset;
    const status = isRunningNow ? 'running' : this.state.retrainId ? 'completed' : failed ? 'failed' : isReady ? 'ready' : 'waiting';


    return (
      <PageLayout pageTitle="Models Retraining" pageSubTitle={subTitle} pageHelp={RETRAIN_HELP}>
        
        <div>
        
        <SectionTitle>Configuration</SectionTitle>
        
        <Row gutter={16}>
        <Col xs={24} lg={12}>
        <Panel title="Model & Dataset Selection" description="Select the model to retrain and choose training/testing datasets">
        <Form {...FORM_LAYOUT} name="control-hooks" style={{ maxWidth: 700 }} className="bold-labels">
          <Form.Item name="model" label={<strong>Model</strong>} required> 
            <Tooltip title="Select a model to retrain.">
              <ModelSelect
                data-testid="retrain-model"
                models={modelsOptions}
                value={this.state.modelId}
                disabled={isModelIdPresent() || isRunningNow}
                onChange={(value) => this.selectModel(value || null)}
              />
            </Tooltip>
          </Form.Item>
          <Form.Item
            label={<strong>Training Dataset</strong>} required name="trainingDataset"
          >
            <Tooltip title="Select a training dataset.">
              <Select
                data-testid="retrain-training-dataset"
                aria-label="Training dataset"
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
                data-testid="retrain-testing-dataset"
                aria-label="Testing dataset"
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
        {sameDataset && (
          <Alert
            data-testid="retrain-same-dataset-warning"
            type="warning"
            showIcon
            message="The training and testing datasets are the same: the test results will look better than they are."
          />
        )}
        </Panel>
        </Col>
        
        <Col xs={24} lg={12}>
          <TrainingParams
            showFeatureSet={false}
            params={this.state.trainingParameters}
            onParamChange={(key, v) => this.setState((s) => ({ trainingParameters: { ...s.trainingParameters, [key]: v } }))}
            disabled={isRunningNow}
            actions={
              <>
                <GatedButton
                  need="admin"
                  data-testid="retrain-button"
                  type="primary"
                  icon={<RocketOutlined />}
                  loading={isRunningNow}
                  onClick={this.handleButtonRetrain}
                  disabled={isRunningNow || !isReady}
                >
                  Retrain Model
                </GatedButton>
                <Button
                  data-testid="retrain-compare"
                  disabled={!this.state.retrainId || isRunningNow}
                  onClick={() => goTo(`/models/compare?model1=${this.state.modelId}&model2=${this.state.retrainId}`)}
                >
                  Compare with Original Model
                </Button>
              </>
            }
          />
        </Col>
        </Row>
        
        <SectionTitle>Retraining Results</SectionTitle>
        
        <StatTiles items={[
          { label: 'Status', testId: 'retrain-status', value: <StatusTag status={status}>{isRunningNow ? `Retraining ${progress || 0}%` : undefined}</StatusTag> },
          { label: 'Original Model', value: this.state.modelId || 'Not selected' },
          { label: 'Retrain ID', testId: 'retrain-id', value: this.state.retrainId || 'N/A' },
        ]} />
        {isRunningNow && <Progress percent={progress || 0} status="active" />}
        </div>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ models }) => ({
  models,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
});

// Wrap with role check
const RetrainPageWithRole = (props) => {
  const userRole = useUserRole();
  return <RetrainPage {...props} isAdmin={userRole.isAdmin} isSignedIn={userRole.isSignedIn} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(RetrainPageWithRole);
