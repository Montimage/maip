import React from 'react';
import { Bar } from '../../components/charts';

const POSITIVE = '#0693e3';
const NEGATIVE = '#EB144C';
const colorOf = (v) => (v > 0 ? POSITIVE : NEGATIVE);

/**
 * Horizontal bars of feature contributions (SHAP and LIME pages): blue pushes towards the
 * malicious class, red towards normal.
 *   <XaiBar data={[{ feature, value }]} valueKey="value" />
 */
export default function XaiBar({ data, valueKey, ...rest }) {
  return (
    <Bar
      data={data}
      isStack
      xField={valueKey}
      yField="feature"
      label={false}
      color={(d) => colorOf(d[valueKey])}
      barStyle={(d) => ({ fill: colorOf(d[valueKey]) })}
      legend={false}
      tooltip={{
        showMarkers: false,
        customItems: (items) => items.map((it) => ({ ...it, color: colorOf(it?.data?.[valueKey] ?? 0) })),
      }}
      interactions={[]}
      {...rest}
    />
  );
}
