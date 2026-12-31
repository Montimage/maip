import React, { Component } from 'react';
import { connect } from "react-redux";
import PageLayout from '../components/PageLayout';
import { Slider, Table, Col, Row, Spin, Typography } from 'antd';
import { Heatmap, Column } from '../components/charts';
import { SectionTitle, ModelSelect, EmptyState, ErrorAlert, Panel, Field, StatTiles } from '../components/ui';
import {
  requestAllModels,
  requestModel,
  requestMetricCurrentness,
} from "../actions";
import {
  COLUMNS_CURRENTNESS_METRICS,
} from "../constants";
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
import {
  requestBuildConfigModel,
  requestPredictionsModel,
} from "../api";

// TODO: recheck cutOff, get errors when update Cutoff percentile of samples for AD models

const isModelIdPresent = () => isModelIdInPath("accountability");

class AccountabilityPage extends Component {
  constructor(props) {
    super(props);

    this.state = {
      modelId: null,
      stats: [],
      predictions: [],
      confusionMatrix: [],
      classificationData: [],
      cutoffProb: 0.5,
      cutoffPercentile: 0.5,
      dataPrecision: null,
      loading: false,
      error: null,
    }
  }

  componentDidMount() {
    let modelId = getLastPath();
    if (isModelIdPresent()) {
      this.setState({ modelId });
    }
    this.props.fetchAllModels();
  }

  async componentDidUpdate(prevProps, prevState) {
    const { modelId } = this.state;
    if (modelId !== prevState.modelId) {
      if (modelId) {
        this.setState({ loading: true, error: null });
        try {
          this.props.fetchModel(modelId);
          await this.loadPredictions(modelId);
          this.props.fetchMetricCurrentness(modelId);
          await requestBuildConfigModel(modelId);
          this.setState({ loading: false });
        } catch (error) {
          console.error('Error loading model data:', error);
          this.setState({ loading: false, error: 'Failed to load model data' });
        }
      } else {
        // reset states once modelId is cleared
        this.setState({
          modelId: null,
          stats: [],
          predictions: [],
          confusionMatrix: [],
          classificationData: [],
          cutoffProb: 0.5,
          cutoffPercentile: 0.5,
          dataPrecision: null,
          loading: false,
          error: null,
        });
      }
    }
  }

  async loadPredictions(modelId) {
    const predictionsValues = await requestPredictionsModel(modelId);
    const predictions = predictionsValues.split('\n').map((d) => ({
      prediction: parseFloat(d.split(',')[0]),
      trueLabel: parseInt(d.split(',')[1]),
    }));

    this.setState({ predictions }, this.updateConfusionMatrix);
    this.updatePrecisionPlot();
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
    const cutoffProb = computeCutoff(predictions, value);
    this.setState({ cutoffPercentile: value, cutoffProb: cutoffProb });
    this.handleCutoffProbChange(cutoffProb);
  }

  renderMetricsCards() {
    const { metrics } = this.props;
    const {
      modelId,
      confusionMatrix,
      stats,
      classificationData,
      loading,
      error
    } = this.state;

    const columnsPerfStats = getColumnsPerfStats();
    const dataStats = getTablePerformanceStats(modelId, stats, confusionMatrix);
    const configCM = getConfigConfusionMatrix(modelId, confusionMatrix);
    const configClassification = getConfigClassification(classificationData);
    const cmStyle = "cmAD";

    const dataCurrentnessMetric = metrics.map((item) => {
      const [method, score] = item.split(': ');
      return { key: method, method: method, score: parseFloat(score).toFixed(2) };
    });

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
                <div style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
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
            <Panel title="Currentness Metrics" description="XAI method execution time compared to base model inference" style={{ height: 'calc(100% - 16px)' }}>
              {modelId && dataCurrentnessMetric && dataCurrentnessMetric.length > 0 && (
                <Table 
                  columns={COLUMNS_CURRENTNESS_METRICS} 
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
              { label: 'Probability Threshold', value: Number(this.state.cutoffProb).toFixed(2) },
              { label: 'Percentile Threshold', value: (this.state.cutoffPercentile * 100).toFixed(1), suffix: '%' },
            ]} />

            <Row gutter={24}>
              <Col xs={24} md={12}>
                <Typography.Text strong>Prediction Probability Cutoff</Typography.Text>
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

const mapPropsToStates = ({ models, model, metrics, }) => ({
  models, model, metrics,
});

const mapDispatchToProps = (dispatch) => ({
  fetchAllModels: () => dispatch(requestAllModels()),
  fetchModel: (modelId) => dispatch(requestModel(modelId)),
  fetchMetricCurrentness: (modelId) => dispatch(requestMetricCurrentness(modelId)),
});

export default connect(mapPropsToStates, mapDispatchToProps)(AccountabilityPage);
