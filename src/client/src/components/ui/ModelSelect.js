import React from 'react';
import { Select } from 'antd';

/**
 * Model picker used by every page that works on a model. `models` is either antd options
 * ([{ value, label }]) or the models list from the API ([{ modelId }]).
 */
export default function ModelSelect({ models = [], value, onChange, disabled, placeholder = 'Select a model…', style, ...rest }) {
  const options = models.map((m) => (m && m.value !== undefined ? m : { value: m.modelId, label: m.modelId }));
  return (
    <Select
      showSearch
      allowClear
      placeholder={placeholder}
      aria-label="Model"
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={options}
      optionFilterProp="label"
      style={{ width: '100%', ...style }}
      {...rest}
    />
  );
}
