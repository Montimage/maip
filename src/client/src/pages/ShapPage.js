import React, { Component } from 'react';
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { Spin, Table, Col, Row, Slider, Form, InputNumber, Checkbox, Select, Tooltip, Typography, Alert, Flex } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bar } from '../components/charts';
import { AccessNotice, EmptyState, GatedButton, ModelSelect, Panel, SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { useUserRole } from '../hooks/useUserRole';
import {
  requestAllModels,
  requestRunShap,
  requestXAIStatus,
  setXAIStatus,
} from "../actions";
import { requestAssistantExplainXAI } from "../api";
import { getFlowParams, runFlowAndPoll, flowConfig } from "../utils/xaiFlowHelpers";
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
import {
  SHAP_URL, COLUMNS_TOP_FEATURES, XAI_SLIDER_MARKS,
} from "../constants";

const { Option } = Select;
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
      isRunning: props.xaiStatus.isRunning,
      shapValues: [],
      isLabelEnabled: false,
      assistantText: '',
      assistantLoading: false,
    };
    this.handleContributionsChange = this.handleContributionsChange.bind(this);
    this.handleShapClick = this.handleShapClick.bind(this);
  }

  handleAskAssistantShap = async () => {
    const { modelId, label, shapValues, maxDisplay } = this.state;
    const { userRole } = this.props;
    if (!modelId || !shapValues || shapValues.length === 0) return;
    // Build concise explanation payload (top maxDisplay items)
    const topItems = shapValues.slice(0, maxDisplay);
    this.setState({ assistantLoading: true, assistantText: '' });
    try {
      const resp = await requestAssistantExplainXAI({
        method: 'shap',
        modelId,
        label,
        explanation: topItems,
        userId: userRole?.userId,
        isAdmin: userRole?.isAdmin,
      });
      this.setState({ 
        assistantText: resp.text, 
        assistantLoading: false,
      });
    } catch (e) {
      console.error(e);
      this.setState({ assistantText: `Error: ${e.message}`, assistantLoading: false });
      notify.error(e, 'AI Assistant Error');
    }
  }

  // Flow-based SHAP trigger
  async handleShapFlow(modelId, predictionId, sessionId) {
    const { maxDisplay } = this.state;
    this.setState({ isRunning: true, shapValues: [], isLabelEnabled: false });
    const payload = { shapFlowConfig: flowConfig(modelId, maxDisplay) };
    try {
      this.intervalId = await runFlowAndPoll({
        endpointUrl: `${SHAP_URL}/flow`,
        payload,
        fetchXAIStatus: this.props.fetchXAIStatus,
        setStatus: this.props.setXAIStatus,
        pollMs: 1000,
      });
    } catch (e) {
      this.setState({ isRunning: false });
      notify.error(e, 'SHAP failed');
      return;
    }
    if (this.unmounted) clearInterval(this.intervalId);
  }

  componentWillUnmount() {
    // Pages are left without a reload: stop polling the explanation status
    this.unmounted = true;
    clearInterval(this.intervalId);
  }

  async componentDidMount() {
    const modelId = getLastPath();
    const { sampleId: sampleIdParam, predictionId: predictionIdParam } = getFlowParams();
    if (isModelIdPresent()) {
      this.setState({ modelId, label: getLabelsListXAI(modelId)[1] });
      if (predictionIdParam && sampleIdParam !== null && this.props.userRole?.isSignedIn) {
        // Flow-based: auto-run SHAP for this instance (running SHAP needs a sign-in)
        await this.handleShapFlow(modelId, predictionIdParam, sampleIdParam);
      }
    }
    this.props.fetchAllModels();
  }

  handleContributionsChange(checkedValues) {
    const positiveChecked = checkedValues.includes('Positive');
    const negativeChecked = checkedValues.includes('Negative');
    this.setState({ positiveChecked, negativeChecked });
  };

  async componentDidUpdate(prevProps, prevState) {
    const { modelId, label, shapValues, maxDisplay } = this.state;
    const { xaiStatus } = this.props;

    if (prevState.label !== label && prevState.modelId === modelId) {
      await this.fetchNewValues(modelId, label);
    }

    if (prevProps.xaiStatus.isRunning === true && xaiStatus.isRunning === false) {
      if (xaiStatus.lastError) notify.error(new Error(xaiStatus.lastError), 'Explanation failed');
      // Clear any old polling interval if it exists
      if (this.intervalId) {
        clearInterval(this.intervalId);
        this.intervalId = null;
      }
      this.setState({ isRunning: false, isLabelEnabled: true });
      await this.fetchNewValues(modelId, label);
    }

    // Check if shapValues state is updated and clear the interval if it is
    if (prevState.shapValues !== shapValues && shapValues.length > 0) {
      this.setState({ isLabelEnabled: true });
      clearInterval(this.intervalId);
    }

    // In flow-based mode, if user changes 'Features to display', re-run SHAP for the new count
    const { predictionId: predictionIdParam, sampleId: sampleIdParam } = getFlowParams();
    if (
      predictionIdParam && sampleIdParam !== null && this.props.userRole?.isSignedIn &&
      prevState.maxDisplay !== maxDisplay &&
      !this.state.isRunning && modelId
    ) {
      await this.handleShapFlow(modelId, predictionIdParam, sampleIdParam);
    }
  }

  // Pay attention to re-render
  shouldComponentUpdate(nextProps, nextState) {
    const { models, xaiStatus } = this.props;
    const { modelId, label, shapValues, positiveChecked, negativeChecked, maxDisplay, maskedFeatures, assistantModalVisible, assistantLoading, assistantText } = this.state;

    return (
      models !== nextProps.models ||
      modelId !== nextState.modelId ||
      label !== nextState.label ||
      shapValues !== nextState.shapValues ||
      xaiStatus.isRunning !== nextProps.xaiStatus.isRunning ||
      assistantModalVisible !== nextState.assistantModalVisible ||
      assistantLoading !== nextState.assistantLoading ||
      assistantText !== nextState.assistantText ||
      (shapValues === nextState.shapValues &&
        (positiveChecked !== nextState.positiveChecked ||
          negativeChecked !== nextState.negativeChecked ||
          maxDisplay !== nextState.maxDisplay ||
          maskedFeatures !== nextState.maskedFeatures))
    );
  }

  async handleShapClick() {
    const { modelId, numberBackgroundSamples, numberExplainedSamples, maxDisplay } = this.state;
    
    this.setState({
      maskedFeatures: [],
      assistantText: '',
      assistantLoading: false,
      isRunning: true,
      shapValues: [],
      isLabelEnabled: false
    });
    
    // Use Redux action which handles queue-based processing
    // The saga will handle polling and updating status
    this.props.fetchRunShap(modelId, numberBackgroundSamples, numberExplainedSamples, maxDisplay);
  }

  async fetchNewValues(modelId, label) {
    const labelsList = getLabelsListXAI(this.state.modelId);
    const labelIndex = labelsList.indexOf(label);

    if (labelIndex === -1) {
      console.error(`[SHAP fetchNewValues] Invalid label: ${label}, labelsList:`, labelsList);
      return;
    }

    const shapValuesUrl = `${SHAP_URL}/explanations/${modelId}/${labelIndex}`;
    
    try {
      const shapValues = await fetch(shapValuesUrl).then(res => res.json());

      if (JSON.stringify(shapValues) !== JSON.stringify(this.state.shapValues)) {
        this.setState({ shapValues });
      }
    } catch (error) {
      console.error('[SHAP fetchNewValues] Error fetching SHAP values:', error);
    }
  }

  render() {
    const {
      modelId,
      maxDisplay,
      positiveChecked,
      negativeChecked,
      maskedFeatures,
      isRunning,
      shapValues,
    } = this.state;
    const { models } = this.props;

    const modelsOptions = getFilteredModelsOptions(models);
    const params = new URLSearchParams(window.location.search);
    // Check if this is from prediction context (either has predictionId or fromPrediction flag)
    const isFlowBased = !!(params.get('predictionId') || params.get('fromPrediction'));
    const sampleIdParam = params.get('sampleId');
    const features = isModelIdPresent() ?
                      getFilteredFeaturesModel(modelId) : getFilteredFeatures();
    getFilteredFeatures();
    const selectFeaturesOptions = getFilteredFeaturesOptions(modelId, models);
    const numberFeatures = getNumberFeatures(modelId, models);
    const labelsList = isModelIdPresent() ?
                        getLabelsListXAI(modelId) : getLabelsListAppXAI();
    const labelsOptions = labelsList
      .filter(label => label.trim() !== "")  // filter out empty or whitespace-only labels
      .map(label => ({
        value: label,
        label: label,
      }));

    const filteredValuesShap = shapValues.filter((d) => {
      if (d.importance_value > 0 && positiveChecked) return true;
      if (d.importance_value < 0 && negativeChecked) return true;
      return false;
    });

    const filteredMaskedShap = filteredValuesShap.filter(obj =>
      !maskedFeatures.some(feature => obj.feature.includes(feature)));
    const toDisplayShap = filteredMaskedShap.slice(0, maxDisplay);

    const shapValuesBarConfig = {
      data: toDisplayShap,
      isStack: true,
      xField: 'importance_value',
      yField: 'feature',
      //seriesField: 'feature',
      label: false,
      color: (d) => {
        return d.importance_value > 0 ? "#0693e3" : "#EB144C";
      },
      barStyle: (d) => {
        return {
          /* https://casesandberg.github.io/react-color/ */
          //color: d.importance_value > 0 ? "#0693e3" : "#EB144C",
          fill: d.importance_value > 0 ? "#0693e3" : "#EB144C"
        };
      },
      legend: false,
      tooltip: {
        showMarkers: false,
        customItems: (items) => {
          return items.map((it) => {
            const val = it?.data?.importance_value ?? 0;
            return {
              ...it,
              color: val > 0 ? '#0693e3' : '#EB144C',
            };
          });
        },
      },
      interactions: [],
    };

    const topFeatures = toDisplayShap.map((item, index) => ({
        key: index + 1,
        name: item.feature,
        description: features[item.feature]?.description || 'N/A',
    }));

    const subTitle = isModelIdPresent() ?
      `SHapley Additive exPlanations (SHAP) of the model ${modelId}` :
      "SHapley Additive exPlanations (SHAP) of the models' predictions";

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
                        if (value) {
                          this.setState({ label: getLabelsListXAI(value)[1] });
                        } else {
                          this.setState({ label: getLabelsListAppXAI()[1] });
                        }
                        this.setState({
                          modelId: value,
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
                          <InputNumber min={1} style={{ width: '100%' }}
                            value={this.state.numberBackgroundSamples}
                            onChange={v => this.setState({
                              numberBackgroundSamples: v,
                              shapValues: [],
                              isLabelEnabled: false
                            })}
                          />
                        </Tooltip>
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item label="Explained samples">
                        <Tooltip title="Select number of samples to be explained (maximum is the length of the testing dataset).">
                          <InputNumber min={1} style={{ width: '100%' }}
                            value={this.state.numberExplainedSamples}
                            onChange={v => this.setState({
                              numberExplainedSamples: v,
                              shapValues: [],
                              isLabelEnabled: false
                            })}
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
                    min={1} max={30}
                    value={this.state.maxDisplay}
                    onChange={v => this.setState({ maxDisplay: v })}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Contributions to display">
                  <Checkbox.Group
                    options={['Positive', 'Negative']}
                    defaultValue={['Positive', 'Negative']}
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
                    value={this.state.maskedFeatures}
                    onChange={v => this.setState({ maskedFeatures: v })}
                    optionLabelProp="label"
                    options={selectFeaturesOptions}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Form>
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="SHAP with many background or explained samples can take hours: start with 10-30."
          />
          <Flex gap={8} justify="flex-end" wrap="wrap">
            <GatedButton need="admin" tooltip="Get AI explanation of SHAP results"
              htmlType="button"
              onClick={() => this.handleAskAssistantShap()}
              disabled={!this.state.modelId || this.state.shapValues.length === 0}
              loading={this.state.assistantLoading}
            >
              Ask Assistant
            </GatedButton>
            <GatedButton need="signin" type="primary"
              onClick={this.handleShapClick}
              disabled={isRunning || !this.state.modelId}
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
              title={`Feature Importances${isFlowBased && sampleIdParam ? ` - Flow sample ID ${sampleIdParam}` : ''}`}
              description="Average impact of each feature on model predictions across the complete dataset"
              extra={
              <Tooltip title="Select a label">
                <Select
                  value={this.state.label}
                  placeholder="Select a label ..."
                  onChange={v => this.setState({ label: v })}
                  disabled={!this.state.modelId || !this.state.isLabelEnabled}
                  filterOption={(input, option) => (option?.value ?? '').includes(input)}
                  style={{ width: 200 }}
                  options={labelsOptions}
                >
                  {labelsOptions.map((header) => (
                    <Option key={header} value={header}>
                      {header}
                    </Option>
                  ))}
                </Select>
              </Tooltip>
              }
            >
              {toDisplayShap.length > 0 ? (
                <>
                  <Typography.Text strong style={{ display: 'block', textAlign: 'center' }}>
                    {`Average impact on predicting the ${this.state.label} label`}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ display: 'block', textAlign: 'center' }}>
                    Total number of features: {numberFeatures}
                  </Typography.Text>
                  <Bar {...shapValuesBarConfig}/>
                  <Typography.Text strong style={{ display: 'block', textAlign: 'center', marginTop: 8 }}>
                    Mean absolute SHAP value
                  </Typography.Text>
                </>
              ) : (
                <EmptyState description="Run SHAP Explain to see the feature importances" />
              )}
            </Panel>
          </Col>
          
          <Col xs={24} lg={12}>
            <Panel
              title={`Top ${maxDisplay} most important features`}
              description="Details of the most influential features with their technical descriptions"
            >
              <Table dataSource={topFeatures} columns={COLUMNS_TOP_FEATURES}
                size="small"
              />
            </Panel>
            
            {/* AI Assistant Explanation Card - Right Side */}
            {(this.state.assistantText || this.state.assistantLoading) && (
              <Panel
                title="AI Assistant Explanation"
                description="AI-generated explanation of the SHAP results to help interpret feature importance"
              >
                {this.state.assistantLoading ? (
                  <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                    <Spin size="large" />
                  </div>
                ) : (
                  <>
                    <div className="assistant-markdown">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {this.state.assistantText || ''}
                      </ReactMarkdown>
                    </div>
                  </>
                )}
              </Panel>
            )}
          </Col>
        </Row>
      </PageLayout>
    );
  }
}

const mapPropsToStates = ({ models, xaiStatus }) => ({
  models, xaiStatus,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchXAIStatus: () => dispatch(requestXAIStatus()),
  setXAIStatus: (status) => dispatch(setXAIStatus(status)),
  fetchRunShap: (modelId, numberBackgroundSamples, numberExplainedSamples, maxDisplay) =>
    dispatch(requestRunShap({ modelId, numberBackgroundSamples, numberExplainedSamples, maxDisplay })),
});

// HOC to inject userRole
const ShapPageWithUserRole = (props) => {
  const userRole = useUserRole();
  // Wait for the sign-in state: the page decides on mount whether to run an explanation
  if (!userRole.isLoaded) return <div style={{ textAlign: 'center', padding: 64 }}><Spin size="large" /></div>;
  return <ShapPage {...props} userRole={userRole} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(ShapPageWithUserRole);