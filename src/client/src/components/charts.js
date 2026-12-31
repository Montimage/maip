/**
 * @ant-design/plots charts that follow the light / dark mode. Import charts from here
 * instead of '@ant-design/plots':  import { Column, Pie } from '../components/charts';
 * A `theme` prop given by the page still wins.
 */
import React from 'react';
import * as Plots from '@ant-design/plots';
import useChartTheme from '../hooks/useChartTheme';

// G2's dark theme with a transparent background, so charts sit on the card's own color
Plots.G2.registerTheme('maip-dark', { ...Plots.G2.getTheme('dark'), background: 'transparent' });

// Hovering a bar highlights the bars of the same color (used by the configs in utils: 'element-link')
Plots.G2.registerInteraction('element-link', {
  start: [
    {
      trigger: 'interval:mouseenter',
      action: 'element-link-by-color:link',
    },
  ],
  end: [
    {
      trigger: 'interval:mouseleave',
      action: 'element-link-by-color:unlink',
    },
  ],
});

const themed = (Chart, name) => {
  const Themed = React.forwardRef((props, ref) => {
    const theme = useChartTheme() === 'dark' ? 'maip-dark' : 'default';
    return <Chart ref={ref} theme={theme} {...props} />;
  });
  Themed.displayName = name;
  return Themed;
};

export const Area = themed(Plots.Area, 'Area');
export const Bar = themed(Plots.Bar, 'Bar');
export const Box = themed(Plots.Box, 'Box');
export const Column = themed(Plots.Column, 'Column');
export const Heatmap = themed(Plots.Heatmap, 'Heatmap');
export const Histogram = themed(Plots.Histogram, 'Histogram');
export const Line = themed(Plots.Line, 'Line');
export const Pie = themed(Plots.Pie, 'Pie');
export const RingProgress = themed(Plots.RingProgress, 'RingProgress');
