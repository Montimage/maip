import React from 'react';
import { Card, Col, Row, Statistic } from 'antd';

/**
 * Row of key figures (status, counts, ids) shown the same way on every page.
 * items: [{ label, value, suffix?, color? }]; value can be a node such as <StatusTag status="done" />.
 */
export default function StatTiles({ items, style }) {
  const span = Math.max(6, Math.floor(24 / Math.max(items.length, 1)));
  return (
    <Row gutter={[16, 16]} style={{ marginBottom: 16, ...style }}>
      {items.map(({ label, value, suffix, color }) => (
        <Col key={label} xs={24} sm={12} md={span}>
          <Card size="small">
            <Statistic
              title={label}
              value={value ?? '-'}
              suffix={suffix}
              valueStyle={{ fontSize: 18, lineHeight: '28px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...(color ? { color } : {}) }}
              formatter={typeof value === 'object' && value !== null ? () => value : undefined}
            />
          </Card>
        </Col>
      ))}
    </Row>
  );
}
