import React, { Component } from "react";
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { requestAllModels } from "../actions";
import {
  getLastPath, isModelIdInPath,
  getFilteredModelsOptions,
  getConfigLabelsColumn,
} from "../utils";
import {
  fetchModelDataset, fetchPoisonedDataset, queueAttack, fetchCTGANInfo, generateCTGAN,
  rememberJob, recallJob, forgetJob, resilienceJobKey,
} from "../utils/modelLifecycle";
import { watchJob, isAbort, QUEUES } from "../utils/jobs";
import { Column } from '../components/charts';
import { Col, Row, Slider, Form, Button, Radio, Select, Tooltip, Flex, Typography, InputNumber, Alert, Progress } from 'antd';
import { SectionTitle, ModelSelect, EmptyState, Panel, StatTiles, StatusTag, GatedButton } from '../components/ui';
import notify from '../utils/notify';
import {
  ATTACK_OPTIONS, ATTACKS_SLIDER_MARKS,
  AD_OUTPUT_LABELS,
  AD_CLASS_MAPPING,
} from "../constants";
import { goTo } from "../utils/navigation";

const isModelIdPresent = () => isModelIdInPath("attacks");
const ATTACK_JOB = 'attack'; // sessionStorage record of the last attack started on this page
const LABEL = 'malware';
const TARGET_OPTIONS = Object.entries(AD_CLASS_MAPPING).map(([value, label]) => ({ value: Number(value), label }));
// The rate must be above 0: no 0 mark on the slider
const RATE_MARKS = { 1: '1', ...Object.fromEntries(Object.entries(ATTACKS_SLIDER_MARKS).filter(([k]) => Number(k) >= 10)) };
const attackLabel = (attack) => (ATTACK_OPTIONS.find((a) => a.value === attack) || {}).label || attack;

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

/** Label distribution of the original and poisoned sets, each as a share of its own size. */
const labelColumns = (original, poisoned) => {
  const count = (rows) => rows.reduce((acc, row) => {
    const label = AD_CLASS_MAPPING[parseInt(row[LABEL], 10)];
    if (label) acc[label] = (acc[label] || 0) + 1;
    return acc;
  }, {});
  const sets = [['original', original, count(original)], ['poisoned', poisoned, count(poisoned)]];
  return AD_OUTPUT_LABELS.flatMap((label) => sets.map(([datasetType, rows, counts]) => ({
    datasetType,
    class: label,
    count: counts[label] || 0,
    value: rows.length ? (counts[label] || 0) / rows.length * 100 : 0,
  })));
};

/**
 * Samples changed by the attack: rows whose label differs from the original (the swapping and
 * flipping attacks keep the rows in order), or rows added (the GAN-driven attack appends flows).
 */
const poisonedCount = (attack, original, poisoned) => {
  if (attack === 'ctgan') return Math.max(0, poisoned.length - original.length);
  const n = Math.min(original.length, poisoned.length);
  let changed = 0;
  for (let i = 0; i < n; i += 1) {
    if (parseInt(original[i][LABEL], 10) !== parseInt(poisoned[i][LABEL], 10)) changed += 1;
  }
  return changed;
};

class AttacksPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      csvDataOriginal: [],
      poisoningRate: 10,
      selectedAttack: null,
      targetClass: null,
      isRunning: false,
      jobStatus: null,
      queuePosition: null,
      progress: 0,
      results: null, // { modelId, attack, rate, targetClass, rows } of the last completed attack
      ctgan: null, // synthetic flows of the selected model, see fetchCTGANInfo
      ctganEpochs: 100,
    };
    this.modelToken = 0;
  }

  componentDidMount() {
    this.abort = new AbortController();
    this.props.fetchAllModels();
    const pathModel = isModelIdPresent() ? getLastPath() : null;
    const job = recallJob(ATTACK_JOB);
    if (job && job.jobId && (!pathModel || job.modelId === pathModel)) {
      // Re-attach to the attack started here before a navigation or a reload
      this.selectModel(job.modelId, {
        selectedAttack: job.attack, poisoningRate: job.rate, targetClass: job.targetClass ?? null,
      });
      this.follow(job, { quiet: true });
    } else if (pathModel) {
      this.selectModel(pathModel);
    }
  }

  componentDidUpdate(prevProps, prevState) {
    const { modelId, selectedAttack } = this.state;
    if (selectedAttack === 'ctgan' && (prevState.modelId !== modelId || prevState.selectedAttack !== selectedAttack)) {
      this.watchCTGAN();
    }
  }

  componentWillUnmount() {
    this.abort.abort();
    if (this.ctganAbort) this.ctganAbort.abort();
  }

  /** Selects a model: the results of the previous one are cleared; loads its training set. */
  async selectModel(modelId, extra = {}) {
    this.modelToken += 1;
    const token = this.modelToken;
    this.setState({ modelId, csvDataOriginal: [], results: null, ctgan: null, ...extra });
    if (!modelId) return;
    try {
      const csvDataOriginal = await fetchModelDataset(modelId, 'train', { signal: this.abort.signal });
      if (token === this.modelToken) this.setState({ csvDataOriginal });
    } catch (error) {
      if (!isAbort(error)) console.error('Failed to fetch the training dataset:', error);
    }
  }

  /**
   * Status of the model's synthetic flows; while they are being generated (a job of the
   * model-training queue), follows the job and reads the status again at its end.
   */
  async watchCTGAN({ announce = false } = {}) {
    if (this.ctganAbort) this.ctganAbort.abort();
    const ctganAbort = new AbortController();
    this.ctganAbort = ctganAbort;
    const { modelId } = this.state;
    if (!modelId) return;
    const { signal } = ctganAbort;
    const stale = () => signal.aborted || modelId !== this.state.modelId || this.state.selectedAttack !== 'ctgan';
    try {
      let info = await fetchCTGANInfo(modelId, { signal });
      if (!stale()) this.setState({ ctgan: info });
      if (!info || !info.isRunning || !info.jobId) return;
      let failed = null;
      try {
        await watchJob(QUEUES.training, info.jobId, {
          signal,
          onProgress: (st) => {
            if (!stale() && st) this.setState((prev) => ({ ctgan: { ...prev.ctgan, jobStatus: st.status, progress: Number(st.progress) || 0, position: st.position ?? null } }));
          },
        });
      } catch (error) {
        if (isAbort(error)) throw error;
        failed = error;
      }
      info = await fetchCTGANInfo(modelId, { signal });
      if (stale()) return;
      this.setState({ ctgan: info });
      if (!announce) return;
      if (failed || info.lastError) notify.error(info.lastError || failed.message, 'CTGAN generation failed', { duration: 6 });
      else notify.success('Synthetic flows ready', `${info.samples} flows generated for ${modelId}`, { duration: 4 });
    } catch (error) {
      if (!isAbort(error)) console.error('Failed to get the CTGAN dataset:', error);
    }
  }

  async handleGenerateCTGAN() {
    const { modelId, ctganEpochs } = this.state;
    try {
      const ctgan = await generateCTGAN(modelId, { epochs: ctganEpochs });
      this.setState({ ctgan });
      this.watchCTGAN({ announce: true });
    } catch (error) {
      notify.error(error.message, 'CTGAN generation', { duration: 6 });
    }
  }

  /** Follows an attack job; its model and attack were captured when it started. */
  async follow(job, { quiet = false } = {}) {
    const { jobId, modelId, attack } = job;
    let sawRunning = !quiet;
    this.setState({ isRunning: true, jobStatus: 'queued', progress: 0 });
    try {
      await watchJob(QUEUES.attack, jobId, {
        signal: this.abort.signal,
        onProgress: (s) => {
          if (s.status !== 'completed') sawRunning = true;
          this.setState({ jobStatus: s.status, progress: Number(s.progress) || 0, queuePosition: s.position ?? null });
        },
      });
      // The poisoned dataset changed: an impact computed on the old one is stale
      if (sawRunning) forgetJob(resilienceJobKey(modelId, `${attack}_poisoned_dataset.csv`));
      const rows = await fetchPoisonedDataset(modelId, attack, { signal: this.abort.signal });
      this.setState({ isRunning: false, jobStatus: 'completed', progress: 100, queuePosition: null });
      if (modelId === this.state.modelId) {
        this.setState({ results: { ...job, rows } });
      }
      if (sawRunning) notify.success('Attack Completed', `${attackLabel(attack)} attack completed for model ${modelId}`, { duration: 5 });
    } catch (error) {
      if (isAbort(error)) return; // left the page: re-attached on return
      forgetJob(ATTACK_JOB);
      if (quiet && error.status === 'not-found') {
        this.setState({ isRunning: false, jobStatus: null, queuePosition: null });
        return;
      }
      console.error('Attack failed:', error);
      this.setState({ isRunning: false, jobStatus: 'failed', queuePosition: null });
      notify.error(error.message || 'Unknown error occurred', 'Attack Failed', { duration: 6 });
    }
  }

  async handlePerformAttackClick() {
    const { modelId, selectedAttack, poisoningRate, targetClass, isRunning } = this.state;
    if (isRunning || !modelId || !selectedAttack) return;
    const job = {
      modelId, attack: selectedAttack, rate: poisoningRate,
      targetClass: selectedAttack === 'tlf' ? targetClass : undefined,
    };
    this.setState({ isRunning: true, progress: 0, queuePosition: null, jobStatus: 'queuing', results: null });
    try {
      const queued = await queueAttack(modelId, selectedAttack, poisoningRate, job.targetClass);
      job.jobId = queued.jobId;
      rememberJob(ATTACK_JOB, job);
      const position = queued.position;
      notify.success('Attack Job Queued', position > 1
        ? `Your attack is #${position} in the queue.`
        : 'The attack has been queued.', { duration: 2 });
    } catch (error) {
      console.error('Error queueing attack:', error);
      this.setState({ isRunning: false, jobStatus: 'failed' });
      notify.error(error.message, 'Failed to Queue Attack', { duration: 6 });
      return;
    }
    await this.follow(job);
  }

  handleChangeSelectedAttack = (selectedAttack) => {
    this.setState({ selectedAttack: selectedAttack || null, targetClass: selectedAttack === 'tlf' ? this.state.targetClass : null });
    if (selectedAttack !== 'ctgan' && this.ctganAbort) this.ctganAbort.abort();
  };

  render() {
    const {
      modelId,
      csvDataOriginal,
      poisoningRate,
      selectedAttack,
      targetClass,
      isRunning,
      jobStatus,
      progress,
      queuePosition,
      results,
      ctgan,
      ctganEpochs,
    } = this.state;
    const { models } = this.props;

    const modelsOptions = getFilteredModelsOptions(models);
    const poisoned = results ? results.rows : [];
    const hasResults = poisoned.length > 0;
    const configLabelsColumn = hasResults ? getConfigLabelsColumn(labelColumns(csvDataOriginal, poisoned)) : null;
    const changed = hasResults ? poisonedCount(results.attack, csvDataOriginal, poisoned) : 0;

    const subTitle = isModelIdPresent() ?
      `Adversarial attacks against model ${modelId}` :
      'Adversarial attacks against models';

    const canAttack = !!modelId && !!selectedAttack
      && !(selectedAttack === 'tlf' && targetClass === null)
      && !(selectedAttack === 'ctgan' && (!ctgan?.exists || ctgan?.isRunning));

    return (
      <PageLayout pageTitle="Adversarial Attacks" pageSubTitle={subTitle} pageHelp={ATTACKS_HELP}>

        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Form layout="vertical" name="control-hooks">
            <Row gutter={24}>
              <Col xs={24} lg={12}>
                <Form.Item label="Model" required>
                  <Tooltip title="Select a model to perform attacks.">
                    <ModelSelect
                      data-testid="attack-model"
                      models={modelsOptions}
                      value={modelId}
                      disabled={isModelIdPresent() || isRunning}
                      onChange={(value) => this.selectModel(value || null)}
                    />
                  </Tooltip>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Attack type" required>
                  <Tooltip title="Select an adversarial attack to be performed against the model.">
                    <Select
                      data-testid="attack-type"
                      aria-label="Attack type"
                      style={{ width: '100%' }}
                      allowClear
                      placeholder="Select an attack ..."
                      value={selectedAttack}
                      disabled={isRunning}
                      onChange={this.handleChangeSelectedAttack}
                      optionLabelProp="label"
                      options={ATTACK_OPTIONS}
                    />
                  </Tooltip>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label={`Poisoning rate: ${poisoningRate}%`}>
                  <div data-testid="attack-rate">
                    <Slider
                      marks={RATE_MARKS}
                      min={1}
                      max={100}
                      value={poisoningRate}
                      disabled={isRunning}
                      onChange={(value) => this.setState({ poisoningRate: value })}
                    />
                  </div>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Target class" required={selectedAttack === 'tlf'}
                  help={selectedAttack === 'tlf' && targetClass === null ? 'Choose the class the labels are flipped to' : undefined}>
                  <Radio.Group
                    data-testid="attack-target-class"
                    options={TARGET_OPTIONS}
                    value={targetClass}
                    disabled={selectedAttack !== 'tlf' || isRunning}
                    onChange={(e) => this.setState({ targetClass: e.target.value })}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Form>
          {selectedAttack === 'ctgan' && modelId && (
            <Alert
              data-testid="ctgan-status"
              style={{ marginBottom: 16 }}
              type={ctgan?.exists ? 'success' : 'info'}
              showIcon
              message={!ctgan
                ? 'Checking the synthetic flows of this model ...'
                : ctgan.isRunning
                  ? (ctgan.jobStatus === 'waiting'
                    ? `Synthetic flows queued (${ctgan.config?.epochs} epochs): waiting for ${ctgan.position ? `${ctgan.position} other training job(s)` : 'the training queue'} ...`
                    : `Generating synthetic flows (${ctgan.config?.epochs} epochs${ctgan.progress ? `, ${Math.round(ctgan.progress)}%` : ''}) ...`)
                  : ctgan.exists
                    ? `${ctgan.samples} synthetic flows, generated ${new Date(ctgan.createdAt).toLocaleString()}`
                    : 'No synthetic flows for this model yet: generate them first (a few minutes on CPU).'}
              description={ctgan?.lastError ? `Last generation failed: ${ctgan.lastError}` : undefined}
              action={(
                <Flex gap={8} align="center">
                  <Tooltip title="CTGAN training epochs: more epochs give more realistic flows but take longer">
                    <InputNumber data-testid="ctgan-epochs" aria-label="CTGAN epochs" min={1} max={1000} value={ctganEpochs} addonAfter="epochs" style={{ width: 150 }}
                      disabled={!ctgan || ctgan.isRunning} onChange={(v) => this.setState({ ctganEpochs: v || 100 })} />
                  </Tooltip>
                  <GatedButton need="admin" data-testid="ctgan-generate" loading={!!ctgan?.isRunning} disabled={!ctgan || ctgan.isRunning || isRunning}
                    onClick={() => this.handleGenerateCTGAN()}>
                    {ctgan?.exists ? 'Regenerate' : 'Generate'}
                  </GatedButton>
                </Flex>
              )}
            />
          )}
          {isRunning && (
            <Progress style={{ marginBottom: 16 }} percent={progress} status="active"
              format={(p) => (queuePosition ? `#${queuePosition} in queue` : `${p}%`)} />
          )}
          <Flex justify="flex-end" gap={8} wrap="wrap">
            <Button
              data-testid="attack-compute-impact"
              onClick={() => goTo(`/metrics/resilience/${results.modelId}?attack_type=${results.attack}`)}
              disabled={!hasResults || isRunning}
            >
              Compute Impact
            </Button>
            <GatedButton
              need="admin"
              data-testid="attack-perform"
              type="primary"
              loading={isRunning}
              onClick={() => this.handlePerformAttackClick()}
              disabled={isRunning || !canAttack}
            >
              Perform Attack
            </GatedButton>
          </Flex>
        </Panel>

        {/* Results Section */}
        <SectionTitle>Results</SectionTitle>
        {(jobStatus || isRunning) && (
          <StatTiles items={[
            { label: 'Status', testId: 'attack-status', value: <StatusTag status={isRunning ? (jobStatus === 'active' ? 'running' : 'queued') : jobStatus}>{isRunning && jobStatus === 'active' ? `Running ${progress}%` : undefined}</StatusTag> },
          ]} />
        )}
        {!hasResults && (
          <Panel>
            <EmptyState description={isRunning ? 'The attack is running ...' : 'Run an attack to see the poisoned dataset compared with the original'} />
          </Panel>
        )}
        {hasResults && (
          <>
            <Panel title="Attack Summary" data-testid="attack-summary">
              <StatTiles style={{ marginBottom: 0 }} items={[
                { label: 'Attack Type', value: attackLabel(results.attack) },
                { label: 'Poisoning Rate', value: Number(results.rate).toFixed(1), suffix: '%' },
                results.attack === 'ctgan'
                  ? { label: 'Synthetic Flows Added', testId: 'attack-poisoned-count', value: changed, suffix: `/ ${poisoned.length}` }
                  : { label: 'Labels Changed', testId: 'attack-poisoned-count', value: changed, suffix: `/ ${poisoned.length}` },
                { label: 'Poisoned Dataset', testId: 'attack-poisoned-total', value: poisoned.length, suffix: 'samples' },
              ]} />
            </Panel>

            <Panel title="Dataset Comparison" description="Label distribution of the original and the poisoned training datasets" data-testid="attack-chart">
              {csvDataOriginal.length > 0
                ? <Column {...configLabelsColumn} />
                : <EmptyState description="Loading the original training dataset ..." />}
            </Panel>
          </>
        )}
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

export default connect(mapPropsToStates, mapDispatchToProps)(AttacksPage);
