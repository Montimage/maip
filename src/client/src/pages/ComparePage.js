import React, { Component } from "react";
import { connect } from "react-redux";
import { Row, Col, Tooltip, Table, Tag, Alert, Typography } from "antd";
import PageLayout from '../components/PageLayout';
import { Heatmap, Column } from '../components/charts';
import { SectionTitle, ModelSelect, EmptyState, Panel } from '../components/ui';
import { colors } from '../theme';
import {
  requestAllModels,
} from "../actions";
import {
  removeCsvPath,
  updateConfusionMatrix,
  getTablePerformanceStats,
  getConfigConfusionMatrix,
  getFilteredModels,
} from "../utils";
import {
  requestBuildConfigModel,
  requestPredictionsModel,
} from "../api";

const { AD_OUTPUT_LABELS } = require('../constants');

const KEY_METRICS = ['Accuracy', 'Precision', 'Recall', 'F1-Score'];
const TIE = 0.001; // values within 0.1% count as a tie

/** Average of a metric over all classes, from rows like { metric, class0, class1 } */
const averageMetric = (stats, name) => {
  const row = (stats || []).find((s) => s.metric && s.metric.toLowerCase() === name.toLowerCase());
  if (!row) return 0;
  const keys = Object.keys(row).filter((k) => k.startsWith('class'));
  return keys.length ? keys.reduce((acc, k) => acc + (parseFloat(row[k]) || 0), 0) / keys.length : 0;
};

const formatDelta = (d) => (Math.abs(d) < 1e-9 ? '0' : `${d > 0 ? '+' : ''}${Number.isInteger(d) ? d : d.toFixed(4)}`);

/** One row per metric and class (accuracy once), with the value of each model */
const perClassRows = (left, right) => left.flatMap((row) => {
  const other = right.find((r) => r.metric === row.metric) || {};
  const classes = row.metric === 'accuracy' ? ['class0'] : Object.keys(row).filter((k) => k.startsWith('class'));
  return classes.map((k) => ({
    key: `${row.metric}-${k}`,
    metric: row.metric,
    label: row.metric === 'accuracy' ? 'All' : AD_OUTPUT_LABELS[+k.replace('class', '')] || k,
    v1: row[k],
    v2: other[k],
  }));
});

/** Build parameters of both models side by side, in the order they first appear */
const buildConfigRows = (left, right) => {
  const params = [...new Set([...left, ...right].map((r) => r.parameter))];
  const valueOf = (rows, p) => rows.filter((r) => r.parameter === p).map((r) => String(r.value)).join(', ');
  return params.map((parameter) => {
    const v1 = valueOf(left, parameter);
    const v2 = valueOf(right, parameter);
    return { key: parameter, parameter, v1, v2, differs: v1 !== v2 };
  });
};

const ConfigValue = ({ value, differs }) => (
  <Typography.Text strong={differs} type={value ? undefined : 'secondary'} style={{ wordBreak: 'break-all' }}>
    {value || '-'}
  </Typography.Text>
);

class ComparePage extends Component {
  constructor(props) {
    super(props);
    this.state = {
      models: [],
      dataStatsLeft: [],
      dataStatsRight: [],
      selectedModelLeft: null,
      selectedModelRight: null,
      buildConfigLeft: null,
      buildConfigRight: null,
      cmConfigLeft: null,
      cmConfigRight: null,
      isPreSelected: false, // Track if models were pre-selected from URL
    };
  }

  componentDidMount() {
    this.props.fetchAllModels();
    
    // Check for query parameters (model1, model2) to pre-select models
    const urlParams = new URLSearchParams(window.location.search);
    const model1 = urlParams.get('model1');
    const model2 = urlParams.get('model2');
    
    if (model1 && model2) {
      // Both models pre-selected - disable dropdowns
      this.setState({ isPreSelected: true });
      this.loadPredictions(model1, true);
      this.loadPredictions(model2, false);
    } else if (model1) {
      this.loadPredictions(model1, true);
    } else if (model2) {
      this.loadPredictions(model2, false);
    }
  }

