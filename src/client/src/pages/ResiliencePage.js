import React, { Component } from 'react';
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { Select, Col, Row, Flex, Tag, Progress } from 'antd';
import { Heatmap } from '../components/charts';
import { SectionTitle, ModelSelect, EmptyState, ErrorAlert, Panel, Field, StatTiles, GatedButton } from '../components/ui';
import { colors } from '../theme';
import notify from '../utils/notify';
import { requestAllModels } from "../actions";
import { ATTACK_DATASETS_MAPPING } from "../constants";
import {
  getFilteredModelsOptions,
  getLastPath, isModelIdInPath,
  getConfigConfusionMatrix,
  calculateImpactMetric,
  resilienceLevel,
  updateConfusionMatrix,
} from "../utils";
import {
  fetchPredictions, fetchBuildConfig, fetchAttacksDatasets,
  queueRetrainAndWait, waitForRetrain,
  rememberJob, recallJob, forgetJob, resilienceJobKey,
} from "../utils/modelLifecycle";
import { isAbort } from "../utils/jobs";

const isModelIdPresent = () => isModelIdInPath("resilience");
const TEST_SET = 'Test_samples.csv';
const CUTOFF = 0.5;
// ?attack_type= of the Attacks page's "Compute Impact" link -> poisoned dataset
const ATTACK_TYPE_DATASETS = {
  rsl: 'rsl_poisoned_dataset.csv',
  tlf: 'tlf_poisoned_dataset.csv',
  ctgan: 'ctgan_poisoned_dataset.csv',
};

const RESILIENCE_HELP = 'Compares the model before and after a poisoning attack (run it on the Attacks page): '
  + 'Compute Impact retrains the model on the poisoned training set and tests it on the original test set. '
  + 'The accuracy drop, in percentage points, measures resilience: up to 5 points is high, 5 to 10 medium, over 10 low.';

const EMPTY_MODEL = {
  attacksDatasets: [],
  selectedAttack: null,
  confusionMatrix: null,
  attacksConfusionMatrix: null,
  isRunning: false,
  progress: 0,
  error: null,
};

