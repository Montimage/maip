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
  getColumnsPerfStats,
} from "../utils";
import {
  requestBuildConfigModel,
  requestPredictionsModel,
} from "../api";

const {
  TABLE_BUILD_CONFIGS,
} = require('../constants');

// TODO: add Grouped Column plot to compare model performance of 2 models?

class ModelsPage extends Component {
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
    const columnsPerfStats = getColumnsPerfStats();
    const modelIds = filteredModels.map((model) => model.modelId);
    const modelOptions = modelIds.map((modelId) => ({ value: modelId, label: modelId }));
    const cmStyle = "cmAD";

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
        {selectedModelLeft && selectedModelRight && (
          <>
            
            {/* Overall Performance Status */}
            {dataStatsLeft && dataStatsRight && (() => {
              const metrics = ['Accuracy', 'Precision', 'Recall', 'F1-Score'];
              let leftWins = 0;
              let rightWins = 0;
              let ties = 0;
              
              metrics.forEach(metric => {
                const getMetricValue = (stats, metricName) => {
                  const row = stats.find(s => 
                    s.metric && s.metric.toLowerCase() === metricName.toLowerCase()
                  );
                  if (!row) return 0;
                  const classKeys = Object.keys(row).filter(k => k.startsWith('class'));
                  if (classKeys.length === 0) return 0;
                  const sum = classKeys.reduce((acc, key) => acc + (parseFloat(row[key]) || 0), 0);
                  return sum / classKeys.length;
                };
                
                const leftVal = getMetricValue(dataStatsLeft, metric);
                const rightVal = getMetricValue(dataStatsRight, metric);
                const threshold = 0.001;
                
                if (leftVal - rightVal > threshold) {
                  leftWins++;
                } else if (rightVal - leftVal > threshold) {
                  rightWins++;
                } else {
                  ties++;
                }
              });
              
              let summaryText = '';
              let summaryType = 'info';
              
              if (leftWins > rightWins) {
                summaryText = `${selectedModelLeft} performs better overall`;
                summaryType = 'info';
              } else if (rightWins > leftWins) {
                summaryText = `${selectedModelRight} performs better overall`;
                summaryType = 'success';
              } else {
                summaryText = `Both models show comparable performance`;
                summaryType = 'info';
              }
              
              return (
                <Alert type={summaryType} showIcon message={summaryText} style={{ marginBottom: 16 }} />
              );
            })()}
            
            {/* Model Configuration Comparison */}
            {dataBuildConfigLeft && dataBuildConfigRight && (
          <Panel title="Model Configuration Comparison" description="Compare all model configurations including training parameters, datasets, algorithms, features, and scalers">
            <Row gutter={16}>
              <Col span={12}>
                {selectedModelLeft && dataBuildConfigLeft ? (
                  <>
                    <div style={{ marginBottom: 12 }}>
                      <Tag color="blue">{selectedModelLeft}</Tag>
                    </div>
                    <Table 
                      columns={TABLE_BUILD_CONFIGS} 
                      dataSource={dataBuildConfigLeft} 
                      pagination={false}
                      size="small"
                    />
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                    Select Model 1 to view configuration
                  </div>
                )}
              </Col>
              <Col span={12}>
                {selectedModelRight && dataBuildConfigRight ? (
                  <>
                    <div style={{ marginBottom: 12 }}>
                      <Tag color="green">{selectedModelRight}</Tag>
                    </div>
                    <Table 
                      columns={TABLE_BUILD_CONFIGS} 
                      dataSource={dataBuildConfigRight} 
                      pagination={false}
                      size="small"
                    />
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                    Select Model 2 to view configuration
                  </div>
                )}
              </Col>
            </Row>
          </Panel>
            )}
            
            {/* Model Performance Comparison */}
            {dataStatsLeft && dataStatsRight && (
          <Panel title="Performance Metrics Comparison" description="Detailed performance statistics including precision, recall, and F1-score for each class">
            <Row gutter={16}>
              <Col span={12}>
                {selectedModelLeft && dataStatsLeft ? (
                  <>
                    <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
                      Performance for <Tag color="blue">{selectedModelLeft}</Tag>
                    </Typography.Text>
                    <Table 
                      columns={columnsPerfStats} 
                      dataSource={dataStatsLeft} 
                      pagination={false}
                      size="small"
                    />
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                    Select Model 1 to view performance
                  </div>
                )}
              </Col>
              <Col span={12}>
                {selectedModelRight && dataStatsRight ? (
                  <>
                    <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
                      Performance for <Tag color="green">{selectedModelRight}</Tag>
                    </Typography.Text>
                    <Table 
                      columns={columnsPerfStats} 
                      dataSource={dataStatsRight} 
                      pagination={false}
                      size="small"
                    />
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                    Select Model 2 to view performance
                  </div>
                )}
              </Col>
            </Row>
          </Panel>
            )}
            
            {/* Confusion Matrix Comparison */}
            {cmConfigLeft && cmConfigRight && (
          <Panel title="Confusion Matrix Comparison" description="Visual heatmap comparison showing true vs predicted classifications for each model">
            <Row gutter={16}>
              <Col span={12}>
                {selectedModelLeft && cmConfigLeft ? (
                  <>
                    <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, textAlign: 'center' }}>
                      Confusion Matrix for <Tag color="blue">{selectedModelLeft}</Tag>
                    </Typography.Text>
                    <div style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                      <div className={cmStyle}>
                        <Heatmap {...cmConfigLeft}/>
                      </div>
                    </div>
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                    Select Model 1 to view confusion matrix
                  </div>
                )}
              </Col>
              <Col span={12}>
                {selectedModelRight && cmConfigRight ? (
                  <>
                    <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12, textAlign: 'center' }}>
                      Confusion Matrix for <Tag color="green">{selectedModelRight}</Tag>
                    </Typography.Text>
                    <div style={{ display: 'flex', justifyContent: 'center', width: '100%' }}>
                      <div className={cmStyle}>
                        <Heatmap {...cmConfigRight}/>
                      </div>
                    </div>
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                    Select Model 2 to view confusion matrix
                  </div>
                )}
              </Col>
            </Row>
          </Panel>
            )}
            
            {/* Performance Summary & Visual Metrics - Side by Side */}
            {dataStatsLeft && dataStatsRight && (
              <Row gutter={16}>
                <Col span={12}>
                  <Panel style={{ height: '100%' }} title="Performance Summary" description="Head-to-head comparison showing which model wins in each key performance metric">
            {selectedModelLeft && selectedModelRight && dataStatsLeft && dataStatsRight ? (
              <>
                <Table
                  dataSource={(() => {
                    // Extract key metrics from dataStatsLeft and dataStatsRight
                    // Data structure: { key, metric, class0, class1, ... }
                    const getMetricValue = (stats, metricName) => {
                      const row = stats.find(s => 
                        s.metric && s.metric.toLowerCase() === metricName.toLowerCase()
                      );
                      if (!row) return 0;
                      
                      // Average across all classes
                      const classKeys = Object.keys(row).filter(k => k.startsWith('class'));
                      if (classKeys.length === 0) return 0;
                      
                      const sum = classKeys.reduce((acc, key) => acc + (parseFloat(row[key]) || 0), 0);
                      return sum / classKeys.length;
                    };
                    
                    const metrics = ['Accuracy', 'Precision', 'Recall', 'F1-Score'];
                    return metrics.map((metric, index) => {
                      const leftVal = getMetricValue(dataStatsLeft, metric);
                      const rightVal = getMetricValue(dataStatsRight, metric);
                      let winner = 'Tie';
                      let winnerColor = 'default';
                      
                      const threshold = 0.001; // Consider values within 0.1% as tie
                      if (leftVal - rightVal > threshold) {
                        winner = selectedModelLeft;
                        winnerColor = 'blue';
                      } else if (rightVal - leftVal > threshold) {
                        winner = selectedModelRight;
                        winnerColor = 'green';
                      }
                      
                      return {
                        key: index,
                        metric,
                        model1: leftVal.toFixed(4),
                        model2: rightVal.toFixed(4),
                        winner,
                        winnerColor,
                        diff: Math.abs(leftVal - rightVal).toFixed(4)
                      };
                    });
                  })()}
                  columns={[
                    {
                      title: 'Metric',
                      dataIndex: 'metric',
                      key: 'metric',
                      render: (text) => <strong>{text}</strong>
                    },
                    {
                      title: <Tag color="blue">{selectedModelLeft}</Tag>,
                      dataIndex: 'model1',
                      key: 'model1',
                      align: 'center',
                    },
                    {
                      title: <Tag color="green">{selectedModelRight}</Tag>,
                      dataIndex: 'model2',
                      key: 'model2',
                      align: 'center',
                    },
                    {
                      title: 'Difference',
                      dataIndex: 'diff',
                      key: 'diff',
                      align: 'center',
                      render: (text) => <span style={{ color: 'var(--maip-text-secondary)' }}>±{text}</span>
                    },
                    {
                      title: 'Winner',
                      dataIndex: 'winner',
                      key: 'winner',
                      align: 'center',
                      render: (text, record) => (
                        record.winner === 'Tie' ? (
                          <Tag color="default">🤝 Tie</Tag>
                        ) : (
                          <Tag color={record.winnerColor}>
                            🏆 {text}
                          </Tag>
                        )
                      )
                    },
                  ]}
                  pagination={false}
                  size="small"
                />
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                Select both models to see performance summary
              </div>
            )}
                  </Panel>
                </Col>
                
                <Col span={12}>
                  <Panel style={{ height: '100%' }} title="Visual Performance Comparison" description="Side-by-side bar chart visualization of accuracy, precision, recall, and F1-score">
            {selectedModelLeft && selectedModelRight && dataStatsLeft && dataStatsRight ? (
              <>
                <Column
                  data={(() => {
                    // Data structure: { key, metric, class0, class1, ... }
                    const getMetricValue = (stats, metricName) => {
                      const row = stats.find(s => 
                        s.metric && s.metric.toLowerCase() === metricName.toLowerCase()
                      );
                      if (!row) return 0;
                      
                      // Average across all classes
                      const classKeys = Object.keys(row).filter(k => k.startsWith('class'));
                      if (classKeys.length === 0) return 0;
                      
                      const sum = classKeys.reduce((acc, key) => acc + (parseFloat(row[key]) || 0), 0);
                      return sum / classKeys.length;
                    };
                    
                    const metrics = ['Accuracy', 'Precision', 'Recall', 'F1-Score'];
                    const chartData = [];
                    
                    metrics.forEach(metric => {
                      chartData.push({
                        metric,
                        value: getMetricValue(dataStatsLeft, metric),
                        model: selectedModelLeft,
                        modelGroup: 'Model 1'
                      });
                      chartData.push({
                        metric,
                        value: getMetricValue(dataStatsRight, metric),
                        model: selectedModelRight,
                        modelGroup: 'Model 2'
                      });
                    });
                    
                    return chartData;
                  })()}
                  xField="metric"
                  yField="value"
                  seriesField="modelGroup"
                  isGroup={true}
                  columnStyle={{
                    radius: [8, 8, 0, 0],
                  }}
                  color={[colors.primary, colors.success]}
                  legend={{
                    position: 'top-right',
                  }}
                  label={{
                    position: 'top',
                    style: {
                      fill: 'rgba(128, 128, 128, 0.85)',
                      fontSize: 12,
                    },
                    formatter: (datum) => datum.value.toFixed(3),
                  }}
                  yAxis={{
                    max: 1,
                    label: {
                      formatter: (v) => `${(v * 100).toFixed(0)}%`,
                    },
                  }}
                  tooltip={{
                    formatter: (datum) => {
                      return {
                        name: datum.model,
                        value: (datum.value * 100).toFixed(2) + '%',
                      };
                    },
                  }}
                />
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--maip-text-secondary)' }}>
                Select both models to see visual comparison
              </div>
            )}
                  </Panel>
                </Col>
              </Row>
            )}
          </>
        )}
        
        {(!selectedModelLeft || !selectedModelRight) && (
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

export default connect(mapPropsToStates, mapDispatchToProps)(ModelsPage);
