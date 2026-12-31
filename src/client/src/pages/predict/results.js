import React from 'react';
import { Bar, Pie } from '../../components/charts';
import { EmptyState, Panel, SectionTitle, StatTiles } from '../../components/ui';
import { colors } from '../../theme';
import { Alert, Button, Col, Modal, Row, Spin, Table } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Anomaly prediction page: flow statistics, charts and the attack flows table.
 * Method of PredictPage: called as this.renderResults(), so `this` is the page.
 */
export function renderResults() {
  const { mode, modelId, predictStats, aggregateNormal, aggregateMalicious, lastSliceStats } = this.state;

  let maliciousFlows, predictOutput;
  let normalFlows = 0;
  let totalFlows = 0;
  
  // Handle both offline and online modes
  if (mode === 'online' && (aggregateNormal > 0 || aggregateMalicious > 0)) {
    normalFlows = aggregateNormal;
    maliciousFlows = aggregateMalicious;
    totalFlows = normalFlows + maliciousFlows;
  } else if (mode === 'online' && lastSliceStats) {
    const values = lastSliceStats.trim().split('\n')[1].split(',');
    const n = parseInt(values[0], 10) || 0;
    const m = parseInt(values[1], 10) || 0;
    normalFlows = n; maliciousFlows = m; totalFlows = n + m;
  } else if (mode === 'offline' && predictStats) {
    const predictResult = this.handleTablePredictStats(predictStats);
    maliciousFlows = predictResult.maliciousFlows;
    normalFlows = predictResult.normalFlows;
    totalFlows = normalFlows + maliciousFlows;
  }
  
  if (maliciousFlows > 0) {
    predictOutput = "The model predicts that the given network traffic contains Malicious activity";
  } else if (totalFlows > 0) {
    predictOutput = "The model predicts that the given network traffic is Normal";
  }

  const donutData = [
    { type: 'Normal', value: normalFlows },
    { type: 'Malicious', value: maliciousFlows || 0 },
  ];
  const donutConfig = {
    data: donutData,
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

  const onSyncPaginate = (pagination) => {
    this.setState({ attackPagination: { current: pagination.current, pageSize: pagination.pageSize } });
  };

  // Analyze malicious flows for top sources
  const analyzeTopSources = () => {
    const { attackRows } = this.state;
    if (!attackRows || attackRows.length === 0) return null;

    const srcIpCounts = {};
    const dstIpCounts = {};
    attackRows.forEach((row, idx) => {
      // Extract IPs from ip.pkts_per_flow column which has format: "['ip1', 'ip2']"
      const pktsPerFlow = row['ip.pkts_per_flow'];
      let srcIp = null;
      let dstIp = null;
      
      if (pktsPerFlow && typeof pktsPerFlow === 'string') {
        // Parse the Python list string format: "['222.25.140.255', '222.25.140.74']"
        const matches = pktsPerFlow.match(/\['([^']+)',\s*'([^']+)'\]/);
        if (matches && matches.length === 3) {
          srcIp = matches[1];
          dstIp = matches[2];
        }
      }
      // Count source IPs
      if (srcIp && this.isValidIPv4(srcIp)) {
        srcIpCounts[srcIp] = (srcIpCounts[srcIp] || 0) + 1;
      }
      
      // Count destination IPs
      if (dstIp && this.isValidIPv4(dstIp)) {
        dstIpCounts[dstIp] = (dstIpCounts[dstIp] || 0) + 1;
      }
    });


    // Convert to sorted arrays (top 10)
    const topSrcIPs = Object.entries(srcIpCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([ip, count]) => ({ name: ip, value: count }));

    // Use destination IPs if no source IPs found
    const topDstIPs = topSrcIPs.length === 0 
      ? Object.entries(dstIpCounts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([ip, count]) => ({ name: ip, value: count }))
      : [];

    const result = { 
      topSrcIPs: topSrcIPs.length > 0 ? topSrcIPs : topDstIPs
    };
    
    return result;
  };

  const topSourcesData = this.state.attackRows && this.state.attackRows.length > 0 ? analyzeTopSources() : null;
  

  return (
    <>
      <SectionTitle>Prediction Results</SectionTitle>
      
      { ((mode === 'offline' && predictStats && modelId && this.state.testingPcapFile) || (mode === 'online' && (this.state.hasResultsShown || aggregateNormal > 0 || aggregateMalicious > 0 || lastSliceStats || (this.state.attackRows && this.state.attackRows.length > 0)))) ? (
        <>
          <Panel
            title="Prediction Summary"
            description={`${mode === 'offline' ? `PCAP file ${this.state.testingPcapFile || 'N/A'}` : `Interface ${this.state.interface || 'N/A'}`} · model ${modelId || 'N/A'}`}
          >
            <StatTiles items={[
              { label: 'Total Flows', value: totalFlows },
              { label: 'Normal Flows', value: normalFlows, color: colors.success },
              { label: 'Malicious Flows', value: maliciousFlows || 0, color: maliciousFlows > 0 ? colors.error : undefined },
              { label: 'Malicious Rate', value: (maliciousRate * 100).toFixed(1), suffix: '%', color: maliciousRate > 0 ? colors.error : undefined },
            ]} />
            {predictOutput && (
              <Alert
                type={maliciousFlows > 0 ? 'error' : 'success'}
                showIcon
                message={predictOutput}
              />
            )}
          </Panel>

          <Row gutter={16}>
            <Col xs={24} lg={12}>
              <Panel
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
                title="Top IP Addresses"
                description="IP addresses most frequently involved in malicious flows"
                style={{ height: 'calc(100% - 16px)' }}
              >
                {topSourcesData && topSourcesData.topSrcIPs && topSourcesData.topSrcIPs.length > 0 ? (
                  <Bar
                    data={topSourcesData.topSrcIPs}
                    xField="value"
                    yField="name"
                    seriesField="name"
                    legend={false}
                    color={colors.error}
                    label={{
                      position: 'right',
                      formatter: (datum) => datum.value,
                    }}
                    height={Math.max(topSourcesData.topSrcIPs.length * 40, 280)}
                  />
                ) : (
                  <EmptyState description="No malicious flows detected yet" style={{ minHeight: 300, display: 'flex', flexDirection: 'column', justifyContent: 'center' }} />
                )}
              </Panel>
            </Col>
          </Row>

          {this.state.attackRows && this.state.attackRows.length > 0 && (
            <>
              <SectionTitle>Malicious Flows</SectionTitle>
              <Panel>
                <Table
                  dataSource={this.state.attackRows}
                  columns={[...this.state.attackFlowColumns, ...this.state.mitigationColumns]}
                  size="small"
                  style={{ width: '100%' }}
                  scroll={{ x: 'max-content' }}
                  pagination={{ ...this.state.attackPagination, showSizeChanger: true, showTotal: (total) => `Total ${total} flows` }}
                  onChange={(pagination) => onSyncPaginate(pagination)}
                />
              </Panel>
            </>
          )}
          
          <Modal
            title="LIME Explanation"
            open={this.state.limeModalVisible}
            onCancel={() => this.setState({ limeModalVisible: false })}
            footer={<Button onClick={() => this.setState({ limeModalVisible: false })}>Close</Button>}
            width={700}
          >
            <Table
              dataSource={(this.state.limeValues || []).map((row, idx) => ({ key: idx + 1, ...row }))}
              columns={[
                { title: 'Feature', dataIndex: 'feature' },
                { title: 'Value', dataIndex: 'value' },
              ]}
              size="small"
              pagination={{ pageSize: 10 }}
            />
          </Modal>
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
              <>
                <div className="assistant-markdown" style={{ maxHeight: 500, overflowY: 'auto' }}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {this.state.assistantText || ''}
                  </ReactMarkdown>
                </div>
              </>
            )}
          </Modal>
        </>
      ) : (
        <Panel>
          <EmptyState description={mode === 'offline' ? 'Select a model and a PCAP file, then predict' : 'Select a model and an interface, then start'} />
        </Panel>
      )}
    </>
  );
}
