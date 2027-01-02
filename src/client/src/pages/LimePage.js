import React, { Component } from 'react';
import { connect } from 'react-redux';
import PageLayout from '../components/PageLayout';
import { Spin, Table, Col, Row, Slider, Form, Input, InputNumber, Checkbox, Select, Tooltip, Alert, Flex, Typography } from 'antd';
import { Pie } from '../components/charts';
import { AccessNotice, EmptyState, GatedButton, ModelSelect, Panel, SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { colors } from '../theme';
import { useUserRole } from '../hooks/useUserRole';
import { requestAllModels } from "../actions";
import { requestPredictionsModel, requestAssistantExplainXAI } from "../api";
import {
  getFilteredFeaturesOptions,
  getFilteredModelsOptions,
  getLastPath, isModelIdInPath,
  getLabelsListXAI,
  getLabelsListAppXAI,
  getTrueLabel
} from "../utils";
import { getFlowParams, flowConfig } from "../utils/xaiFlowHelpers";
import { isAbort } from "../utils/jobs";
import { runXaiJob, fetchXaiJobFile, filterContributions, probsToDisplay, XAI_FILES, XAI_MAX_FEATURES } from "../utils/xaiJobs";
import XaiBar from './xai/XaiBar';
import AssistantPanel from './xai/AssistantPanel';
import { XAI_SLIDER_MARKS, COLUMNS_TABLE_PROBS } from "../constants";

const isModelIdPresent = () => isModelIdInPath("lime");

const LIME_HELP = (
  <>
    <Typography.Paragraph>
      <strong>Local Interpretable Model-Agnostic Explanations (LIME)</strong> trains a simple local surrogate
      model around one prediction: it perturbs the input, observes how the prediction changes, then fits an
      interpretable model (such as linear regression) to explain that single prediction.
    </Typography.Paragraph>
    <Typography.Paragraph style={{ marginBottom: 0 }}>
      Pick a test sample and run LIME Explain. Results show the feature contributions for that sample and
      the model's predicted probabilities.
    </Typography.Paragraph>
  </>
);

/** Number of rows of a model's test-set predictions file ("prob,label" per line). */
const countSamples = (predictions) => (typeof predictions === 'string'
  ? predictions.split('\n').filter((l) => l.trim() !== '').length
  : null);

const isMalwareType = (type) => {
  const t = String(type).toLowerCase();
  return t.includes('malware') || t.includes('attack') || t.includes('ddos') || t.includes('malicious') || type === '1';
};

class LimePage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      label: getLabelsListAppXAI()[1],
      sampleId: 5,
      maxDisplay: 15,
      positiveChecked: true,
      negativeChecked: true,
      maskedFeatures: [],
      pieData: [],
      dataTableProbs: [],
      isRunning: false,
      progress: null,
      jobId: null, // queued job whose results are shown
      explainedSampleId: null, // sample of the results shown
      limeValues: [],
      predictions: null, // test-set predictions of the model (sample mode), for the ground truth
      assistantText: '',
      assistantLoading: false,
    };
  }

  componentDidMount() {
    const { isFlowBased, predictionId, sampleId: sampleIdParam } = getFlowParams();
    const sampleIdFromQuery = sampleIdParam !== null ? parseInt(sampleIdParam, 10) : null;
    if (isModelIdPresent()) {
      const modelId = getLastPath();
      const next = { modelId, label: getLabelsListXAI(modelId)[1] };
      if (Number.isInteger(sampleIdFromQuery)) next.sampleId = sampleIdFromQuery;
      this.setState(next, async () => {
        // the test-set size first, so that a sample past its end is refused before running
        if (!isFlowBased) await this.loadPredictions(modelId);
        if (this.unmounted) return;
        // Auto-run for a sample / flow given in the URL (running LIME needs a sign-in)
        const canRun = isFlowBased ? !!predictionId : Number.isInteger(sampleIdFromQuery);
        if (canRun && this.props.userRole?.isSignedIn) this.runExplanation();
      });
    }
    this.props.fetchAllModels();
  }

  componentWillUnmount() {
    // Pages are left without a reload: stop following the job
    this.unmounted = true;
    if (this.runAbort) this.runAbort.abort();
  }

  /** Test-set predictions of a model, once per model (ground truth of the samples). */
  async loadPredictions(modelId) {
    if (!modelId || this.predictionsModel === modelId) return;
    this.predictionsModel = modelId;
    try {
      const predictions = await requestPredictionsModel(modelId);
      if (!this.unmounted && this.state.modelId === modelId) {
        this.setState({ predictions: typeof predictions === 'string' ? predictions : null });
      }
    } catch (e) {
      this.predictionsModel = null;
      if (!this.unmounted) this.setState({ predictions: null });
    }
  }

  handleAskAssistantLime = async () => {
    const { modelId, label, limeValues, dataTableProbs, pieData, explainedSampleId } = this.state;
    const { userRole } = this.props;
    if (!modelId || !limeValues || limeValues.length === 0) return;
    this.setState({ assistantLoading: true, assistantText: '' });
    try {
      const context = { dataTableProbs, pieData, sampleId: explainedSampleId };
      const resp = await requestAssistantExplainXAI({
        method: 'lime',
        modelId,
        label,
        explanation: limeValues,
        context,
        userId: userRole?.userId,
        isAdmin: userRole?.isAdmin,
      });
      if (!this.unmounted) this.setState({ assistantText: resp.text, assistantLoading: false });
    } catch (e) {
      console.error(e);
      if (!this.unmounted) this.setState({ assistantText: `Error: ${e.message}`, assistantLoading: false });
      notify.error(e, 'AI Assistant Error');
    }
  }

  handleContributionsChange = (checkedValues) => {
    this.setState({
      positiveChecked: checkedValues.includes('Positive'),
      negativeChecked: checkedValues.includes('Negative'),
    });
  }

  cancelRun() {
    if (this.runAbort) this.runAbort.abort();
    this.runAbort = null;
  }

  /** LIME Explain: the flow of the URL in flow mode, else the test-set sample. */
  runExplanation = async () => {
    const { modelId, sampleId, predictions } = this.state;
    if (!modelId) return;
    const { isFlowBased, predictionId, sampleId: flowSessionId } = getFlowParams();
    if (isFlowBased && !predictionId) {
      // A flow without a saved prediction: nothing the server can read it from
      notify.error(new Error('This flow has no saved prediction to explain'), 'LIME');
      return;
    }
    if (!isFlowBased) {
      const count = countSamples(predictions);
      if (!Number.isInteger(sampleId) || sampleId < 0 || (count !== null && sampleId >= count)) {
        notify.error(new Error(count !== null
          ? `Sample ID must be between 0 and ${count - 1} (the test set has ${count} samples)`
          : 'Enter a sample ID'), 'LIME');
        return;
      }
    }
    this.cancelRun();
    const controller = new AbortController();
    this.runAbort = controller;
    const { signal } = controller;
    this.setState({
      isRunning: true, progress: null, jobId: null, limeValues: [], pieData: [], dataTableProbs: [],
      assistantText: '', assistantLoading: false,
      explainedSampleId: isFlowBased ? flowSessionId : sampleId,
    });
    try {
      // LIME computes every feature: the slider only slices
      const [kind, config] = isFlowBased
        ? ['lime-flow', flowConfig(modelId, XAI_MAX_FEATURES)]
        : ['lime', { modelId, sampleId, numberFeature: XAI_MAX_FEATURES }];
      const { jobId } = await runXaiJob(kind, config, {
        signal,
        onQueued: (id) => this.setState({ jobId: id }),
        onProgress: (s) => { if (!signal.aborted) this.setState({ progress: typeof s.progress === 'number' ? s.progress : null }); },
      });
      const [values, probs] = await Promise.all([
        fetchXaiJobFile(jobId, XAI_FILES.limeConditions(this.state.label), { signal }),
        fetchXaiJobFile(jobId, XAI_FILES.instanceProbs, { signal }),
      ]);
      if (signal.aborted || this.unmounted) return;
      this.setState({
        isRunning: false,
        progress: null,
        limeValues: Array.isArray(values) ? values : [],
        ...probsToDisplay(probs),
      });
      if (!Array.isArray(values)) notify.warning('No LIME values', 'The explanation wrote no values');
    } catch (e) {
      if (isAbort(e) || signal.aborted) return;
      this.setState({ isRunning: false, progress: null });
      notify.error(e, 'LIME failed');
    }
  }

  render() {
    const {
      modelId, sampleId, maxDisplay, positiveChecked, negativeChecked, maskedFeatures, isRunning, progress,
      limeValues, pieData, dataTableProbs, predictions, explainedSampleId,
    } = this.state;
    const { models } = this.props;

    const modelsOptions = getFilteredModelsOptions(models);
    const selectFeaturesOptions = getFilteredFeaturesOptions(modelId, models);
    const { isFlowBased, sampleId: flowSessionId } = getFlowParams();

    const sampleCount = isFlowBased ? null : countSamples(predictions);
    const shownSample = explainedSampleId !== null ? explainedSampleId : (isFlowBased ? flowSessionId : sampleId);
    const sampleOutOfRange = !isFlowBased && sampleCount !== null && Number.isInteger(sampleId) && sampleId >= sampleCount;
    // Ground truth of the explained test-set sample (none for flows of a prediction)
    const sampleTrueLabel = (!isFlowBased && predictions && Number.isInteger(shownSample))
      ? getTrueLabel(modelId, predictions, shownSample)
      : '';

    const pieConfig = {
      appendPadding: 10,
      data: pieData,
      angleField: 'value',
      colorField: 'type',
      color: ({ type }) => (isMalwareType(type) ? colors.error : colors.primary),
      radius: 1,
      label: {
        type: 'inner',
        offset: '-50%',
        content: '{value}%',
        style: { textAlign: 'center', fontSize: 18, fill: '#fff' },
        autoRotate: false,
      },
      interactions: [{ type: 'element-highlight' }],
    };

    const toDisplayLime = filterContributions(limeValues, {
      valueKey: 'value', positive: positiveChecked, negative: negativeChecked, masked: maskedFeatures, max: maxDisplay,
    });

    const subTitle = isModelIdPresent() ?
      `Local Interpretable Model-Agnostic Explanations (LIME) of the model ${modelId}` :
      "Local Interpretable Model-Agnostic Explanations (LIME) of the models' predictions";

    return (
      <PageLayout pageTitle="LIME Explanations" pageSubTitle={subTitle} pageHelp={LIME_HELP}>
        <AccessNotice need="signin" action="run LIME explanations" />

        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Form layout="vertical" name="control-hooks">
            <Row gutter={24}>
              <Col xs={24} lg={12}>
                <Form.Item name="model" label="Model" required>
                  <Tooltip title="Select a model to perform LIME method.">
                    <ModelSelect models={modelsOptions}
                      placeholder="Select a model ..."
                      value={modelId}
                      disabled={isModelIdPresent()}
                      onChange={(value) => {
                        this.cancelRun();
                        this.predictionsModel = null;
                        this.setState({
                          label: value ? getLabelsListXAI(value)[1] : getLabelsListAppXAI()[1],
                          modelId: value,
                          isRunning: false,
                          jobId: null,
                          explainedSampleId: null,
                          limeValues: [],
                          pieData: [],
                          dataTableProbs: [],
                          predictions: null,
                          assistantText: '',
                          assistantLoading: false
                        }, () => { if (value && !isFlowBased) this.loadPredictions(value); });
                      }}
                    />
                  </Tooltip>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item
                  label={isFlowBased ? 'Flow (session ID)' : 'Sample ID'}
                  validateStatus={sampleOutOfRange ? 'error' : undefined}
                  help={sampleOutOfRange ? `The test set has ${sampleCount} samples (0 to ${sampleCount - 1})` : undefined}
                >
                  <Tooltip title={isFlowBased ? 'The flow of the prediction being explained' : 'Row of the test set to explain (from 0).'}>
                    {isFlowBased ? (
                      <Input style={{ width: '100%' }} value={flowSessionId ?? ''} disabled data-testid="lime-sample-id" />
                    ) : (
                      <InputNumber min={0} precision={0}
                        style={{ width: '100%' }} data-testid="lime-sample-id"
                        value={sampleId}
                        onChange={v => this.setState({ sampleId: v })}
                      />
                    )}
                  </Tooltip>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Features to display">
                  <Slider
                    marks={XAI_SLIDER_MARKS}
                    min={1} max={XAI_MAX_FEATURES}
                    value={maxDisplay}
                    onChange={v => this.setState({ maxDisplay: v })}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Contributions to display">
                  <Checkbox.Group
                    options={['Positive', 'Negative']}
                    value={[...(positiveChecked ? ['Positive'] : []), ...(negativeChecked ? ['Negative'] : [])]}
                    onChange={this.handleContributionsChange}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Feature(s) to mask">
                  <Select
                    mode="multiple"
                    style={{ width: '100%' }}
                    allowClear
                    placeholder="Select feature(s) ..."
                    value={maskedFeatures}
                    onChange={v => this.setState({ maskedFeatures: v || [] })}
                    optionLabelProp="label"
                    options={selectFeaturesOptions}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Form>
          <Flex gap={8} justify="flex-end" wrap="wrap" align="center">
            {isRunning && typeof progress === 'number' && (
              <Typography.Text type="secondary" data-testid="lime-progress">{`Explaining... ${progress}%`}</Typography.Text>
            )}
            <GatedButton need="admin" tooltip="Get AI explanation of LIME results"
              htmlType="button"
              onClick={this.handleAskAssistantLime}
              disabled={!modelId || limeValues.length === 0}
              loading={this.state.assistantLoading}
            >
              Ask Assistant
            </GatedButton>
            <GatedButton need="signin" type="primary" data-testid="lime-explain"
              onClick={this.runExplanation}
              disabled={isRunning || !modelId || sampleOutOfRange}
              loading={isRunning}
            >
              LIME Explain
            </GatedButton>
          </Flex>
        </Panel>

        <SectionTitle>Results</SectionTitle>

        <Row gutter={16}>
          <Col xs={24} lg={12}>
            <Panel
              data-testid="lime-chart"
              title="LIME Explanation"
              description="Local model explanation showing feature contributions to the prediction"
            >
              {toDisplayLime.length > 0 ? (
                <XaiBar data={toDisplayLime} valueKey="value" />
              ) : (
                isRunning
                  ? <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}><Spin /></div>
                  : <EmptyState description="Run LIME Explain to see the feature contributions" />
              )}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel
              data-testid="lime-prediction"
              title={isFlowBased ? `Prediction - Flow ${shownSample ?? ''}` : `Prediction - Sample ID ${shownSample ?? ''}`}
              description="Model's predicted probabilities for normal and malicious traffic classes"
            >
              {sampleTrueLabel && (
                <Alert
                  type={isMalwareType(sampleTrueLabel) ? 'error' : 'info'}
                  style={{ marginBottom: 16 }}
                  data-testid="lime-ground-truth"
                  message={<><strong>Ground truth</strong> {sampleTrueLabel}</>}
                />
              )}
              {pieData.length > 0 ? (
                <Row gutter={16} align="middle">
                  <Col xs={24} md={8}>
                    <Table
                      columns={COLUMNS_TABLE_PROBS}
                      dataSource={dataTableProbs}
                      pagination={false}
                      size="small"
                      data-testid="lime-probs"
                    />
                  </Col>
                  <Col xs={24} md={16} style={{ minWidth: 0 }} data-testid="lime-pie">
                    <Pie {...pieConfig} />
                  </Col>
                </Row>
              ) : (
                <EmptyState description="Run LIME Explain to see the predicted probabilities" />
              )}
            </Panel>

            <AssistantPanel
              text={this.state.assistantText}
              loading={this.state.assistantLoading}
              description="AI-generated explanation of the LIME results to help interpret the model's decision"
            />
          </Col>
        </Row>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ models }) => ({ models });

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
});

// HOC to inject userRole
const LimePageWithUserRole = (props) => {
  const userRole = useUserRole();
  // Wait for the sign-in state: the page decides on mount whether to run an explanation
  if (!userRole.isLoaded) return <div style={{ textAlign: 'center', padding: 64 }}><Spin size="large" /></div>;
  return <LimePage {...props} userRole={userRole} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(LimePageWithUserRole);
