import React from 'react';
import PcapPicker from '../../components/PcapPicker';
import { Field, ModelSelect, Panel, SectionTitle } from '../../components/ui';
import { getFilteredModelsOptions } from '../../utils';
import { LockOutlined, PlayCircleOutlined, StopOutlined } from '@ant-design/icons';
import { Button, Flex, InputNumber, Select, Space, Tooltip, message } from 'antd';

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

      <Panel>
        <Flex gap={16} wrap="wrap" align="center">
          <Field label="Mode">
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
              style={{ width: 180 }}
              disabled={isRunning || isCapturing}
            >
              <Select.Option value="offline">Offline (PCAP)</Select.Option>
              <Select.Option value="online" disabled={!this.props.canPerformOnlineActions}>
                <Tooltip title={!this.props.canPerformOnlineActions ? "Admin access required" : ""}>
                  Online (Interface) {!this.props.canPerformOnlineActions && <LockOutlined />}
                </Tooltip>
              </Select.Option>
            </Select>
          </Field>

          <Field label="Model" required>
            <ModelSelect
              models={modelsOptions}
              style={{ width: 240 }}
              value={this.state.modelId}
              disabled={mode === 'offline' ? isRunning : (this.isModelIdPresent() || isCapturing)}
              onChange={(value) => {
                this.setState(mode === 'offline' ? { modelId: value, predictStats: null } : { modelId: value });
              }}
            />
          </Field>

          {mode === 'offline' ? (
            <>
              <Field label="PCAP file" required>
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
              </Field>
              <Button type="primary"
                icon={<PlayCircleOutlined />}
                onClick={this.handlePredictOffline}
                disabled={ isRunning || !this.state.modelId || !this.state.testingPcapFile }
                loading={isRunning}
              >
                Predict
              </Button>
            </>
          ) : (
            <>
              <Field label="Interface" required>
                <Select placeholder="Select a network interface ..."
                  style={{ width: 220 }}
                  allowClear showSearch
                  disabled={isCapturing}
                  value={this.state.interface}
                  onChange={v => this.setState({ interface: v })}
                  options={this.state.interfacesOptions}
                />
              </Field>
              <Field label="Window (s)">
                <InputNumber
                  min={3}
                  max={60}
                  disabled={isCapturing}
                  value={this.state.windowSec}
                  defaultValue={10}
                  onChange={(v) => this.setState({ windowSec: v || 10 })}
                  style={{ width: 90 }}
                />
              </Field>
              <Field label="Duration (s)">
                <InputNumber
                  min={this.state.windowSec}
                  max={3600}
                  disabled={isCapturing}
                  value={this.state.totalDurationSec}
                  placeholder="Until Stop"
                  onChange={(v) => this.setState({ totalDurationSec: (v === undefined || v === null) ? null : v })}
                  style={{ width: 120 }}
                />
              </Field>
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
            </>
          )}
        </Flex>
      </Panel>
    </>
  );
}
