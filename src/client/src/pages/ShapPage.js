import React, { Component } from 'react';
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { Spin, Table, Col, Row, Slider, Form, InputNumber, Checkbox, Select, Tooltip, Typography, Alert, Flex } from 'antd';
import { AccessNotice, EmptyState, GatedButton, ModelSelect, Panel, SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { useUserRole } from '../hooks/useUserRole';
import { requestAllModels } from "../actions";
import { requestAssistantExplainXAI } from "../api";
import { getFlowParams, flowConfig } from "../utils/xaiFlowHelpers";
import { isAbort } from "../utils/jobs";
import { runXaiJob, fetchXaiJobFile, filterContributions, XAI_FILES, XAI_MAX_FEATURES } from "../utils/xaiJobs";
import XaiBar from './xai/XaiBar';
import AssistantPanel from './xai/AssistantPanel';
import {
  getFilteredModelsOptions,
  getFilteredFeatures,
  getLastPath, isModelIdInPath,
  getFilteredFeaturesOptions,
  getNumberFeatures,
  getLabelsListXAI,
  getLabelsListAppXAI,
  getFilteredFeaturesModel,
} from "../utils";
import { COLUMNS_TOP_FEATURES, XAI_SLIDER_MARKS } from "../constants";

const isModelIdPresent = () => isModelIdInPath("shap");

const SHAP_HELP = (
  <>
    <Typography.Paragraph>
      <strong>SHapley Additive exPlanations (SHAP)</strong> uses Shapley values from cooperative game theory to
      quantify each feature's contribution to a prediction: the average marginal contribution of the feature
      across all possible feature combinations. It is model-agnostic and theoretically sound.
    </Typography.Paragraph>
    <Typography.Paragraph style={{ marginBottom: 0 }}>
      Choose how many training samples form the background and how many test samples are explained, then
      run SHAP Explain. Results show the average impact of each feature per label.
    </Typography.Paragraph>
  </>
);

class ShapPage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      label: getLabelsListAppXAI()[1],
      numberBackgroundSamples: 20,
      numberExplainedSamples: 1,
      maxDisplay: 10,
      positiveChecked: true,
      negativeChecked: true,
      maskedFeatures: [],
      isRunning: false,
      progress: null,
      jobId: null, // queued job whose results are shown
      shapValues: [],
      isLabelEnabled: false,
      assistantText: '',
      assistantLoading: false,
    };
  }

  componentDidMount() {
    const { isFlowBased, predictionId } = getFlowParams();
    if (isModelIdPresent()) {
      const modelId = getLastPath();
      this.setState({ modelId, label: getLabelsListXAI(modelId)[1] }, () => {
        // Flow of a prediction: explain it at once (running SHAP needs a sign-in)
        if (isFlowBased && predictionId && this.props.userRole?.isSignedIn) this.runExplanation();
      });
    }
    this.props.fetchAllModels();
  }

  componentWillUnmount() {
    // Pages are left without a reload: stop following the job
    this.unmounted = true;
    if (this.runAbort) this.runAbort.abort();
  }

  componentDidUpdate(prevProps, prevState) {
    const { label, modelId, jobId } = this.state;
    if (prevState.label !== label && prevState.modelId === modelId && jobId) {
      this.loadValues(jobId, label);
    }
  }

  handleAskAssistantShap = async () => {
    const { modelId, label, shapValues, maxDisplay } = this.state;
    const { userRole } = this.props;
    if (!modelId || !shapValues || shapValues.length === 0) return;
    this.setState({ assistantLoading: true, assistantText: '' });
    try {
      const resp = await requestAssistantExplainXAI({
        method: 'shap',
        modelId,
        label,
        explanation: shapValues.slice(0, maxDisplay),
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

  /** Stop following the running explanation (model change, new run, unmount). */
  cancelRun() {
    if (this.runAbort) this.runAbort.abort();
    this.runAbort = null;
  }

  /** SHAP Explain: the flow of the URL in flow mode, else global SHAP on the test set. */
  runExplanation = async () => {
    const { modelId, numberBackgroundSamples, numberExplainedSamples, maxDisplay } = this.state;
    if (!modelId) return;
    const { isFlowBased, predictionId } = getFlowParams();
    if (isFlowBased && !predictionId) {
      notify.error(new Error('This flow has no saved prediction to explain'), 'SHAP');
      return;
    }
    this.cancelRun();
    const controller = new AbortController();
    this.runAbort = controller;
    const { signal } = controller;
    this.setState({
      maskedFeatures: [], assistantText: '', assistantLoading: false,
      isRunning: true, progress: null, jobId: null, shapValues: [], isLabelEnabled: false,
    });
    try {
      // Flows: compute the slider's maximum once, the slider then only slices
      const [kind, config] = isFlowBased
        ? ['shap-flow', flowConfig(modelId, XAI_MAX_FEATURES)]
        : ['shap', { modelId, numberBackgroundSamples, numberExplainedSamples, maxDisplay }];
      const { jobId } = await runXaiJob(kind, config, {
        signal,
        onQueued: (id) => this.setState({ jobId: id }),
        onProgress: (s) => { if (!signal.aborted) this.setState({ progress: typeof s.progress === 'number' ? s.progress : null }); },
      });
      await this.loadValues(jobId, this.state.label, signal);
      if (!signal.aborted) this.setState({ isRunning: false, isLabelEnabled: true, progress: null });
    } catch (e) {
      if (isAbort(e) || signal.aborted) return;
      this.setState({ isRunning: false, progress: null });
      notify.error(e, 'SHAP failed');
    }
  }

  /** SHAP values of a finished job for a label. */
  async loadValues(jobId, label, signal) {
    const labelsList = getLabelsListXAI(this.state.modelId);
    if (labelsList.indexOf(label) <= 0) return; // '' (no values for the normal class)
    try {
      const values = await fetchXaiJobFile(jobId, XAI_FILES.shapValues(label), { signal });
      if (signal && signal.aborted) return;
      if (this.unmounted || jobId !== this.state.jobId) return;
      if (!Array.isArray(values)) {
        notify.warning('No SHAP values', `The explanation wrote no values for the ${label} label`);
        this.setState({ shapValues: [] });
        return;
      }
      this.setState({ shapValues: values });
    } catch (error) {
      if (isAbort(error)) return;
      notify.error(error, 'Could not load the SHAP values');
    }
  }

  render() {
    const {
      modelId, maxDisplay, positiveChecked, negativeChecked, maskedFeatures, isRunning, shapValues, progress,
    } = this.state;
    const { models } = this.props;

    const modelsOptions = getFilteredModelsOptions(models);
    const { isFlowBased, sampleId: sampleIdParam } = getFlowParams();
    const features = isModelIdPresent() ? getFilteredFeaturesModel(modelId) : getFilteredFeatures();
    const selectFeaturesOptions = getFilteredFeaturesOptions(modelId, models);
    const numberFeatures = getNumberFeatures(modelId, models);
    const labelsList = isModelIdPresent() ? getLabelsListXAI(modelId) : getLabelsListAppXAI();
    const labelsOptions = labelsList
      .filter(label => label.trim() !== "")
      .map(label => ({ value: label, label }));

    const toDisplayShap = filterContributions(shapValues, {
      valueKey: 'importance_value', positive: positiveChecked, negative: negativeChecked, masked: maskedFeatures, max: maxDisplay,
    });

    const topFeatures = toDisplayShap.map((item, index) => ({
      key: index + 1,
      name: item.feature,
      description: (features && features[item.feature]?.description) || 'N/A',
    }));

    const subTitle = isModelIdPresent() ?
      `SHapley Additive exPlanations (SHAP) of the model ${modelId}` :
      "SHapley Additive exPlanations (SHAP) of the models' predictions";

    // Flow mode: signed SHAP values of one flow; global mode: mean |SHAP value| over test samples
    const chartTitle = isFlowBased
      ? `Feature Contributions${sampleIdParam ? ` - Flow sample ID ${sampleIdParam}` : ''}`
      : 'Feature Importances';
    const chartDescription = isFlowBased
      ? "Contribution of each feature to the model's malicious score for this flow"
      : 'Average impact of each feature on the model predictions across the explained test samples';
    const chartHeading = isFlowBased
      ? `Impact on predicting the ${this.state.label} label for this flow`
      : `Average impact on predicting the ${this.state.label} label`;
    const axisLabel = isFlowBased ? 'SHAP value (impact on the malicious score)' : 'Mean absolute SHAP value';

    return (
      <PageLayout pageTitle="SHAP Explanations" pageSubTitle={subTitle} pageHelp={SHAP_HELP}>
        <AccessNotice need="signin" action="run SHAP explanations" />

        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Form layout="vertical" name="control-hooks">
            <Row gutter={24}>
              <Col xs={24} lg={12}>
                <Form.Item name="model" label="Model" required>
                  <Tooltip title="Select a model to perform SHAP method.">
                    <ModelSelect models={modelsOptions}
                      placeholder="Select a model ..."
                      value={this.state.modelId}
                      disabled={isModelIdPresent()}
                      onChange={(value) => {
                        this.cancelRun();
                        this.setState({
                          label: value ? getLabelsListXAI(value)[1] : getLabelsListAppXAI()[1],
                          modelId: value,
                          isRunning: false,
                          jobId: null,
                          shapValues: [],
                          isLabelEnabled: false,
                          assistantText: '',
                          assistantLoading: false
                        });
                      }}
                    />
                  </Tooltip>
                </Form.Item>
              </Col>
              {!isFlowBased && (
                <Col xs={24} lg={12}>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item label="Background samples">
                        <Tooltip title="Select number of samples used for producing explanations (maximum is the length of the training dataset).">
                          <InputNumber min={1} style={{ width: '100%' }} data-testid="shap-background"
                            value={this.state.numberBackgroundSamples}
                            onChange={v => this.setState({ numberBackgroundSamples: v })}
                          />
                        </Tooltip>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item label="Explained samples">
                        <Tooltip title="Select number of samples to be explained (maximum is the length of the testing dataset).">
                          <InputNumber min={1} style={{ width: '100%' }} data-testid="shap-explained"
                            value={this.state.numberExplainedSamples}
                            onChange={v => this.setState({ numberExplainedSamples: v })}
                          />
                        </Tooltip>
                      </Form.Item>
                    </Col>
                  </Row>
                </Col>
              )}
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
          {!isFlowBased && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message="SHAP with many background or explained samples can take hours: start with 10-30."
            />
          )}
          <Flex gap={8} justify="flex-end" wrap="wrap" align="center">
            {isRunning && typeof progress === 'number' && (
              <Typography.Text type="secondary" data-testid="shap-progress">{`Explaining... ${progress}%`}</Typography.Text>
            )}
            <GatedButton need="admin" tooltip="Get AI explanation of SHAP results"
              htmlType="button"
              onClick={this.handleAskAssistantShap}
              disabled={!modelId || shapValues.length === 0}
              loading={this.state.assistantLoading}
            >
              Ask Assistant
            </GatedButton>
            <GatedButton need="signin" type="primary" data-testid="shap-explain"
              onClick={this.runExplanation}
              disabled={isRunning || !modelId}
              loading={isRunning}
            >
              SHAP Explain
            </GatedButton>
          </Flex>
        </Panel>

        <SectionTitle>Results</SectionTitle>

        <Row gutter={16}>
          <Col xs={24} lg={12}>
            <Panel
              data-testid="shap-chart"
              title={chartTitle}
              description={chartDescription}
              extra={
              <Tooltip title="Select a label">
                <Select
                  value={this.state.label}
                  placeholder="Select a label ..."
                  onChange={v => this.setState({ label: v })}
                  disabled={!modelId || !this.state.isLabelEnabled}
                  style={{ width: 200 }}
                  options={labelsOptions}
                />
              </Tooltip>
              }
            >
              {toDisplayShap.length > 0 ? (
                <>
                  <Typography.Text strong style={{ display: 'block', textAlign: 'center' }}>
                    {chartHeading}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ display: 'block', textAlign: 'center' }}>
                    Total number of features: {numberFeatures}
                  </Typography.Text>
                  <XaiBar data={toDisplayShap} valueKey="importance_value" />
                  <Typography.Text strong style={{ display: 'block', textAlign: 'center', marginTop: 8 }}>
                    {axisLabel}
                  </Typography.Text>
                </>
              ) : (
                isRunning
                  ? <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}><Spin /></div>
                  : <EmptyState description="Run SHAP Explain to see the feature importances" />
              )}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel
              data-testid="shap-top-features"
              title={`Top ${maxDisplay} most important features`}
              description="Details of the most influential features with their technical descriptions"
            >
              <Table dataSource={topFeatures} columns={COLUMNS_TOP_FEATURES} size="small" />
            </Panel>

            <AssistantPanel
              text={this.state.assistantText}
              loading={this.state.assistantLoading}
              description="AI-generated explanation of the SHAP results to help interpret feature importance"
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
const ShapPageWithUserRole = (props) => {
  const userRole = useUserRole();
  // Wait for the sign-in state: the page decides on mount whether to run an explanation
  if (!userRole.isLoaded) return <div style={{ textAlign: 'center', padding: 64 }}><Spin size="large" /></div>;
  return <ShapPage {...props} userRole={userRole} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(ShapPageWithUserRole);
