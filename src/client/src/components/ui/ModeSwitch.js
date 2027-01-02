import React from 'react';
import { Segmented, Tooltip } from 'antd';
import { LockOutlined } from '@ant-design/icons';

/**
 * Offline (PCAP) / Online (interface) switch shared by DPI, Predict and Rules.
 * Online is locked for users who may not capture live traffic. testId: optional data-testid.
 */
export default function ModeSwitch({ value, onChange, canOnline = true, disabled, testId }) {
  return (
    <Segmented
      data-testid={testId}
      value={value}
      disabled={disabled}
      onChange={onChange}
      options={[
        { value: 'offline', label: 'Offline (PCAP)' },
        {
          value: 'online',
          disabled: !canOnline,
          label: canOnline ? 'Online (interface)' : (
            <Tooltip title="Admin access required"><span>Online (interface) <LockOutlined /></span></Tooltip>
          ),
        },
      ]}
    />
  );
}
