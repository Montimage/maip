import React from 'react';
import { Divider, Flex, Typography } from 'antd';

/**
 * Heading that starts a section of a page ("Configuration", "Results", ...), with optional
 * actions on the right. Replaces <Divider orientation="left"><h2 ...>...</h2></Divider>.
 */
export default function SectionTitle({ children, extra, style }) {
  return (
    <Divider orientation="left" orientationMargin={0} style={{ margin: '32px 0 16px', ...style }}>
      <Flex align="center" gap={12}>
        <Typography.Title level={4} style={{ margin: 0 }}>{children}</Typography.Title>
        {extra}
      </Flex>
    </Divider>
  );
}