class ResiliencePage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      ...EMPTY_MODEL,
    };
    this.params = {}; // training parameters of the model, reused by the retrain
    this.attackToken = 0; // latest selected attack: results of an older one are dropped
  }

  componentDidMount() {
    this.abort = new AbortController();
    this.props.fetchAllModels();
    if (isModelIdPresent()) this.selectModel(getLastPath());
  }

  componentWillUnmount() {
    this.abort.abort();
  }

  /** Loads a model's predictions, parameters and poisoned datasets; forgets the previous model. */
  async selectModel(modelId) {
    this.attackToken += 1;
    this.params = {};
    this.setState({ modelId, ...EMPTY_MODEL });
    if (!modelId) return;
    const { signal } = this.abort;
    const current = () => modelId === this.state.modelId;
    try {
      const [predictions, config, attacksDatasets] = await Promise.all([
        fetchPredictions(modelId, { signal }),
        fetchBuildConfig(modelId, { signal }).catch((e) => { if (isAbort(e)) throw e; return null; }),
        fetchAttacksDatasets(modelId, { signal }).catch((e) => { if (isAbort(e)) throw e; return []; }),
      ]);
      if (!current()) return;
      this.params = (config && config.training_parameters) || {};
      this.setState({
        attacksDatasets,
        confusionMatrix: updateConfusionMatrix(predictions, CUTOFF).confusionMatrix,
      });
      // Coming from the Attacks page: pre-select its attack (the retrain still needs a click)
      const attackType = new URLSearchParams(window.location.search).get('attack_type');
      const dataset = ATTACK_TYPE_DATASETS[attackType];
      if (dataset && attacksDatasets.includes(dataset)) this.selectAttack(dataset);
    } catch (error) {
      if (isAbort(error) || !current()) return;
      console.error('Error loading the model:', error);
      this.setState({ error: error.message || String(error) });
    }
  }

  /** Selects a poisoned dataset; shows the result of its last retrain (or re-attaches to it). */
  selectAttack(selectedAttack) {
    this.attackToken += 1;
    const token = this.attackToken;
    this.setState({ selectedAttack, attacksConfusionMatrix: null, isRunning: false, progress: 0 });
    if (!selectedAttack) return;
    const key = resilienceJobKey(this.state.modelId, selectedAttack);
    const record = recallJob(key);
    if (record && record.retrainId) this.loadRetrained(record.retrainId, token, key);
    else if (record && record.jobId) this.follow(record.jobId, token, key);
  }

  async follow(jobId, token, key) {
    this.setState({ isRunning: true });
    try {
      const result = await waitForRetrain(jobId, {
        signal: this.abort.signal,
        onProgress: (progress) => token === this.attackToken && this.setState({ progress }),
      });
      rememberJob(key, { jobId, retrainId: result.retrainId });
      if (token !== this.attackToken) return;
      this.setState({ isRunning: false });
      await this.loadRetrained(result.retrainId, token, key);
    } catch (error) {
      if (isAbort(error)) return;
      forgetJob(key);
      if (token !== this.attackToken) return;
      this.setState({ isRunning: false, progress: 0 });
      if (error.status !== 'not-found') notify.error(error.message, 'Retrain Failed');
    }
  }

  /** Test-set predictions of the model retrained on the poisoned dataset. */
  async loadRetrained(retrainId, token, key) {
    try {
      const predictions = await fetchPredictions(retrainId, { signal: this.abort.signal });
      if (token !== this.attackToken) return false;
      if (!predictions.length) throw new Error('The retrained model has no predictions');
      this.setState({ attacksConfusionMatrix: updateConfusionMatrix(predictions, CUTOFF).confusionMatrix });
      return true;
    } catch (error) {
      if (isAbort(error) || token !== this.attackToken) return false;
      // e.g. the retrain folder was removed: compute it again with the button
      forgetJob(key);
      notify.error(error.message, 'Could not load the retrained model');
      return false;
    }
  }

  async handleButtonComputeMetric() {
    const { modelId, selectedAttack, isRunning } = this.state;
    if (isRunning || !modelId || !selectedAttack) return;
    const token = this.attackToken;
    const key = resilienceJobKey(modelId, selectedAttack);
    this.setState({ isRunning: true, progress: 0, attacksConfusionMatrix: null });
    let jobId = null;
    try {
      const result = await queueRetrainAndWait(modelId, selectedAttack, TEST_SET, this.params, {
        signal: this.abort.signal,
        onQueued: (queued) => {
          jobId = queued.jobId;
          rememberJob(key, { jobId });
          notify.success('Retrain Job Queued', 'The model is being retrained on the poisoned dataset.', { duration: 2 });
        },
        onProgress: (progress) => token === this.attackToken && this.setState({ progress }),
      });
      rememberJob(key, { jobId, retrainId: result.retrainId });
      if (token !== this.attackToken) return;
      this.setState({ isRunning: false });
      const loaded = await this.loadRetrained(result.retrainId, token, key);
      if (loaded) notify.success('Success', 'Impact metrics computed successfully!');
    } catch (error) {
      if (isAbort(error)) return; // left the page: re-attached on return
      forgetJob(key);
      if (token !== this.attackToken) return;
      this.setState({ isRunning: false, progress: 0 });
      notify.error(error.message, jobId ? 'Retrain Failed' : 'Failed to start the retrain');
    }
  }

  render() {
    const { models } = this.props;
    const {
      isRunning,
      progress,
      modelId,
      selectedAttack,
      confusionMatrix,
      attacksDatasets,
      attacksConfusionMatrix,
      error,
    } = this.state;

    const modelsOptions = getFilteredModelsOptions(models);
    const attacksDatasetsOptions = (attacksDatasets || [])
      .filter((dataset) => Object.prototype.hasOwnProperty.call(ATTACK_DATASETS_MAPPING, dataset))
      .map((dataset) => ({ value: dataset, label: ATTACK_DATASETS_MAPPING[dataset] || dataset }));
    const configCM = confusionMatrix && getConfigConfusionMatrix(modelId, confusionMatrix);
    const configAttacksCM = attacksConfusionMatrix && getConfigConfusionMatrix(modelId, attacksConfusionMatrix);
    const impact = attacksConfusionMatrix ? calculateImpactMetric(confusionMatrix, attacksConfusionMatrix) : null;
    const level = resilienceLevel(impact);
    const impactColor = !level ? undefined : level.tag === 'error' ? colors.error : level.tag === 'warning' ? colors.warning : colors.success;
    const cmStyle = "cmAD";

    const subTitle = isModelIdPresent() ?
      `Resilience metrics for model ${modelId}` :
      'Analyze model resilience against adversarial attacks';

    return (
      <PageLayout pageTitle="Resilience Metrics" pageSubTitle={subTitle} pageHelp={RESILIENCE_HELP}>
        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Flex gap={24} align="center" wrap="wrap">
            <Field label="Model" required>
              <ModelSelect
                data-testid="resilience-model"
                models={modelsOptions}
                style={{ width: 300, maxWidth: '100%' }}
                value={modelId}
                disabled={isModelIdPresent() || isRunning}
                onChange={(value) => this.selectModel(value || null)}
              />
            </Field>

            <Field label="Attack" required>
              <Select
                data-testid="resilience-attack"
                aria-label="Attack"
                style={{ width: 280, maxWidth: '100%' }}
                value={selectedAttack}
                allowClear
                showSearch
                disabled={isRunning}
                placeholder={modelId && !attacksDatasetsOptions.length ? 'No attack yet: see the Attacks page' : 'Select an attack ...'}
                onChange={(value) => this.selectAttack(value || null)}
                options={attacksDatasetsOptions}
              />
            </Field>

            <GatedButton
              need="admin"
              tooltip="Retrain the model on the poisoned dataset and compare it with the original"
              data-testid="resilience-compute"
              type="primary"
              loading={isRunning}
              disabled={!modelId || !selectedAttack || isRunning}
              onClick={() => this.handleButtonComputeMetric()}
            >
              Compute Impact
            </GatedButton>
          </Flex>
          {isRunning && <Progress style={{ marginTop: 16 }} percent={progress || 0} status="active" />}
        </Panel>

        <ErrorAlert title={`Could not load ${modelId}`} error={error} />

        <SectionTitle>Impact Metrics</SectionTitle>

        {attacksConfusionMatrix && level && (
          <Row gutter={16}>
            <Col xs={24} md={12} lg={8}>
              <StatTiles items={[{
                label: 'Accuracy drop',
                testId: 'resilience-impact',
                value: (
                  <Flex align="center" gap={12}>
                    <span style={{ color: impactColor }}>{impact.toFixed(2)} pts</span>
                    <Tag color={level.tag}>{level.label} resilience</Tag>
                  </Flex>
                ),
              }]} />
            </Col>
          </Row>
        )}

        <Row gutter={16}>
          <Col xs={24} lg={12}>
            <Panel title="Model Before Attack" description="Original model confusion matrix on test data" style={{ height: 'calc(100% - 16px)' }}>
              {configCM ? (
                <div data-testid="resilience-cm-before" style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                  <div className={cmStyle}>
                    <Heatmap {...configCM} />
                  </div>
                </div>
              ) : (
                <EmptyState description="Select a model" />
              )}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel title="Model After Attack" description="Model retrained on the poisoned dataset, on the same test data" style={{ height: 'calc(100% - 16px)' }}>
              {configAttacksCM ? (
                <div data-testid="resilience-cm-after" style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                  <div className={cmStyle}>
                    <Heatmap {...configAttacksCM} />
                  </div>
                </div>
              ) : (
                <EmptyState description={isRunning ? 'Retraining the model on the poisoned dataset ...' : 'Select a model and an attack, then compute the impact'} />
              )}
            </Panel>
          </Col>
        </Row>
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

export default connect(mapPropsToStates, mapDispatchToProps)(ResiliencePage);
