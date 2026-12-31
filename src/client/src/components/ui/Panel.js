import React from 'react';
import { Card, Flex, Typography } from 'antd';

/**
 * The box used for every block of a page: a bordered card with an optional title, a one-line
 * description and actions on the right. <Panel title="Protocol Timeline" description="...">chart</Panel>
 */
export default function Panel({ title, description, extra, children, style, bodyStyle, ...rest }) {
  return (
    <Card style={{ marginBottom: 16, ...style }} styles={bodyStyle ? { body: bodyStyle } : undefined} {...rest}>
      {(title || description || extra) && (
        <Flex justify="space-between" align="flex-start" gap={12} wrap="wrap" style={{ marginBottom: 16 }}>
          <div style={{ minWidth: 0 }}>
            {title && <Typography.Title level={5} style={{ margin: 0 }}>{title}</Typography.Title>}
            {description && <Typography.Text type="secondary">{description}</Typography.Text>}
          </div>
          {extra && <Flex gap={8} wrap="wrap">{extra}</Flex>}
        </Flex>
      )}
      {children}
    </Card>
  );
}
