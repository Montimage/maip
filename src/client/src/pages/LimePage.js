import React, { Component } from 'react';
import { connect } from 'react-redux';
import PageLayout from '../components/PageLayout';
import { Spin, Table, Col, Row, Slider, Form, InputNumber, Checkbox, Select, Tooltip, Alert, Flex, Typography } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bar, Pie } from '../components/charts';
import { AccessNotice, EmptyState, GatedButton, ModelSelect, Panel, SectionTitle } from '../components/ui';
import notify from '../utils/notify';
import { colors } from '../theme';
import { useUserRole } from '../hooks/useUserRole';
import {
  requestAllModels,
  requestRunLime,
  requestXAIStatus,
  setXAIStatus,
} from "../actions";
import { requestPredictionsModel, requestAssistantExplainXAI } from "../api";
import {
  getFilteredFeaturesOptions,
  getFilteredModelsOptions,
  getLastPath, isModelIdInPath,
  getLabelsListXAI,
  getLabelsListAppXAI,
  getTrueLabel
} from "../utils";
import { getFlowParams, fetchInstanceProbs, runFlowAndPoll, flowConfig } from "../utils/xaiFlowHelpers";
import {
  AD_OUTPUT_LABELS,
  SERVER_URL,
  LIME_URL, XAI_SLIDER_MARKS, COLUMNS_TABLE_PROBS,
} from "../constants";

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

