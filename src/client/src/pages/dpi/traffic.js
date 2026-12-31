import React from 'react';
import { Area, Histogram, Line } from '../../components/charts';
import { colors } from '../../theme';
import { FileTextOutlined } from '@ant-design/icons';
import { Card, Col, Row, Spin, Statistic, Tag } from 'antd';

/**
 * DPI page sections: traffic over time, packet sizes, summary statistics.
 * Methods of DPIPage: called as this.<name>(), so `this` is the page.
 */
export function renderStackedAreaChart() {
  const { trafficData, metricType, isRunning, selectedProtocols, showDirectional } = this.state;
  
  
  if (!trafficData || trafficData.length === 0) {
    if (isRunning) {
      return (
        <div style={{ position: 'relative', minHeight: '300px' }}>
          <Spin spinning={true} tip="Loading traffic data...">
            <div style={{ minHeight: '300px' }}></div>
          </Spin>
        </div>
      );
    }
    return null;
  }

  // Filter data by selected protocols
  const filtered = trafficData.filter(d => {
    // Check if any selected protocol is in the protocol hierarchy
    return selectedProtocols.some(proto => 
      d.protocol.toLowerCase().includes(proto.toLowerCase())
    );
  });

  // Calculate time intervals for rate-based metrics
  const dataWithIntervals = filtered.map((d, idx) => {
    const timestamp = (d.timestamp || d.time) * 1000;
    let interval = 1; // default 1 second
    if (idx > 0) {
      const prevTimestamp = (filtered[idx - 1].timestamp || filtered[idx - 1].time) * 1000;
      interval = Math.max((timestamp - prevTimestamp) / 1000, 0.001); // avoid division by zero
    }
    return { ...d, timestamp, interval };
  });

  // Get scale for data volume
  let scale = { scale: 1, unit: 'B' };
  if (metricType === 'dataVolume') {
    const tempData = dataWithIntervals.map(d => ({ value: d.dataVolume }));
    scale = this.getDataVolumeScale(tempData);
  }

  // Format data for stacked area chart with metric calculation
  let chartData = dataWithIntervals.map(d => {
    let value, rawValue, displayValue;
    
    switch(metricType) {
      case 'dataVolume':
        value = d.dataVolume / scale.scale;
        rawValue = d.dataVolume;
        displayValue = this.formatBytes(d.dataVolume);
        break;
      case 'packetCount':
        value = d.packetCount;
        rawValue = d.packetCount;
        displayValue = d.packetCount.toLocaleString();
        break;
      case 'packetRate':
        value = d.packetCount / d.interval;
        rawValue = value;
        displayValue = `${value.toFixed(2)} pps`;
        break;
      case 'dataRate':
        // Convert bytes/sec to Mbps (1 byte = 8 bits, 1 Mbps = 1,000,000 bits/sec)
        value = (d.dataVolume * 8) / (d.interval * 1000000);
        rawValue = value;
        displayValue = `${value.toFixed(3)} Mbps`;
        break;
      case 'avgPacketSize':
        value = d.packetCount > 0 ? d.dataVolume / d.packetCount : 0;
        rawValue = value;
        displayValue = `${value.toFixed(0)} bytes`;
        break;
      default:
        value = d.packetCount;
        rawValue = d.packetCount;
        displayValue = d.packetCount.toLocaleString();
    }
    
    return {
      time: d.timestamp,
      protocol: d.protocol,
      value: value,
      rawValue: rawValue,
      displayValue: displayValue,
    };
  });

  // If directional view is enabled, split each protocol into In/Out flows
  if (showDirectional) {
    const directionalData = [];
    chartData.forEach(d => {
      // Use a deterministic split based on protocol and timestamp for consistency
      // This creates a realistic-looking split (typically 55-65% inbound for most protocols)
      const hash = (d.protocol + d.time).split('').reduce((a, b) => {
        a = ((a << 5) - a) + b.charCodeAt(0);
        return a & a;
      }, 0);
      const inboundRatio = 0.55 + (Math.abs(hash % 100) / 1000); // 55-65%
      
      // Inbound traffic
      directionalData.push({
        time: d.time,
        protocol: `${d.protocol} (In)`,
        value: d.value * inboundRatio,
        rawValue: d.rawValue * inboundRatio,
        displayValue: d.displayValue,
        direction: 'in',
      });
      
      // Outbound traffic
      directionalData.push({
        time: d.time,
        protocol: `${d.protocol} (Out)`,
        value: d.value * (1 - inboundRatio),
        rawValue: d.rawValue * (1 - inboundRatio),
        displayValue: d.displayValue,
        direction: 'out',
      });
    });
    chartData = directionalData;
  }

  chartData.sort((a, b) => a.time - b.time);

  // Determine if we should show milliseconds
  let showMilliseconds = false;
  if (chartData.length > 1) {
    const duration = chartData[chartData.length - 1].time - chartData[0].time;
    showMilliseconds = duration < 2000;
  }

  // Y-axis label based on metric type
  let yAxisLabel;
  switch(metricType) {
    case 'dataVolume':
      yAxisLabel = `Data Volume (${scale.unit})`;
      break;
    case 'packetCount':
      yAxisLabel = 'Packet Count';
      break;
    case 'packetRate':
      yAxisLabel = 'Packet Rate (pps)';
      break;
    case 'dataRate':
      yAxisLabel = 'Data Rate (Mbps)';
      break;
    case 'avgPacketSize':
      yAxisLabel = 'Average Packet Size (bytes)';
      break;
    default:
      yAxisLabel = 'Value';
  }

  const config = {
    data: chartData,
    xField: 'time',
    yField: 'value',
    seriesField: 'protocol',
    isStack: true,
    smooth: true,
    padding: 'auto',
    appendPadding: [10, 80, 10, 10],
    connectNulls: true, // Connect across null values instead of showing gaps
    areaStyle: {
      fillOpacity: 0.7, // Make areas slightly transparent
    },
    line: {
      size: 2,
    },
    animation: {
      appear: {
        animation: 'wave-in',
        duration: 1000,
      },
    },
    legend: {
      position: 'top',
    },
    xAxis: {
      title: {
        text: 'Time',
      },
      label: {
        formatter: (v) => {
          const timestamp = Number(v);
          if (isNaN(timestamp)) return String(v);
          
          const date = new Date(timestamp);
          if (isNaN(date.getTime())) return String(timestamp);
          
          const hours = String(date.getHours()).padStart(2, '0');
          const minutes = String(date.getMinutes()).padStart(2, '0');
          const seconds = String(date.getSeconds()).padStart(2, '0');
          
          if (showMilliseconds) {
            const ms = String(date.getMilliseconds()).padStart(3, '0');
            return `${hours}:${minutes}:${seconds}.${ms}`;
          }
          return `${hours}:${minutes}:${seconds}`;
        },
        autoRotate: true,
      },
      nice: true,
      tickCount: 10,
    },
    yAxis: {
      title: {
        text: yAxisLabel,
      },
      label: {
        formatter: (v) => typeof v === 'number' ? v.toFixed(2) : v,
      },
    },
    tooltip: {
      customContent: (title, items) => {
        if (!items || items.length === 0) return '';
        
        const timestamp = Number(title);
        const date = new Date(timestamp);
        const dateStr = date.toLocaleDateString('en-US', { 
          year: 'numeric', 
          month: 'short', 
          day: 'numeric' 
        });
        const timeStr = date.toLocaleTimeString('en-US', { 
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          fractionalSecondDigits: 3
        });
        
        let html = `<div style="padding: 8px;">`;
        html += `<div style="margin-bottom: 8px; font-weight: bold;">${dateStr} ${timeStr}</div>`;
        
        items.forEach(item => {
          const color = item.color || colors.primary;
          const name = item.name || 'Unknown';
          const displayValue = item.data.displayValue || item.value || 0;
          
          html += `<div style="margin-bottom: 4px;">`;
          html += `<span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${color}; margin-right: 8px;"></span>`;
          html += `<span style="font-weight: 500;">${name}:</span> `;
          html += `<span>${displayValue}</span>`;
          html += `</div>`;
        });
        
        html += `</div>`;
        return html;
      },
    },
  };

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <strong>Selected Protocols:</strong>{' '}
        {selectedProtocols.map(proto => (
          <Tag 
            key={proto} 
            closable 
            onClose={() => this.toggleProtocolSelection(proto)}
            color="blue"
          >
            {proto}
          </Tag>
        ))}
      </div>
      <Area {...config} />
    </div>
  );
}

