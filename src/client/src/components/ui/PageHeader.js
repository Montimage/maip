import React from 'react';
import { Flex, Typography } from 'antd';

const { Title, Paragraph } = Typography;

/** Page title, optional subtitle and actions on the right. Used by LayoutPage. */
export default function PageHeader({ title, subtitle, extra }) {
  if (!title && !subtitle && !extra) return null;
  return (
    <Flex justify="space-between" align="flex-start" gap={16} wrap="wrap" style={{ marginBottom: 24 }}>
      <div style={{ minWidth: 0 }}>
        {title && <Title level={2} style={{ margin: 0 }}>{title}</Title>}
        {subtitle && <Paragraph type="secondary" style={{ margin: '4px 0 0' }}>{subtitle}</Paragraph>}
      </div>
      {extra && <Flex gap={8} wrap="wrap">{extra}</Flex>}
    </Flex>
  );
}
