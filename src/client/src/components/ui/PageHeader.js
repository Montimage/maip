import React from 'react';
import { Button, Flex, Popover, Typography } from 'antd';
import { QuestionCircleOutlined } from '@ant-design/icons';

const { Title, Paragraph } = Typography;

/**
 * Page title, optional subtitle and actions on the right. Used by PageLayout.
 * `help` (text or nodes) explains the page in a popover opened from a "?" next to the title.
 */
export default function PageHeader({ title, subtitle, extra, help }) {
  if (!title && !subtitle && !extra) return null;
  return (
    <Flex justify="space-between" align="flex-start" gap={16} wrap="wrap" style={{ marginBottom: 24 }}>
      <div style={{ minWidth: 0 }}>
        {title && (
          <Flex align="center" gap={8}>
            <Title level={2} style={{ margin: 0 }}>{title}</Title>
            {help && (
              <Popover content={<div style={{ maxWidth: 480 }}>{help}</div>} title="How it works" trigger="click" placement="bottomLeft">
                <Button type="text" shape="circle" icon={<QuestionCircleOutlined />} aria-label="How it works" />
              </Popover>
            )}
          </Flex>
        )}
        {subtitle && <Paragraph type="secondary" style={{ margin: '4px 0 0' }}>{subtitle}</Paragraph>}
      </div>
      {extra && <Flex gap={8} wrap="wrap">{extra}</Flex>}
    </Flex>
  );
}