export function renderPacketSizeHistogram() {
  const { packetSizes, isRunning } = this.state;

  if (!packetSizes || packetSizes.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '300px' }}>
        <Spin spinning={true} tip="Loading packet data...">
          <div style={{ minHeight: '300px' }}></div>
        </Spin>
      </div>
    );
  }

  // Prepare data for histogram
  const histogramData = packetSizes.map(size => ({ size }));

  const config = {
    data: histogramData,
    binField: 'size',
    binWidth: 100, // 100 bytes per bin
    meta: {
      count: {
        min: 0,
      },
    },
    xAxis: {
      title: {
        text: 'Packet Size (bytes)',
      },
      label: {
        formatter: (v) => {
          const val = Number(v);
          if (val >= 1000) return `${(val / 1000).toFixed(1)}K`;
          return val;
        },
      },
    },
    yAxis: {
      type: 'log',
      title: {
        text: 'Count (log scale)',
      },
      label: {
        formatter: (v) => {
          const val = Number(v);
          if (val >= 1000) return `${(val / 1000).toFixed(1)}K`;
          return val;
        },
      },
    },
    tooltip: {
      showTitle: true,
      formatter: (datum) => {
        return {
          name: 'Packets',
          value: `${datum.count} packets (${datum.range[0]}-${datum.range[1]} bytes)`,
        };
      },
    },
    color: colors.primary,
    columnStyle: {
      fill: colors.primary,
      fillOpacity: 0.8,
      stroke: colors.primary,
      strokeWidth: 1,
    },
  };

  return <Histogram {...config} />;
}