class LimePage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      modelId: null,
      label: getLabelsListAppXAI()[1],
      sampleId: 5,
      numberSamples: 10,
      maxDisplay: 15,
      positiveChecked: true,
      negativeChecked: true,
      maskedFeatures: [],
      pieData: [],
      dataTableProbs: [],
      isRunning: props.xaiStatus.isRunning,
      limeValues: [],
      isLabelEnabled: false,
      predictions: null,
      assistantText: '',
      assistantLoading: false,
    };
    this.handleContributionsChange = this.handleContributionsChange.bind(this);
    this.handleLimeClick = this.handleLimeClick.bind(this);
  }

  handleAskAssistantLime = async () => {
    const { modelId, label, limeValues, dataTableProbs, pieData, sampleId } = this.state;
    const { userRole } = this.props;
    if (!modelId || !limeValues || limeValues.length === 0) return;
    this.setState({ assistantLoading: true, assistantText: '' });
    try {
      const context = { dataTableProbs, pieData, sampleId };
      const resp = await requestAssistantExplainXAI({
        method: 'lime',
        modelId,
        label,
        explanation: limeValues,
        context,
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

  async componentDidMount() {
    const modelId = getLastPath();
    // read optional sampleId from query string
    const { sampleId: sampleIdParam, predictionId: predictionIdParam } = getFlowParams();
    const sampleIdFromQuery = sampleIdParam !== null ? parseInt(sampleIdParam, 10) : null;
    if (isModelIdPresent()) {
      this.setState({ modelId, label: getLabelsListXAI(modelId)[1] });
      // Only fetch test-set predictions for non flow-based mode
      if (!predictionIdParam) {
        const predictions = await requestPredictionsModel(modelId);
        this.setState({ predictions });
      }
      if (Number.isInteger(sampleIdFromQuery)) {
        // Apply the sampleId; auto-run LIME only for signed-in users (running LIME needs a sign-in)
        this.setState({ sampleId: sampleIdFromQuery }, async () => {
          if (this.props.userRole?.isSignedIn) await this.handleLimeClick();
        });
      }
    }
    this.props.fetchAllModels();
  }

  componentWillUnmount() {
    // Pages are left without a reload: stop polling the explanation status
    clearInterval(this.intervalId);
  }

  handleContributionsChange(checkedValues){
    const positiveChecked = checkedValues.includes('Positive');
    const negativeChecked = checkedValues.includes('Negative');
    this.setState({ positiveChecked, negativeChecked });
  };

  async componentDidUpdate(prevProps, prevState) {
    const { modelId, label, limeValues, sampleId } = this.state;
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
      // If flow-based (predictionId present), fetch instance probabilities for pie chart
      const { predictionId: predictionIdParam } = getFlowParams();
      if (predictionIdParam && (!this.state.dataTableProbs || this.state.dataTableProbs.length === 0)) {
        try {
          const probs = await fetchInstanceProbs({ serverUrl: SERVER_URL, modelId });
          if (probs) {
            const malware = Number(probs.malware || 0);
            const normal = Number(probs.normal || Math.max(0, 1 - malware));
            const dataTableProbs = [
              { key: 0, label: 'Normal traffic', probability: normal.toFixed(6) },
              { key: 1, label: 'Malware traffic', probability: malware.toFixed(6) },
            ];
            const pieData = [
              { type: 'Normal', value: parseFloat((normal * 100).toFixed(2)) },
              { type: 'Malware', value: parseFloat((malware * 100).toFixed(2)) },
            ];
            this.setState({ dataTableProbs, pieData });
          }
        } catch (e) {
          // ignore errors fetching instance probs
        }
      }
    }

    // Check if limeValues state is updated and clear the interval if it is
    if (prevState.limeValues !== limeValues && limeValues.length > 0) {
      this.setState({ isLabelEnabled: true });
      clearInterval(this.intervalId);
    }

    if (prevState.sampleId !== sampleId || prevState.modelId !== modelId) {
      if (modelId) {
        const predictions = await requestPredictionsModel(modelId);
        this.setState({ predictions });
      } else {
        this.setState({ predictions: null });
      }
    }
  }

  // Pay attention to re-render
  shouldComponentUpdate(nextProps, nextState) {
    const { models, xaiStatus } = this.props;
    const { modelId, label, limeValues, positiveChecked, negativeChecked, maxDisplay, maskedFeatures, assistantLoading, assistantText } = this.state;
    return (
      models !== nextProps.models ||
      modelId !== nextState.modelId ||
      label !== nextState.label ||
      limeValues !== nextState.limeValues ||
      xaiStatus.isRunning !== nextProps.xaiStatus.isRunning ||
      assistantLoading !== nextState.assistantLoading ||
      assistantText !== nextState.assistantText ||
      (limeValues === nextState.limeValues &&
        (positiveChecked !== nextState.positiveChecked ||
          negativeChecked !== nextState.negativeChecked ||
          maxDisplay !== nextState.maxDisplay ||
          maskedFeatures !== nextState.maskedFeatures))
    );
  }

  async handleLimeClick() {
    const { modelId, sampleId, maxDisplay } = this.state;
    const { predictionId: predictionIdParam, isFlowBased } = getFlowParams();

    if (isFlowBased) {
      // A flow of a prediction: explain that flow (the server reads it from the prediction), not a
      // row of the model's test set
      if (!predictionIdParam) {
        notify.error(new Error('This flow has no saved prediction to explain'), 'LIME');
        return;
      }
      clearInterval(this.intervalId);
      this.setState({ isRunning: true, limeValues: [], pieData: [], dataTableProbs: [], isLabelEnabled: false, predictions: null });
      try {
        this.intervalId = await runFlowAndPoll({
          endpointUrl: `${LIME_URL}/flow`,
          payload: { limeFlowConfig: flowConfig(modelId, maxDisplay) },
          fetchXAIStatus: this.props.fetchXAIStatus,
          setStatus: this.props.setXAIStatus,
          pollMs: 1000,
        });
      } catch (e) {
        this.setState({ isRunning: false });
        notify.error(e, 'LIME failed');
      }
      return;
    }

    // Only fetch test-set predictions for non flow-based mode
    const predictions = predictionIdParam ? null : await requestPredictionsModel(modelId);

    this.setState({
      isRunning: true,
      limeValues: [],
      pieData: [],
      dataTableProbs: [],
      isLabelEnabled: false,
      predictions
    });

    // Use Redux action which handles queue-based processing
    // The saga will handle polling and updating status
    this.props.fetchRunLime(modelId, sampleId, maxDisplay);

    // TODO: refactor code ?
    try {
      const predictedProbsResponse = await fetch(`${SERVER_URL}/api/models/${modelId}/probabilities`, {
        method: 'GET',
      });
      const predictedProbsData = await predictedProbsResponse.json();
      const predictedProbs = predictedProbsData.probs;
      const linesProbs = predictedProbs.split('\n');
      const dataProbs = linesProbs.slice(1).map(line => line.split(','));
      const yProbs = dataProbs.map(row => row.map(val => parseFloat(val)));

    let dataTableProbs = [];
    let pieData = [];
    dataTableProbs = [
      {
        key: 0,
        label: 'Normal traffic',
        probability: yProbs[sampleId] ? yProbs[sampleId][0].toFixed(6) : '-'
      },
      {
        key: 1,
        label: 'Malware traffic',
        probability: yProbs[sampleId] ? yProbs[sampleId][1].toFixed(6) : '-'
      }
    ];

    pieData = yProbs[sampleId] ? yProbs[sampleId].map((prob, i) => {
      const percentage = parseFloat((prob * 100).toFixed(2));
      return {
        type: `${AD_OUTPUT_LABELS[i]}`,
        value: percentage,
      };
    }) : [];

      this.setState({
        pieData: pieData,
        dataTableProbs: dataTableProbs,
      });
    } catch (error) {
      console.error('[LIME] Error fetching predicted probabilities:', error);
      // Continue without probabilities - LIME can still work
    }
  }

  async fetchNewValues(modelId, label) {
    const labelsList = getLabelsListXAI(this.state.modelId);
    const labelIndex = labelsList.indexOf(label);

    if (labelIndex === -1) {
      console.error(`[LIME fetchNewValues] Invalid label: ${label}, labelsList:`, labelsList);
      return;
    }

    const limeValuesUrl = `${LIME_URL}/explanations/${modelId}/${labelIndex}`;
    
    try {
      const limeValues = await fetch(limeValuesUrl).then(res => res.json());

      if (JSON.stringify(limeValues) !== JSON.stringify(this.state.limeValues)) {
        this.setState({ limeValues });
      }
    } catch (error) {
      console.error('[LIME fetchNewValues] Error fetching LIME values:', error);
    }
  }

  render() {
    const {
      modelId,
      sampleId,
      maxDisplay,
      positiveChecked,
      negativeChecked,
      maskedFeatures,
      isRunning,
      limeValues,
      pieData,
      dataTableProbs,
      predictions,
    } = this.state;
    const { models, } = this.props;

    const modelsOptions = getFilteredModelsOptions(models);
    const selectFeaturesOptions = getFilteredFeaturesOptions(modelId, models);

    // Check if this is from prediction context (either has predictionId or fromPrediction flag)
    const urlParams = new URLSearchParams(window.location.search);
    const isFlowBased = !!(urlParams.get('predictionId') || urlParams.get('fromPrediction'));
    
    let sampleTrueLabel = "";
    if (!isFlowBased && predictions && Number.isInteger(sampleId) && sampleId >= 0) {
      sampleTrueLabel = getTrueLabel(modelId, predictions, sampleId);
    }

    const pieConfig = {
      appendPadding: 10,
      data: pieData,
      angleField: 'value',
      colorField: 'type',
      color: ({ type }) => {
        // Check if the type indicates malware/attack (case-insensitive)
        const typeLower = String(type).toLowerCase();
        const isMalware = typeLower.includes('malware') || 
                         typeLower.includes('attack') || 
                         typeLower.includes('ddos') ||
                         typeLower.includes('malicious') ||
                         type === '1';
        return isMalware ? colors.error : colors.primary;
      },
      radius: 1,
      label: {
        type: 'inner',
        offset: '-50%',
        content: '{value}%',
        style: {
          textAlign: 'center',
          fontSize: 18,
          fill: '#fff',
        },
        autoRotate: false,
      },
      interactions: [{ type: 'element-highlight' }],
    };

    //const sortedValuesLime = limeValues.slice().sort((a, b) => b.value - a.value);
    //const notZeroSortedValuesLime = sortedValuesLime.filter(d => d.value !== 0);
    const filteredValuesLime = limeValues.filter((d) => {
      if (d.value > 0 && positiveChecked) return true;
      if (d.value < 0 && negativeChecked) return true;
      return false;
    });

    const filteredMaskedValuesLime = filteredValuesLime.filter(obj =>
      !maskedFeatures.some(feature => obj.feature.includes(feature)));

    const limeValuesBarConfig = {
      data: filteredMaskedValuesLime.slice(0, maxDisplay),
      isStack: true,
      xField: 'value',
      yField: 'feature',
      //seriesField: "value",
      label: false,
      color: (d) => {
        return d.value > 0 ? "#0693e3" : "#EB144C";
      },
      barStyle: (d) => {
        return {
          /* https://casesandberg.github.io/react-color/ */
          //color: d.value > 0 ? "#0693e3" : "#EB144C",
          fill: d.value > 0 ? "#0693e3" : "#EB144C"
        };
      },
      legend: false,
      tooltip: {
        showMarkers: false,
        customItems: (items) => {
          return items.map((it) => {
            const val = it?.data?.value ?? 0;
            return {
              ...it,
              color: val > 0 ? '#0693e3' : '#EB144C',
            };
          });
        },
      },
      interactions: [],
    };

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
                          limeValues: [],
                          pieData: [],
                          dataTableProbs: [],
                          isLabelEnabled: false,
                          predictions: null,
                          assistantText: '',
                          assistantLoading: false
                        });
                      }}
                    />
                  </Tooltip>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Sample ID">
                  <Tooltip title="Select a sample to be explained.">
                    <InputNumber min={1} defaultValue={6} style={{ width: '100%' }}
                      value={this.state.sampleId}
                      onChange={v => this.setState({
                        sampleId: v,
                        limeValues: [],
                        pieData: [],
                        dataTableProbs: [],
                        isLabelEnabled: false
                      })}
                    />
                  </Tooltip>
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item label="Features to display">
                  <Slider
                    marks={XAI_SLIDER_MARKS}
                    min={1} max={30}
                    value={maxDisplay}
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
                    onChange={v => this.setState({ maskedFeatures: v })}
                    optionLabelProp="label"
                    options={selectFeaturesOptions}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Form>
          <Flex gap={8} justify="flex-end" wrap="wrap">
            <GatedButton need="admin" tooltip="Get AI explanation of LIME results"
              htmlType="button"
              onClick={() => this.handleAskAssistantLime()}
              disabled={!this.state.modelId || this.state.limeValues.length === 0}
              loading={this.state.assistantLoading}
            >
              Ask Assistant
            </GatedButton>
            <GatedButton need="signin" type="primary"
              onClick={this.handleLimeClick}
              disabled={isRunning || !this.state.modelId}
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
              title="LIME Explanation"
              description="Local model explanation showing feature contributions to the prediction"
            >
              {limeValuesBarConfig.data.length > 0 ? (
                <Bar {...limeValuesBarConfig} />
              ) : (
                <EmptyState description="Run LIME Explain to see the feature contributions" />
              )}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel
              title={`Prediction - Sample ID ${sampleId}`}
              description="Model's predicted probabilities for normal and malicious traffic classes"
            >
              {!isFlowBased && sampleTrueLabel && (() => {
                const isMalware = sampleTrueLabel.toLowerCase().includes('malware') || sampleTrueLabel === '1';
                return (
                  <Alert
                    type={isMalware ? 'error' : 'info'}
                    style={{ marginBottom: 16 }}
                    message={<><strong>Ground truth</strong> {sampleTrueLabel}</>}
                  />
                );
              })()}
              {pieData.length > 0 ? (
                <Row gutter={16} align="middle">
                  <Col xs={24} md={8}>
                    <Table
                      columns={COLUMNS_TABLE_PROBS}
                      dataSource={dataTableProbs}
                      pagination={false}
                      size="small"
                    />
                  </Col>
                  <Col xs={24} md={16} style={{ minWidth: 0 }}>
                    <Pie {...pieConfig} />
                  </Col>
                </Row>
              ) : (
                <EmptyState description="Run LIME Explain to see the predicted probabilities" />
              )}
            </Panel>
            
            {/* AI Assistant Explanation Card - Right Side */}
            {(this.state.assistantText || this.state.assistantLoading) && (
              <Panel
                title="AI Assistant Explanation"
                description="AI-generated explanation of the LIME results to help interpret the model's decision"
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
  fetchRunLime: (modelId, sampleId, numberFeatures) =>
    dispatch(requestRunLime({ modelId, sampleId, numberFeatures })),
});

// HOC to inject userRole
const LimePageWithUserRole = (props) => {
  const userRole = useUserRole();
  // Wait for the sign-in state: the page decides on mount whether to run an explanation
  if (!userRole.isLoaded) return <div style={{ textAlign: 'center', padding: 64 }}><Spin size="large" /></div>;
  return <LimePage {...props} userRole={userRole} />;
};

export default connect(mapPropsToStates, mapDispatchToProps)(LimePageWithUserRole);