  async loadPredictions(modelId, isLeft) {
    const cutoffProb = 0.5; // default value
    const buildConfig = await requestBuildConfigModel(modelId);

    let dataBuildConfig;
    try {
      const transformedBuildConfig = removeCsvPath(JSON.parse(buildConfig));

      const { datasets, training_ratio, training_parameters } = transformedBuildConfig;

      dataBuildConfig = [
        ...datasets.map(({ csvPath, isAttack }) => ({
          parameter: isAttack ? 'attack dataset' : 'normal dataset',
          value: csvPath,
        })),
        { parameter: 'training ratio', value: training_ratio },
        ...Object.entries(training_parameters).map(([parameter, value]) => ({
          parameter: parameter,
          value: value,
        })),
      ];
    } catch (error) {
      console.error('Error parsing build config:', error);
      // Provide default config for retrained models or invalid configs
      dataBuildConfig = [
        { parameter: 'Model Type', value: 'Retrained Model' },
        { parameter: 'Configuration', value: 'N/A' }
      ];
    }

    const predictionsValues = await requestPredictionsModel(modelId);
    const predictions = (predictionsValues || '').split('\n').map((d) => ({
      prediction: parseFloat(d.split(',')[0]),
      trueLabel: parseInt(d.split(',')[1]),
    }));

    const cm = updateConfusionMatrix(predictions, cutoffProb);
    const confusionMatrix = cm.confusionMatrix;
    const stats = cm.stats;
    this.setState({
      predictions,
      stats,
      confusionMatrix,
      classificationData: cm.classificationData
    });

    const dataStats = getTablePerformanceStats(modelId, stats, confusionMatrix);
    const configCM = confusionMatrix && getConfigConfusionMatrix(modelId, confusionMatrix);

    if (isLeft) {
      this.setState({
        selectedModelLeft: modelId,
        dataBuildConfigLeft: dataBuildConfig,
        dataStatsLeft: dataStats,
        cmConfigLeft: configCM,
      });
    } else {
      this.setState({
        selectedModelRight: modelId,
        dataBuildConfigRight: dataBuildConfig,
        dataStatsRight: dataStats,
        cmConfigRight: configCM,
      });
    }
  }

