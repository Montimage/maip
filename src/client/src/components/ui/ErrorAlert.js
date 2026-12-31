import React from 'react';
import { Alert } from 'antd';
import { errorMessage } from '../../utils/notify';

/** Inline error for a section that failed to load. `error` may be a string, an Error or an API response. */
export default function ErrorAlert({ title = 'Something went wrong', error, action, style }) {
  if (!error) return null;
  return (
    <Alert
      type="error"
      showIcon
      message={title}
      description={errorMessage(error)}
      action={action}
      style={{ marginBottom: 16, ...style }}
    />
  );
}
