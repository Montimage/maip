import React from 'react';
import PcapPicker from '../../components/PcapPicker';
import { ModelSelect, SectionTitle } from '../../components/ui';
import { colors } from '../../theme';
import { getFilteredModelsOptions } from '../../utils';
import { LockOutlined, PlayCircleOutlined, StopOutlined } from '@ant-design/icons';
import { Button, Card, Col, Divider, InputNumber, Row, Select, Space, Tooltip, message } from 'antd';

// Results of a previous prediction, cleared whenever the PCAP changes
const EMPTY_PREDICTION = {
  testingDataset: null,
  wasUploaded: false,
  predictStats: null,
  attackRows: [],
  attackFlowColumns: [],
  mitigationColumns: [],
  attackCsv: null,
};

/**
 * Anomaly prediction page: model, mode and input configuration.
 * Method of PredictPage: called as this.renderConfiguration(), so `this` is the page.
 */
export function renderConfiguration() {
  const { models } = this.props;
  const { mode, isRunning, isCapturing } = this.state;

  const modelsOptions = getFilteredModelsOptions(models);

  return (
    <>
      <SectionTitle>Configuration</SectionTitle>
      
      <Card style={{ marginBottom: 16 }}>
        <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
          <Col flex="none">
            <strong style={{ marginRight: 8 }}>Mode:</strong>
          </Col>
          <Col flex="none">
            <Select
              value={mode}
              onChange={(value) => {
                // Prevent switching to online if user doesn't have permission
                if (value === 'online' && !this.props.canPerformOnlineActions) {
                  message.warning('Administrator privileges required for online predictions');
                  return;
                }
                this.setState({ 
                  mode: value,
                  predictStats: null,
                  attackRows: [],
                  aggregateNormal: 0,
                  aggregateMalicious: 0,
                  lastSliceStats: null,
                  hasResultsShown: false,
                });
              }}
              style={{ width: 200 }}
              disabled={isRunning || isCapturing}
            >
              <Select.Option value="offline">Offline (PCAP)</Select.Option>
              <Select.Option value="online" disabled={!this.props.canPerformOnlineActions}>
                <Tooltip title={!this.props.canPerformOnlineActions ? "Admin access required" : ""}>
                  Online (Interface) {!this.props.canPerformOnlineActions && <LockOutlined />}
                </Tooltip>
              </Select.Option>
            </Select>
          </Col>
        </Row>
        
        <Divider style={{ margin: '16px 0' }} />
      
      {mode === 'offline' ? (
        <>
          <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
            <Col span={6} style={{ textAlign: 'right', paddingRight: 16 }}>
              <strong><span style={{ color: colors.error }}>* </span>Model:</strong>
            </Col>
            <Col span={18}>
              <ModelSelect
                models={modelsOptions}
                style={{ maxWidth: 500 }}
                value={this.state.modelId}
                disabled={isRunning}
                onChange={(value) => {
                  this.setState({ modelId: value, predictStats: null });
                }}
              />
            </Col>
          </Row>
          
          <Row gutter={16} align="top" style={{ marginBottom: 16 }}>
            <Col span={6} style={{ textAlign: 'right', paddingRight: 16 }}>
              <strong><span style={{ color: colors.error }}>* </span>PCAP File:</strong>
            </Col>
            <Col span={18}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <PcapPicker
                  pcaps={this.state.pcapFiles}
                  value={this.state.testingPcapFile}
                  uploaded={this.state.wasUploaded}
                  canUpload={this.props.isSignedIn}
                  disabled={isRunning}
                  uploadDisabled={!!this.state.testingPcapFile}
                  purpose="prediction"
                  onChange={(value) => {
                    if (value) {
                      // Forget the cached report of this PCAP to force a fresh analysis
                      try {
                        const map = JSON.parse(localStorage.getItem('pcapToReport') || '{}');
                        if (map && map[value]) {
                          delete map[value];
                          localStorage.setItem('pcapToReport', JSON.stringify(map));
                        }
                      } catch (e) {
                        // ignore
                      }
                    }
                    this.setState({ ...EMPTY_PREDICTION, testingPcapFile: value });
                  }}
                  onClear={() => this.setState({ ...EMPTY_PREDICTION, testingPcapFile: null })}
                  onUploaded={(name) => {
                    this.setState({ testingPcapFile: name, wasUploaded: true });
                    this.fetchPcapFiles();
                  }}
                />
              </div>
            </Col>
          </Row>
          
          <Row gutter={16} align="middle" style={{ marginTop: 24 }}>
            <Col span={6}></Col>
            <Col span={18}>
              <Button type="primary"
                icon={<PlayCircleOutlined />}
                onClick={this.handlePredictOffline}
                disabled={ isRunning || !this.state.modelId || !this.state.testingPcapFile }
                loading={isRunning}
              >
                Predict
              </Button>
            </Col>
          </Row>
        </>
      ) : (
        <>
          <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
            <Col span={6} style={{ textAlign: 'right', paddingRight: 16 }}>
              <strong><span style={{ color: colors.error }}>* </span>Model:</strong>
            </Col>
            <Col span={18}>
              <ModelSelect
                models={modelsOptions}
                style={{ maxWidth: 500 }}
                value={this.state.modelId}
                disabled={this.isModelIdPresent() || isCapturing}
                onChange={(value) => {
                  this.setState({ modelId: value });
                }}
              />
            </Col>
          </Row>
          
          <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
            <Col span={6} style={{ textAlign: 'right', paddingRight: 16 }}>
              <strong><span style={{ color: colors.error }}>* </span>Interface:</strong>
            </Col>
            <Col span={18}>
              <Select placeholder="Select a network interface ..."
                style={{ width: '100%', maxWidth: 500 }}
                allowClear showSearch
                disabled={isCapturing}
                value={this.state.interface}
                onChange={v => this.setState({ interface: v })}
                options={this.state.interfacesOptions}
              />
            </Col>
          </Row>
          
          <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
            <Col span={6} style={{ textAlign: 'right', paddingRight: 16 }}>
              <strong>Window (s):</strong>
            </Col>
            <Col span={18}>
              <InputNumber 
                min={3} 
                max={60} 
                disabled={isCapturing}
                value={this.state.windowSec} 
                defaultValue={10} 
                onChange={(v) => this.setState({ windowSec: v || 10 })}
                style={{ width: 100 }}
              />
            </Col>
          </Row>
          
          <Row gutter={16} align="middle" style={{ marginBottom: 16 }}>
            <Col span={6} style={{ textAlign: 'right', paddingRight: 16 }}>
              <strong>Duration (s):</strong>
            </Col>
            <Col span={18}>
              <InputNumber
                min={this.state.windowSec}
                max={3600}
                disabled={isCapturing}
                value={this.state.totalDurationSec}
                placeholder="Until Stop"
                onChange={(v) => this.setState({ totalDurationSec: (v === undefined || v === null) ? null : v })}
                style={{ width: 150 }}
              />
            </Col>
          </Row>
          
          <Row gutter={16} align="middle" style={{ marginTop: 24 }}>
            <Col span={6}></Col>
            <Col span={18}>
              <Space size="small">
                <Button
                  type="primary"
                  icon={<PlayCircleOutlined />}
                  onClick={this.handleButtonStart}
                  disabled={ isCapturing || !this.state.modelId || !this.state.interface }
                >
                  Start
                </Button>
                <Button
                  icon={<StopOutlined />}
                  onClick={this.handleButtonStop}
                  disabled={!isCapturing}
                >
                  Stop
                </Button>
              </Space>
            </Col>
          </Row>
        </>
      )}
      </Card>

    </>
  );
}