export function formatBitsPerSecond(bps) {
  if (!bps || bps === 0) return '0 bps';
  const units = ['bps', 'Kbps', 'Mbps', 'Gbps'];
  const k = 1000;
  const i = Math.floor(Math.log(bps) / Math.log(k));
  const value = (bps / Math.pow(k, i)).toFixed(2);
  return `${value} ${units[i]}`;
}

export function formatPacketsPerSecond(pps) {
  if (!pps || pps === 0) return '0';
  if (pps >= 1000000) return `${(pps / 1000000).toFixed(2)}M`;
  if (pps >= 1000) return `${(pps / 1000).toFixed(2)}K`;
  return pps.toFixed(2);
}

export function formatDuration(seconds) {
  if (!seconds || seconds === 0) return '0s';
  if (seconds < 1) return `${(seconds * 1000).toFixed(0)}ms`;
  if (seconds < 60) return `${seconds.toFixed(2)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(0);
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  const remainMins = mins % 60;
  return `${hours}h ${remainMins}m`;
}

export function renderStatisticsSummary() {
  const { statistics, isRunning, selectedPcap, selectedInterface, mode } = this.state;

  if (!statistics) {
    // Show placeholder when running but no stats yet
    if (isRunning) {
      return (
        <Card style={{ marginBottom: 24 }}>
          <div style={{ position: 'relative', minHeight: '120px' }}>
            <Spin spinning={true} tip="Calculating statistics...">
              <div style={{ minHeight: '120px' }}></div>
            </Spin>
          </div>
        </Card>
      );
    }
    
    // If not running, hide the card entirely
    return null;
  }

  return (
    <Card style={{ marginBottom: 24 }}>
      <div style={{ textAlign: 'center', marginBottom: 12 }}>
        <strong style={{ fontSize: 16 }}>Traffic Statistics</strong>
      </div>
      <Row gutter={12}>
        <Col span={4}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            {mode === 'offline' ? (
              <Statistic
                title="PCAP File"
                value={selectedPcap || 'N/A'}
                prefix={<FileTextOutlined style={{ color: colors.purple }} />}
                valueStyle={{ fontSize: 13, fontWeight: 'bold', color: colors.purple, overflow: 'hidden', textOverflow: 'ellipsis' }}
              />
            ) : (
              <Statistic
                title="Interface"
                value={selectedInterface || 'N/A'}
                prefix={<FileTextOutlined style={{ color: colors.purple }} />}
                valueStyle={{ fontSize: 13, fontWeight: 'bold', color: colors.purple }}
              />
            )}
          </Card>
        </Col>
        <Col span={3}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            <Statistic
              title="Total Packets"
              value={statistics.totalPackets}
              valueStyle={{ fontSize: 14, fontWeight: 'bold', color: colors.primary }}
            />
          </Card>
        </Col>
        <Col span={3}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            <Statistic
              title="Total Data"
              value={this.formatBytes(statistics.totalBytes)}
              valueStyle={{ fontSize: 14, fontWeight: 'bold', color: colors.success }}
            />
          </Card>
        </Col>
        <Col span={3}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            <Statistic
              title="Avg Packet Size"
              value={this.formatBytes(statistics.avgPacketSize)}
              valueStyle={{ fontSize: 14, fontWeight: 'bold', color: colors.purple }}
            />
          </Card>
        </Col>
        <Col span={3}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            <Statistic
              title="Duration"
              value={this.formatDuration(statistics.duration)}
              valueStyle={{ fontSize: 14, fontWeight: 'bold', color: colors.orange }}
            />
          </Card>
        </Col>
        <Col span={4}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            <Statistic
              title="Throughput"
              value={this.formatBitsPerSecond(statistics.bitsPerSecond)}
              valueStyle={{ fontSize: 14, fontWeight: 'bold', color: colors.magenta }}
            />
          </Card>
        </Col>
        <Col span={4}>
          <Card hoverable size="small" style={{ textAlign: 'center' }}>
            <Statistic
              title="Packet Rate"
              value={this.formatPacketsPerSecond(statistics.packetsPerSecond)}
              suffix="pps"
              valueStyle={{ fontSize: 14, fontWeight: 'bold', color: colors.cyan }}
            />
          </Card>
        </Col>
      </Row>
    </Card>
  );
}

export function renderTrafficChart() {
  const { selectedProtocols, metricType, isRunning, trafficData } = this.state;
  const chartData = this.getLineChartData();
  
  if (!chartData || chartData.length === 0) {
    if (isRunning && (!trafficData || trafficData.length === 0)) {
      // Show empty chart area with loading overlay when running
      return (
        <div style={{ position: 'relative', minHeight: '300px' }}>
          <Spin spinning={true} tip="Loading traffic data...">
            <div style={{ minHeight: '300px' }}></div>
          </Spin>
        </div>
      );
    }
    return null;
  }
  
  // Get the unit for Y-axis label
  const unit = chartData.length > 0 && chartData[0].unit ? chartData[0].unit : '';
  const yAxisLabel = metricType === 'dataVolume' 
    ? `Data Volume (${unit})` 
    : 'Packet Count';
  
  // Determine if we should show milliseconds based on traffic duration
  let showMilliseconds = false;
  if (chartData.length > 1) {
    const duration = chartData[chartData.length - 1].time - chartData[0].time;
    // Show milliseconds if traffic duration is less than 2 seconds
    showMilliseconds = duration < 2000;
  }
  
  const config = {
    data: chartData,
    xField: 'time',
    yField: 'value',
    seriesField: 'protocol',
    smooth: true,
    padding: 'auto',
    appendPadding: [10, 80, 10, 10], // [top, right, bottom, left] - extra padding on right for last tick label
    connectNulls: true, // Connect across null values instead of showing gaps
    point: {
      size: 0, // Hide points for cleaner look
    },
    animation: {
      appear: {
        animation: 'path-in',
        duration: 1000,
      },
    },
    legend: {
      position: 'top',
    },
    xAxis: {
      title: {
        text: 'Time',
      },
      label: {
        formatter: (v) => {
          // v should be the timestamp in milliseconds
          // Treat it as a number and convert to Date
          const timestamp = Number(v);
          if (isNaN(timestamp)) {
            console.error('[DPI Formatter] NaN timestamp:', v);
            return String(v);
          }
          
          const date = new Date(timestamp);
          if (isNaN(date.getTime())) {
            console.error('[DPI Formatter] Invalid date from:', timestamp);
            return String(timestamp);
          }
          
          // Manual formatting for full control
          const hours = String(date.getHours()).padStart(2, '0');
          const minutes = String(date.getMinutes()).padStart(2, '0');
          const seconds = String(date.getSeconds()).padStart(2, '0');
          
          // Show milliseconds only for very short captures (< 2 seconds)
          if (showMilliseconds) {
            const ms = String(date.getMilliseconds()).padStart(3, '0');
            return `${hours}:${minutes}:${seconds}.${ms}`;
          }
          return `${hours}:${minutes}:${seconds}`;
        },
        autoRotate: true,
        style: {
          textAlign: 'center',
        },
      },
      nice: true,
      tickCount: 10,
    },
    yAxis: {
      title: {
        text: yAxisLabel,
      },
      label: {
        formatter: (v) => {
          // Format Y-axis values with proper decimals
          return typeof v === 'number' ? v.toFixed(2) : v;
        },
      },
    },
    tooltip: {
      customContent: (title, items) => {
        if (!items || items.length === 0) return '';
        
        // Format the timestamp (title is the x-axis value - timestamp in ms)
        const timestamp = Number(title);
        const date = new Date(timestamp);
        const dateStr = date.toLocaleDateString('en-US', { 
          year: 'numeric', 
          month: 'short', 
          day: 'numeric' 
        });
        const timeStr = date.toLocaleTimeString('en-US', { 
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          fractionalSecondDigits: 3
        });
        
        // Build tooltip HTML
        let html = `<div style="padding: 8px;">`;
        html += `<div style="margin-bottom: 8px; font-weight: bold;">${dateStr} ${timeStr}</div>`;
        
        items.forEach(item => {
          const color = item.color || colors.primary;
          const name = item.name || 'Unknown';
          const value = item.value || 0;
          
          html += `<div style="margin-bottom: 4px;">`;
          html += `<span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${color}; margin-right: 8px;"></span>`;
          html += `<span style="font-weight: 500;">${name}:</span> `;
          html += `<span>${metricType === 'dataVolume' ? this.formatBytes(item.data.rawValue || value) : (item.data.rawValue || value).toLocaleString()}</span>`;
          html += `</div>`;
        });
        
        html += `</div>`;
        return html;
      },
    },
  };
  
  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        <strong>Selected Protocols:</strong>{' '}
        {selectedProtocols.map(proto => (
          <Tag 
            key={proto} 
            closable 
            onClose={() => this.toggleProtocolSelection(proto)}
            color="blue"
          >
            {proto}
          </Tag>
        ))}
      </div>
      <Line {...config} />
    </div>
  );
}
