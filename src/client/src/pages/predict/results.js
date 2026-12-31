import React from 'react';
import { Bar, Pie } from '../../components/charts';
import { EmptyState, SectionTitle } from '../../components/ui';
import { colors } from '../../theme';
import { CheckCircleOutlined, FileTextOutlined, WarningOutlined } from '@ant-design/icons';
import { Button, Card, Col, Modal, Row, Spin, Statistic, Table, Tag } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Anomaly prediction page: flow statistics, charts and the attack flows table.
 * Method of PredictPage: called as this.renderResults(), so `this` is the page.
 */
export function renderResults() {
  const { mode, modelId, predictStats, aggregateNormal, aggregateMalicious, lastSliceStats } = this.state;

  let tableConfig, maliciousFlows, predictOutput;
  let normalFlows = 0;
  let totalFlows = 0;
  
  // Handle both offline and online modes
  if (mode === 'online' && (aggregateNormal > 0 || aggregateMalicious > 0)) {
    normalFlows = aggregateNormal;
    maliciousFlows = aggregateMalicious;
    totalFlows = normalFlows + maliciousFlows;
    const dataSource = [{ key: 'agg', "Normal flows": String(normalFlows), "Malicious flows": String(maliciousFlows), "Total flows": String(totalFlows) }];
    const columns = [
      { title: 'Normal flows', dataIndex: 'Normal flows', align: 'center' },
      { title: 'Malicious flows', dataIndex: 'Malicious flows', align: 'center' },
      { title: 'Total flows', dataIndex: 'Total flows', align: 'center' },
    ];
    tableConfig = { dataSource, columns, pagination: false };
  } else if (mode === 'online' && lastSliceStats) {
    const values = lastSliceStats.trim().split('\n')[1].split(',');
    const n = parseInt(values[0], 10) || 0;
    const m = parseInt(values[1], 10) || 0;
    normalFlows = n; maliciousFlows = m; totalFlows = n + m;
    const dataSource = [{ key: 'last', "Normal flows": values[0], "Malicious flows": values[1], "Total flows": values[2] }];
    const columns = [
      { title: 'Normal flows', dataIndex: 'Normal flows', align: 'center' },
      { title: 'Malicious flows', dataIndex: 'Malicious flows', align: 'center' },
      { title: 'Total flows', dataIndex: 'Total flows', align: 'center' },
    ];
    tableConfig = { dataSource, columns, pagination: false };
  } else if (mode === 'offline' && predictStats) {
    const predictResult = this.handleTablePredictStats(predictStats);
    tableConfig = predictResult.tableConfig;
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
          {/* Flow Statistics - DPI Style */}
          <Card style={{ marginBottom: 24 }}>
            <div style={{ textAlign: 'center', marginBottom: 16 }}>
              <strong style={{ fontSize: 16 }}>Prediction Summary</strong>
            </div>
            <Row gutter={8}>
              <Col xs={24} sm={8} md={4}>
                <Card hoverable size="small" style={{ textAlign: 'center', minHeight: '92px' }}>
                  <Statistic
                    title={mode === 'offline' ? 'PCAP File' : 'Interface'}
                    value={mode === 'offline' ? (this.state.testingPcapFile || 'N/A') : (this.state.interface || 'N/A')}
                    valueStyle={{ fontSize: 11, fontWeight: 'bold', color: colors.purple, wordBreak: 'break-word', whiteSpace: 'normal', lineHeight: '1.3' }}
                    prefix={<FileTextOutlined style={{ color: colors.purple, fontSize: '14px' }} />}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={8} md={5}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="Total Flows"
                    value={totalFlows}
                    valueStyle={{ fontSize: 20, fontWeight: 'bold', color: colors.primary }}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={8} md={5}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="Normal Flows"
                    value={normalFlows}
                    valueStyle={{ fontSize: 20, fontWeight: 'bold', color: colors.success }}
                    prefix={<CheckCircleOutlined />}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={8} md={5}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="Malicious Flows"
                    value={maliciousFlows}
                    valueStyle={{ fontSize: 20, fontWeight: 'bold', color: maliciousFlows > 0 ? colors.error : colors.success }}
                    prefix={<WarningOutlined />}
                  />
                </Card>
              </Col>
              <Col xs={24} sm={8} md={5}>
                <Card hoverable size="small" style={{ textAlign: 'center' }}>
                  <Statistic
                    title="Malicious Rate"
                    value={(maliciousRate * 100).toFixed(1)}
                    suffix="%"
                    valueStyle={{ fontSize: 20, fontWeight: 'bold', color: maliciousRate > 0 ? colors.error : colors.success }}
                  />
                </Card>
              </Col>
            </Row>
            
            {/* Prediction Status Banner - Centered below the boxes, inside card */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 24 }}>
              <span style={{ fontSize: 16, fontWeight: 'bold' }}>{predictOutput}</span>
              {maliciousFlows > 0 ? (
                <Tag color="error" icon={<WarningOutlined />}>MALICIOUS DETECTED</Tag>
              ) : (
                <Tag color="success" icon={<CheckCircleOutlined />}>NORMAL TRAFFIC</Tag>
              )}
            </div>
          </Card>
          
          {/* Visualizations */}
          <Row gutter={16} style={{ marginBottom: 24 }}>
            <Col xs={24} lg={12}>
              <Card style={{ height: '100%' }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Flow Distribution</h3>
                  <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                    Proportion of normal vs malicious flows detected by the model
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 300 }}>
                  <Pie {...donutConfig} style={{ height: 280 }} />
                </div>
              </Card>
            </Col>
            <Col xs={24} lg={12}>
              <Card style={{ height: '100%' }}>
                <div style={{ marginBottom: 16 }}>
                  <h3 style={{ fontSize: '16px', marginBottom: 4, fontWeight: 600 }}>Top IP Addresses</h3>
                  <span style={{ fontSize: '13px', color: 'var(--maip-text-secondary)' }}>
                    IP addresses most frequently involved in malicious flows
                  </span>
                </div>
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
              </Card>
            </Col>
          </Row>
          
          {this.state.attackRows && this.state.attackRows.length > 0 && (
            <>
              <SectionTitle>Malicious Flows</SectionTitle>
              <Card>
                <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3 style={{ fontSize: '16px', fontWeight: 600, margin: 0 }}>Detected Malicious Flows</h3>
                </div>
                <Table
                  dataSource={this.state.attackRows}
                  columns={[...this.state.attackFlowColumns, ...this.state.mitigationColumns]}
                  size="small"
                  style={{ width: '100%' }}
                  scroll={{ x: 'max-content' }}
                  pagination={{ ...this.state.attackPagination, showSizeChanger: true, showTotal: (total) => `Total ${total} flows` }}
                  onChange={(pagination) => onSyncPaginate(pagination)}
                />
              </Card>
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
      ) : null}

    </>
  );
}
