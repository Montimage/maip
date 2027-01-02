import React from 'react';
import { Bar, Pie } from '../../components/charts';
import { EmptyState, Panel, SectionTitle, StatTiles } from '../../components/ui';
import { colors } from '../../theme';
import { Alert, Button, Col, Modal, Row, Spin, Table, Typography } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { parseStats, topSourceIPs } from './helpers';

/**
 * Anomaly prediction page: flow statistics, charts and the attack flows table.
 * Method of PredictPage: called as this.renderResults(), so `this` is the page.
 */
export function renderResults() {
  const {
    mode, modelId, predictStats, aggregateNormal, aggregateMalicious, lastSliceStats, attackRows,
    isRunning, progress, isProcessingSlice,
  } = this.state;

  let normalFlows = 0;
  let maliciousFlows = 0;
  if (mode === 'online' && (aggregateNormal > 0 || aggregateMalicious > 0)) {
    normalFlows = aggregateNormal;
    maliciousFlows = aggregateMalicious;
  } else if (mode === 'online' && lastSliceStats) {
    ({ normal: normalFlows, malicious: maliciousFlows } = parseStats(lastSliceStats));
  } else if (mode === 'offline' && predictStats) {
    ({ normal: normalFlows, malicious: maliciousFlows } = parseStats(predictStats));
  }
  const totalFlows = normalFlows + maliciousFlows;

  let predictOutput;
  if (maliciousFlows > 0) {
    predictOutput = "The model predicts that the given network traffic contains Malicious activity";
  } else if (totalFlows > 0) {
    predictOutput = "The model predicts that the given network traffic is Normal";
  }

  const donutConfig = {
    data: [
      { type: 'Normal', value: normalFlows },
      { type: 'Malicious', value: maliciousFlows },
    ],
    angleField: 'value',
    colorField: 'type',
    radius: 1,
    innerRadius: 0.64,
    legend: { position: 'right' },
    label: {
      type: 'inner',
      offset: '-50%',
      content: ({ percent }) => `${(percent * 100).toFixed(0)}%`,
      style: { fontSize: 14, textAlign: 'center' },
    },
    color: ['#5B8FF9', '#F4664A'],
    interactions: [{ type: 'element-active' }],
    statistic: {
      title: false,
      content: {
        content: totalFlows ? `${totalFlows}` : '',
        style: { fontSize: 16 },
      },
    },
  };

  const maliciousRate = totalFlows > 0 ? maliciousFlows / totalFlows : 0;
  const topIPs = topSourceIPs(attackRows); // memoized on the rows
  const hasRows = Array.isArray(attackRows) && attackRows.length > 0;

  const showResults = (mode === 'offline' && predictStats && modelId && this.state.testingPcapFile)
    || (mode === 'online' && (this.state.hasResultsShown || totalFlows > 0 || lastSliceStats || hasRows));

  return (
    <>
      <SectionTitle>Prediction Results</SectionTitle>

      { showResults ? (
        <>
          <Panel
            data-testid="predict-summary"
            title="Prediction Summary"
            description={`${mode === 'offline' ? `PCAP file ${this.state.testingPcapFile || 'N/A'}` : `Interface ${this.state.interface || 'N/A'}`} · model ${modelId || 'N/A'}`}
          >
            <StatTiles testId="predict-stats" items={[
              { label: 'Total Flows', value: totalFlows, testId: 'stat-total' },
              { label: 'Normal Flows', value: normalFlows, color: colors.success, testId: 'stat-normal' },
              { label: 'Malicious Flows', value: maliciousFlows, color: maliciousFlows > 0 ? colors.error : undefined, testId: 'stat-malicious' },
              { label: 'Malicious Rate', value: (maliciousRate * 100).toFixed(1), suffix: '%', color: maliciousRate > 0 ? colors.error : undefined, testId: 'stat-rate' },
            ]} />
            {predictOutput && (
              <Alert
                data-testid="predict-verdict"
                type={maliciousFlows > 0 ? 'error' : 'success'}
                showIcon
                message={predictOutput}
              />
            )}
            {mode === 'online' && isProcessingSlice && (
              <Typography.Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
                <Spin size="small" /> Analysing the next capture slice...
              </Typography.Text>
            )}
          </Panel>

          <Row gutter={16}>
            <Col xs={24} lg={12}>
              <Panel
                data-testid="predict-distribution"
                title="Flow Distribution"
                description="Proportion of normal vs malicious flows detected by the model"
                style={{ height: 'calc(100% - 16px)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 300 }}>
                  <Pie {...donutConfig} style={{ height: 280 }} />
                </div>
              </Panel>
            </Col>
            <Col xs={24} lg={12}>
              <Panel
                data-testid="predict-top-ips"
                title="Top IP Addresses"
                description="IP addresses most frequently involved in malicious flows"
                style={{ height: 'calc(100% - 16px)' }}
              >
                {topIPs.length > 0 ? (
                  <Bar
                    data={topIPs}
                    xField="value"
                    yField="name"
                    seriesField="name"
                    legend={false}
                    color={colors.error}
                    label={{ position: 'right', formatter: (datum) => datum.value }}
                    height={Math.max(topIPs.length * 40, 280)}
                  />
                ) : (
                  <EmptyState description="No malicious flows detected yet" style={{ minHeight: 300, display: 'flex', flexDirection: 'column', justifyContent: 'center' }} />
                )}
              </Panel>
            </Col>
          </Row>

          {hasRows && (
            <>
              <SectionTitle>Malicious Flows</SectionTitle>
              <Panel data-testid="predict-alerts">
                <Table
                  dataSource={attackRows}
                  rowKey={(r) => r.__rowUid || r.key}
                  columns={[...this.state.attackFlowColumns, ...this.state.mitigationColumns]}
                  size="small"
                  style={{ width: '100%' }}
                  scroll={{ x: 'max-content' }}
                  pagination={{ ...this.state.attackPagination, showSizeChanger: true, showTotal: (total) => `Total ${total} flows` }}
                  onChange={(pagination) => this.setState({ attackPagination: { current: pagination.current, pageSize: pagination.pageSize } })}
                />
              </Panel>
            </>
          )}

          <Modal
            title="Assistant Explanation"
            open={this.state.assistantModalVisible}
            onCancel={() => this.setState({ assistantModalVisible: false })}
            footer={<Button onClick={() => this.setState({ assistantModalVisible: false })}>Close</Button>}
            width={800}
          >
            {this.state.assistantLoading ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 24 }}>
                <Spin size="large" />
              </div>
            ) : (
              <div className="assistant-markdown" style={{ maxHeight: 500, overflowY: 'auto' }}>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {this.state.assistantText || ''}
                </ReactMarkdown>
              </div>
            )}
          </Modal>
        </>
      ) : (
        <Panel data-testid="predict-empty">
          {mode === 'offline' && isRunning ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: 24 }}>
              <Spin />
              <Typography.Text type="secondary" data-testid="predict-progress">
                {this.state.currentJobId
                  ? `Predicting...${typeof progress === 'number' ? ` ${progress}%` : ''}`
                  : 'Analysing the traffic...'}
              </Typography.Text>
            </div>
          ) : (
            <EmptyState description={mode === 'offline' ? 'Select a model and a PCAP file, then predict' : 'Select a model and an interface, then start'} />
          )}
        </Panel>
      )}
    </>
  );
}
