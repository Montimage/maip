import React from 'react';
import { Col, Flex, Form, InputNumber, Row, Select, Tooltip, Typography } from 'antd';
import { Panel } from './ui';
import { FORM_LAYOUT, FEATURE_SET_OPTIONS, DEFAULT_FEATURE_SET } from '../constants';

// Defaults of the server (deep-learning/models.py DEFAULTS)
export const DEFAULT_TRAINING_PARAMETERS = { feature_set: DEFAULT_FEATURE_SET, epochs: 15, batch_size: 256 };

const PARAMS = [
  ['epochs', 'Epochs', 1, 200, 'Maximum number of passes over the training data. Training stops earlier when the validation loss stops improving (3 epochs without progress).'],
  ['batch_size', 'Batch size', 16, 4096, 'Number of flows processed together in each training step.'],
];

/**
 * "Training Configuration" panel shared by the Build and Retrain pages: feature set, optional
 * training ratio, epochs and batch size, and the page's action buttons at the bottom.
 * params: { feature_set, epochs, batch_size }; onParamChange(key, value).
 * Leave trainingRatio undefined to hide the ratio field; showFeatureSet={false} hides the feature set
 * (retraining keeps the features of the original model).
 */
export default function TrainingParams({
  trainingRatio, onTrainingRatioChange, params, onParamChange, disabled, actions, showFeatureSet = true,
}) {
  return (
    <Panel title="Training Configuration" description="SAE-dense model: two stacked-autoencoder branches and a dense classifier; the alert threshold is chosen on validation data for at most 1% false alarms">
      <Form {...FORM_LAYOUT} style={{ maxWidth: 700 }}>
        {showFeatureSet && (
          <Form.Item label="Feature Set">
            <Tooltip title="Per-flow statistics only, or with 8 features about the flow's destination host in the same capture (how many flows, sources and ports it sees, how many are tiny or half-open). The context catches floods and scans spread over many flows.">
              <Select
                data-testid="training-feature-set"
                value={params.feature_set || DEFAULT_FEATURE_SET}
                onChange={(v) => onParamChange('feature_set', v)}
                options={FEATURE_SET_OPTIONS}
                disabled={disabled}
              />
            </Tooltip>
          </Form.Item>
        )}
        {trainingRatio !== undefined && (
          <Form.Item label="Training Ratio">
            <Tooltip title="Share of the data used for training (the last 20% of it for validation); the rest is the test set. With two or more captures of each class, whole captures go to training or test.">
              <InputNumber data-testid="training-ratio" aria-label="Training ratio" value={trainingRatio} min={0.1} max={0.9} step={0.1} onChange={onTrainingRatioChange} disabled={disabled} style={{ width: '100%' }} />
            </Tooltip>
          </Form.Item>
        )}

        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>Training parameters</Typography.Text>

        <Row gutter={24}>
          {PARAMS.map(([key, label, min, max, tip]) => (
            <Col span={12} key={key}>
              <Form.Item label={label}>
                <Tooltip title={tip}>
                  <InputNumber
                    data-testid={`training-${key}`}
                    aria-label={label}
                    value={params[key]}
                    min={min} max={max}
                    style={{ width: '100%' }}
                    disabled={disabled}
                    onChange={(v) => onParamChange(key, v)}
                  />
                </Tooltip>
              </Form.Item>
            </Col>
          ))}
        </Row>

        {actions && <Flex justify="flex-end" gap={8} wrap="wrap" style={{ marginTop: 8 }}>{actions}</Flex>}
      </Form>
    </Panel>
  );
}
