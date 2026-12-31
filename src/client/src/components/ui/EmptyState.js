import React from 'react';
import { Empty } from 'antd';

/** Placeholder for a section with nothing to show yet, with an optional call to action. */
export default function EmptyState({ description = 'No data', action, image, style }) {
  return (
    <Empty
      image={image || Empty.PRESENTED_IMAGE_SIMPLE}
      description={description}
      style={{ padding: '32px 0', ...style }}
    >
      {action}
    </Empty>
  );
}
