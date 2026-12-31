import React from 'react';
import { Flex, Typography } from 'antd';

/**
 * Label + control for configuration rows outside antd Forms. Labels have no colon, like the
 * Form labels (colon is off in the theme). <Field label="Model" required><ModelSelect /></Field>
 */
export default function Field({ label, required, children, style }) {
  return (
    <Flex align="center" gap={8} wrap="wrap" style={style}>
      <Typography.Text strong style={{ whiteSpace: 'nowrap' }}>
        {required && <span style={{ color: 'var(--maip-error, #ff4d4f)', marginRight: 4 }}>*</span>}
        {label}
      </Typography.Text>
      {children}
    </Flex>
  );
}
