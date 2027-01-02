import React, { Component } from 'react';
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { Slider, Table, Col, Row, Spin, Typography } from 'antd';
import { Heatmap, Column } from '../components/charts';
import { SectionTitle, ModelSelect, EmptyState, ErrorAlert, Panel, Field, StatTiles } from '../components/ui';
import { requestAllModels } from "../actions";
import {
  getFilteredModelsOptions,
  getLastPath, isModelIdInPath,
  getConfigConfusionMatrix,
  updateConfusionMatrix,
  getColumnsPerfStats,
  getTablePerformanceStats,
  getConfigClassification,
  computeCutoff,
  getDataPrecision,
} from "../utils";
import { fetchPredictions, fetchCurrentness } from "../utils/modelLifecycle";
import { isAbort } from "../utils/jobs";

const isModelIdPresent = () => isModelIdInPath("accountability");

/**
 * Currentness = time of the XAI method / time of the model's predictions on the test set, both
 * measured by the server; 0 means the method has not been run on this model yet.
 */
const COLUMNS_CURRENTNESS = [
  { title: 'XAI Method', dataIndex: 'method', key: 'method' },
  {
    title: 'Currentness',
    dataIndex: 'ratio',
    key: 'ratio',
    render: (ratio) => (ratio > 0
      ? <span>{ratio.toFixed(2)} × the prediction time</span>
      : <Typography.Text type="secondary">Not run yet: run it on the XAI page</Typography.Text>),
  },
];

const EMPTY_MODEL = {
  stats: [],
  predictions: [],
  confusionMatrix: [],
  classificationData: [],
  currentness: [],
  cutoffProb: 0.5,
  cutoffPercentile: 0.5,
  dataPrecision: null,
  loading: false,
  error: null,
};

class AccountabilityPage extends Component {
  constructor(props) {
    super(props);

    this.state = {
      modelId: null,
      ...EMPTY_MODEL,
    };
  }

  componentDidMount() {
    this.abort = new AbortController();
    if (isModelIdPresent()) {
      this.setState({ modelId: getLastPath() });
    }
    this.props.fetchAllModels();
  }

  componentWillUnmount() {
    if (this.abort) this.abort.abort();
  }

  componentDidUpdate(prevProps, prevState) {
    const { modelId } = this.state;
    if (modelId !== prevState.modelId) {
      // values of the previous model never stay on screen
      this.setState({ ...EMPTY_MODEL, loading: !!modelId });
      if (modelId) this.loadModel(modelId);
    }
  }

  async loadModel(modelId) {
    const { signal } = this.abort;
    try {
      const [predictions, currentness] = await Promise.all([
        fetchPredictions(modelId, { signal }),
        fetchCurrentness(modelId, { signal }).catch((e) => { if (isAbort(e)) throw e; return []; }),
      ]);
      if (modelId !== this.state.modelId) return; // another model was selected meanwhile
      if (!predictions.length) throw new Error(`No test predictions for ${modelId}`);
      this.setState({ predictions, currentness, loading: false }, () => {
        this.updateConfusionMatrix();
        this.updatePrecisionPlot();
      });
    } catch (error) {
      if (isAbort(error) || modelId !== this.state.modelId) return;
      console.error('Error loading model data:', error);
      this.setState({ loading: false, error: error.message || 'Failed to load model data' });
    }
  }

  updateConfusionMatrix() {
    const { predictions, cutoffProb } = this.state;
    const cm = updateConfusionMatrix(predictions, cutoffProb);
    const confusionMatrix = cm.confusionMatrix;
    const stats = cm.stats;
    this.setState({
      predictions,
      stats,
      confusionMatrix,
      classificationData: cm.classificationData
    });
  }

  // TODO: recheck the precision plot
  updatePrecisionPlot() {
    const { predictions } = this.state;
    const dataPrecision = getDataPrecision(predictions);
    this.setState({ dataPrecision });
  }

  handleCutoffProbChange(value) {
    this.setState({ cutoffProb: value }, () => {
      this.updateConfusionMatrix();
      this.updatePrecisionPlot();
    });
  }

  handleCutoffPercentileChange(value) {
    const { predictions } = this.state;
    if (!predictions.length) return;
    const cutoffProb = computeCutoff([...predictions], value);
    this.setState({ cutoffPercentile: value, cutoffProb: cutoffProb });
    this.handleCutoffProbChange(cutoffProb);
  }