  render() {
    const {
      models,
    } = this.props;
    const {
      selectedModelLeft,
      selectedModelRight,
      dataBuildConfigLeft,
      dataBuildConfigRight,
      dataStatsLeft,
      dataStatsRight,
      cmConfigLeft,
      cmConfigRight,
    } = this.state;

    if (!models) {
      console.error("No models")
      return null;
    }

    const filteredModels = getFilteredModels(models);
    const modelIds = filteredModels.map((model) => model.modelId);
    const modelOptions = modelIds.map((modelId) => ({ value: modelId, label: modelId }));

    return (
      <PageLayout pageTitle="Models Comparison" pageSubTitle="Comparing models based on performance metrics">
        
        {/* Configuration Section */}
        <SectionTitle>Configuration</SectionTitle>
        
        <Panel>
          <Row gutter={16}>
            <Col span={12}>
              <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>Model 1</Typography.Text>
              <Tooltip title="Select the first model to compare">
                <ModelSelect
                  models={modelOptions}
                  disabled={this.state.isPreSelected}
                  value={this.state.selectedModelLeft}
                  placeholder="Select first model ..."
                  onChange={(modelId) => modelId && this.loadPredictions(modelId, true)}
                  onClear={() => this.setState({ selectedModelLeft: null })}
                  filterOption={(input, option) => (option?.value ?? '').includes(input)}
                />
              </Tooltip>
            </Col>

            <Col span={12}>
              <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>Model 2</Typography.Text>
              <Tooltip title="Select the second model to compare">
                <ModelSelect
                  models={modelOptions}
                  disabled={this.state.isPreSelected}
                  value={this.state.selectedModelRight}
                  placeholder="Select second model ..."
                  onChange={(modelId) => modelId && this.loadPredictions(modelId, false)}
                  onClear={() => this.setState({ selectedModelRight: null })}
                  filterOption={(input, option) => (option?.value ?? '').includes(input)}
                />
              </Tooltip>
            </Col>
          </Row>
        </Panel>
        
        {/* Results Section */}
        <SectionTitle>Comparison Results</SectionTitle>
        {selectedModelLeft && selectedModelRight && dataStatsLeft && dataStatsRight ? (() => {
          const m1 = selectedModelLeft;
          const m2 = selectedModelRight;
          const summary = KEY_METRICS.map((metric) => {
            const v1 = averageMetric(dataStatsLeft, metric);
            const v2 = averageMetric(dataStatsRight, metric);
            const winner = v1 - v2 > TIE ? m1 : v2 - v1 > TIE ? m2 : null;
            return { key: metric, metric, v1, v2, winner };
          });
          const wins1 = summary.filter((r) => r.winner === m1).length;
          const wins2 = summary.filter((r) => r.winner === m2).length;
          const verdict = wins1 > wins2 ? `${m1} performs better overall`
            : wins2 > wins1 ? `${m2} performs better overall` : 'Both models show comparable performance';
          const modelCol = (title, dataIndex, color) => ({
            title: <Tag color={color}>{title}</Tag>, dataIndex, key: dataIndex, align: 'center',
          });
          // Series names must differ even when the same model is picked twice
          const [s1, s2] = m1 === m2 ? [`${m1} (1)`, `${m1} (2)`] : [m1, m2];
          const chartData = summary.flatMap(({ metric, v1, v2 }) => [
            { metric, value: v1, model: s1 },
            { metric, value: v2, model: s2 },
          ]);

          return (
            <>
              <Alert type="info" showIcon message={verdict} style={{ marginBottom: 16 }} />

              <Panel title="Summary" description="Key metrics averaged over both classes, and the better model for each">
                <Row gutter={[16, 16]}>
                  <Col xs={24} lg={12}>
                    <Table
                      size="small"
                      pagination={false}
                      dataSource={summary}
                      columns={[
                        { title: 'Metric', dataIndex: 'metric', key: 'metric', render: (t) => <strong>{t}</strong> },
                        { ...modelCol(m1, 'v1', 'blue'), render: (v) => v.toFixed(4) },
                        { ...modelCol(m2, 'v2', 'green'), render: (v) => v.toFixed(4) },
                        { title: 'Difference', key: 'diff', align: 'center', render: (_, r) => <Typography.Text type="secondary">{formatDelta(r.v2 - r.v1)}</Typography.Text> },
                        { title: 'Better', dataIndex: 'winner', key: 'winner', align: 'center', render: (w) => (w ? <Tag color={w === m1 ? 'blue' : 'green'}>{w}</Tag> : <Tag>Tie</Tag>) },
                      ]}
                    />
                  </Col>
                  <Col xs={24} lg={12} style={{ minWidth: 0 }}>
                    <Column
                      data={chartData}
                      xField="metric"
                      yField="value"
                      seriesField="model"
                      isGroup={true}
                      height={240}
                      columnStyle={{ radius: [8, 8, 0, 0] }}
                      color={[colors.primary, colors.success]}
                      legend={{ position: 'top-right' }}
                      label={{ position: 'top', style: { fill: 'rgba(128, 128, 128, 0.85)' }, formatter: (d) => d.value.toFixed(3) }}
                      yAxis={{ max: 1, label: { formatter: (v) => `${(v * 100).toFixed(0)}%` } }}
                      tooltip={{ formatter: (d) => ({ name: d.model, value: `${(d.value * 100).toFixed(2)}%` }) }}
                    />
                  </Col>
                </Row>
              </Panel>

              <Panel title="Performance per class" description="Precision, recall, F1-score and support of each class">
                <Table
                  size="small"
                  pagination={false}
                  dataSource={perClassRows(dataStatsLeft, dataStatsRight)}
                  columns={[
                    { title: 'Metric', dataIndex: 'metric', key: 'metric', render: (t) => <strong>{t}</strong> },
                    { title: 'Class', dataIndex: 'label', key: 'label' },
                    modelCol(m1, 'v1', 'blue'),
                    modelCol(m2, 'v2', 'green'),
                    { title: 'Difference', key: 'diff', align: 'center', render: (_, r) => <Typography.Text type="secondary">{formatDelta(r.v2 - r.v1)}</Typography.Text> },
                  ]}
                />
              </Panel>

              {cmConfigLeft && cmConfigRight && (
                <Panel title="Confusion matrices" description="True vs predicted classes of each model">
                  <Row gutter={[16, 16]}>
                    {[[m1, 'blue', cmConfigLeft], [m2, 'green', cmConfigRight]].map(([id, color, cfg]) => (
                      <Col key={id + color} xs={24} lg={12} style={{ textAlign: 'center' }}>
                        <Tag color={color} style={{ marginBottom: 12 }}>{id}</Tag>
                        <div style={{ display: 'flex', justifyContent: 'center' }}>
                          <div className="cmAD"><Heatmap {...cfg} /></div>
                        </div>
                      </Col>
                    ))}
                  </Row>
                </Panel>
              )}

              {dataBuildConfigLeft && dataBuildConfigRight && (
                <Panel title="Build configuration" description="Datasets and training parameters; differences are highlighted">
                  <Table
                    size="small"
                    pagination={false}
                    dataSource={buildConfigRows(dataBuildConfigLeft, dataBuildConfigRight)}
                    columns={[
                      { title: 'Parameter', dataIndex: 'parameter', key: 'parameter', render: (t) => <strong>{t}</strong> },
                      { ...modelCol(m1, 'v1', 'blue'), align: 'left', render: (v, r) => <ConfigValue value={v} differs={r.differs} /> },
                      { ...modelCol(m2, 'v2', 'green'), align: 'left', render: (v, r) => <ConfigValue value={v} differs={r.differs} /> },
                    ]}
                  />
                </Panel>
              )}
            </>
          );
        })() : (
          <Panel>
            <EmptyState description="Select two models to view comparison results" />
          </Panel>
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

export default connect(mapPropsToStates, mapDispatchToProps)(ComparePage);
