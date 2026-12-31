import React from 'react';
import { Col, Flex, Form, InputNumber, Row, Select, Tooltip, Typography } from 'antd';
import { Panel } from './ui';
import { FORM_LAYOUT, FEATURES_OPTIONS } from '../constants';

const FEATURE_OPTIONS = (FEATURES_OPTIONS || []).map((f) => ({ value: f, label: f }));

const PARAMS = [
  ['nb_epoch_cnn', 'Epochs (CNN)', 'In convolutional neural networks (CNN), the number of epochs determines how many times the model will iterate over the training data during the training process.'],
  ['batch_size_cnn', 'Batch Size', 'Batch size in CNN refers to the number of samples that are processed together in a single forward and backward pass during each epoch of training.'],
  ['nb_epoch_sae', 'Epochs (SAE)', 'In Stacked Autoencoder (SAE), the number of epochs determines how many times this encoding-decoding process is repeated during training.'],
  ['batch_size_sae', 'Batch Size', 'Batch size in a SAE determines the number of samples processed together in each training iteration.'],
];

/**
 * "Training Configuration" panel shared by the Build and Retrain pages: feature list, optional
 * training ratio, CNN/SAE epochs and batch sizes, and the page's action buttons at the bottom.
 * params: { nb_epoch_cnn, batch_size_cnn, nb_epoch_sae, batch_size_sae }; onParamChange(key, value).
 * Leave trainingRatio undefined to hide the ratio field.
 */
export default function TrainingParams({
  featureList, onFeatureListChange, trainingRatio, onTrainingRatioChange,
  params, onParamChange, disabled, actions,
}) {
  return (
    <Panel title="Training Configuration" description="Configure feature selection and training parameters">
      <Form {...FORM_LAYOUT} style={{ maxWidth: 700 }}>
        <Form.Item label="Feature List">
          <Tooltip title="Select feature lists used to build models.">
            <Select value={featureList} onChange={onFeatureListChange} options={FEATURE_OPTIONS} disabled={disabled} />
          </Tooltip>
        </Form.Item>
        {trainingRatio !== undefined && (
          <Form.Item label="Training Ratio">
            <Tooltip title="The proportion of data used for training compared to the total dataset: 0.7 means 70% for training and 30% for testing/validation.">
              <InputNumber value={trainingRatio} min={0} max={1} step={0.1} onChange={onTrainingRatioChange} disabled={disabled} style={{ width: '100%' }} />
            </Tooltip>
          </Form.Item>
        )}

        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>Training parameters</Typography.Text>

        <Row gutter={24}>
          {PARAMS.map(([key, label, tip]) => (
            <Col span={12} key={key}>
              <Form.Item label={label}>
                <Tooltip title={tip}>
                  <InputNumber
                    value={params[key]}
                    min={1} max={1000}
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