  renderMetricsCards() {
    const {
      currentness,
      modelId,
      confusionMatrix,
      stats,
      classificationData,
      loading,
      error
    } = this.state;

    const columnsPerfStats = getColumnsPerfStats();
    const hasData = confusionMatrix.length > 0;
    const dataStats = hasData ? getTablePerformanceStats(modelId, stats, confusionMatrix) : [];
    const configCM = hasData ? getConfigConfusionMatrix(modelId, confusionMatrix) : null;
    const configClassification = getConfigClassification(classificationData);
    const cmStyle = "cmAD";

    const dataCurrentnessMetric = currentness.map((c) => ({ key: c.method, ...c }));

    if (error) {
      return (
        <ErrorAlert title="Error Loading Data" error={error} style={{ marginBottom: 24 }} />
      );
    }

    return (
      <Spin spinning={loading} tip="Loading model data...">
        <Row gutter={16}>
          <Col xs={24} lg={12}>
            <Panel title="Model Performance" description="Performance metrics per class for the selected model" style={{ height: 'calc(100% - 16px)' }}>
              {modelId && dataStats && dataStats.length > 0 && (
                <Table
                  data-testid="accountability-perf-table"
                  columns={columnsPerfStats}
                  dataSource={dataStats} 
                  pagination={false}
                  size="small"
                />
              )}
              {!modelId && <EmptyState description="Select a model to see its metrics" />}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel title="Confusion Matrix" description="True/False Positives/Negatives for the current threshold" style={{ height: 'calc(100% - 16px)' }}>
              {modelId && configCM && configCM.data && (
                <div data-testid="accountability-cm" style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                  <div className={cmStyle}>
                    <Heatmap {...configCM} />
                  </div>
                </div>
              )}
              {!modelId && <EmptyState description="Select a model to see its metrics" />}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel title="Classification Distribution" description="Fraction of each class above and below the current cutoff" style={{ height: 'calc(100% - 16px)' }}>
              {modelId && configClassification && configClassification.data && configClassification.data.length > 0 && (
                <div style={{ height: 300 }}>
                  <Column {...configClassification} />
                </div>
              )}
              {!modelId && <EmptyState description="Select a model to see its metrics" />}
            </Panel>
          </Col>

          <Col xs={24} lg={12}>
            <Panel title="Currentness Metrics" description="Execution time of each XAI method divided by the time the model takes to predict the test set (lower is better)" style={{ height: 'calc(100% - 16px)' }}>
              {modelId && dataCurrentnessMetric && dataCurrentnessMetric.length > 0 && (
                <Table
                  data-testid="accountability-currentness-table"
                  columns={COLUMNS_CURRENTNESS}
                  dataSource={dataCurrentnessMetric}
                  pagination={false} 
                  size="small"
                />
              )}
              {!modelId && <EmptyState description="Select a model to see its metrics" />}
            </Panel>
          </Col>
        </Row>
      </Spin>
    );
  }

  render() {
    const { modelId } = this.state;

    const subTitle = isModelIdPresent() ?
      `Accountability metrics for model ${modelId}` :
      'Analyze model accountability and performance metrics';

    return (
      <PageLayout 
        pageTitle="Accountability Metrics" 
        pageSubTitle={subTitle}
        pageHelp="Shows how a model performs as you move the decision threshold: per-class precision, recall and F1, the confusion matrix, how samples split around the cutoff, and how long SHAP and LIME take compared with a prediction (currentness)."
      >
        <SectionTitle>Configuration</SectionTitle>

        <Panel>
          <Field label="Model" required style={{ marginBottom: 16 }}>
            <ModelSelect
              data-testid="accountability-model"
              models={getFilteredModelsOptions(this.props.models)}
              style={{ width: 400, maxWidth: '100%' }}
              loading={this.state.loading}
              value={modelId}
              disabled={isModelIdPresent()}
              onChange={(value) => {
                this.setState({ modelId: value });
              }}
            />
          </Field>

          <div>
            <StatTiles items={[
              { label: 'Probability Threshold', value: Number(this.state.cutoffProb).toFixed(2), testId: 'accountability-threshold' },
              { label: 'Percentile Threshold', value: (this.state.cutoffPercentile * 100).toFixed(1), suffix: '%' },
            ]} />

            <Row gutter={24}>
              <Col xs={24} md={12}>
                <Typography.Text strong>Prediction Probability Cutoff</Typography.Text>
                <div data-testid="accountability-cutoff-slider">
                <Slider
                  marks={{
                    0.01: '0.01',
                    0.25: '0.25',
                    0.50: '0.50',
                    0.75: '0.75',
                    0.99: '0.99',
                  }}
                  min={0.01}
                  max={0.99}
                  step={0.01}
                  value={this.state.cutoffProb}
                  onChange={(value) => this.handleCutoffProbChange(value)}
                  tooltip={{ formatter: (value) => `${value.toFixed(2)}` }}
                  disabled={this.state.loading}
                />
                </div>
              </Col>
              <Col xs={24} md={12}>
                <Typography.Text strong>Sample Percentile Cutoff</Typography.Text>
                <Slider
                  marks={{
                    0.01: '0.01',
                    0.25: '0.25',
                    0.50: '0.50',
                    0.75: '0.75',
                    0.99: '0.99',
                  }}
                  min={0.01}
                  max={0.99}
                  step={0.01}
                  value={this.state.cutoffPercentile}
                  onChange={(value) => this.handleCutoffPercentileChange(value)}
                  tooltip={{ formatter: (value) => `${(value * 100).toFixed(1)}%` }}
                  disabled={this.state.loading}
                />
              </Col>
            </Row>
          </div>
        </Panel>

        <SectionTitle>Accountability Metrics</SectionTitle>
        
        {this.renderMetricsCards()}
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

export default connect(mapPropsToStates, mapDispatchToProps)(AccountabilityPage);
