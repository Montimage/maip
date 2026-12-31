import React from 'react';
import { EmptyState } from '../../components/ui';
import { Spin, Table, Typography } from 'antd';

/**
 * DPI page sections: conversations, top talkers, bidirectional flows.
 * Methods of DPIPage: called as this.<name>(), so `this` is the page.
 */
export function renderTopConversations() {
  const { conversations, isRunning } = this.state;

  if (!conversations || conversations.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '200px' }}>
        <Spin spinning={true} tip="Loading conversation data...">
          <div style={{ minHeight: '200px' }}></div>
        </Spin>
      </div>
    );
  }

  // Group conversations by IP pairs (ignoring ports and protocol)
  const ipPairMap = {};
  conversations.forEach(conv => {
    if (!conv.srcIP || !conv.dstIP) return;
    
    // Create a normalized key for IP pairs (bidirectional)
    // Sort IPs to treat A->B and B->A as the same conversation
    const ips = [conv.srcIP, conv.dstIP].sort();
    const pairKey = `${ips[0]} <-> ${ips[1]}`;
    
    if (!ipPairMap[pairKey]) {
      ipPairMap[pairKey] = {
        ip1: ips[0],
        ip2: ips[1],
        packets: 0,
        bytes: 0,
        protocols: new Set(),
        flowCount: 0,
      };
    }
    
    ipPairMap[pairKey].packets += conv.packets || 0;
    ipPairMap[pairKey].bytes += conv.bytes || 0;
    ipPairMap[pairKey].protocols.add(conv.protocol);
    ipPairMap[pairKey].flowCount += 1;
  });

  // Convert to array and sort by bytes
  const ipPairs = Object.values(ipPairMap)
    .map(pair => ({
      ...pair,
      protocols: Array.from(pair.protocols).join(', '),
    }))
    .sort((a, b) => b.bytes - a.bytes);

  // Calculate totals
  const totalPackets = conversations.reduce((sum, c) => sum + c.packets, 0);
  const totalBytes = conversations.reduce((sum, c) => sum + c.bytes, 0);

  const columns = [
    {
      title: 'IP Address 1',
      dataIndex: 'ip1',
      key: 'ip1',
      ellipsis: true,
      width: 140,
    },
    {
      title: 'IP Address 2',
      dataIndex: 'ip2',
      key: 'ip2',
      ellipsis: true,
      width: 140,
    },
    {
      title: 'Protocols',
      dataIndex: 'protocols',
      key: 'protocols',
      ellipsis: true,
      width: 100,
    },
    {
      title: 'Flows',
      dataIndex: 'flowCount',
      key: 'flowCount',
      align: 'right',
      width: 80,
      sorter: (a, b) => (a.flowCount || 0) - (b.flowCount || 0),
      render: (val) => val ? val.toLocaleString() : '-',
    },
    {
      title: 'Packets',
      dataIndex: 'packets',
      key: 'packets',
      align: 'right',
      width: 100,
      sorter: (a, b) => (a.packets || 0) - (b.packets || 0),
      render: (val) => val ? val.toLocaleString() : '-',
    },
    {
      title: 'Bytes',
      dataIndex: 'bytes',
      key: 'bytes',
      align: 'right',
      width: 110,
      sorter: (a, b) => (a.bytes || 0) - (b.bytes || 0),
      defaultSortOrder: 'descend',
      render: (bytes) => bytes ? this.formatBytes(bytes) : '-',
    },
  ];

  // Add keys to data
  const dataSource = ipPairs.map((pair, index) => ({
    key: index,
    ...pair,
  }));

  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        <strong>{ipPairs.length}</strong> IP pairs | 
        <strong> {conversations.length}</strong> flows | 
        <strong> Total: {totalPackets.toLocaleString()}</strong> packets, 
        <strong> {this.formatBytes(totalBytes)}</strong>
      </Typography.Paragraph>
      <Table
        columns={columns}
        dataSource={dataSource}
        pagination={{ 
          pageSize: 20, 
          size: 'small',
          showTotal: (total) => `Total ${total} IP pairs`,
        }}
        size="small"
        scroll={{ y: 300 }}
      />
    </div>
  );
}

export function renderTopTalkers() {
  const { conversations, isRunning, metricType } = this.state;

  if (!conversations || conversations.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '300px' }}>
        <Spin spinning={true} tip="Loading IP data...">
          <div style={{ minHeight: '300px' }}></div>
        </Spin>
      </div>
    );
  }

  // Aggregate by IP (both source and destination)
  const ipMap = {};
  conversations.forEach(conv => {
    // Count source IP
    if (conv.srcIP) {
      if (!ipMap[conv.srcIP]) {
        ipMap[conv.srcIP] = {
          ip: conv.srcIP,
          sent: { packets: 0, bytes: 0 },
          received: { packets: 0, bytes: 0 },
        };
      }
      ipMap[conv.srcIP].sent.packets += conv.packets || 0;
      ipMap[conv.srcIP].sent.bytes += conv.bytes || 0;
    }
    
    // Count destination IP
    if (conv.dstIP) {
      if (!ipMap[conv.dstIP]) {
        ipMap[conv.dstIP] = {
          ip: conv.dstIP,
          sent: { packets: 0, bytes: 0 },
          received: { packets: 0, bytes: 0 },
        };
      }
      ipMap[conv.dstIP].received.packets += conv.packets || 0;
      ipMap[conv.dstIP].received.bytes += conv.bytes || 0;
    }
  });

  // Convert to array and calculate totals
  const ipData = Object.values(ipMap).map(ip => {
    let sent, received, total;
    switch(metricType) {
      case 'dataVolume':
        sent = ip.sent.bytes;
        received = ip.received.bytes;
        total = sent + received;
        break;
      case 'packetCount':
        sent = ip.sent.packets;
        received = ip.received.packets;
        total = sent + received;
        break;
      case 'avgPacketSize':
        sent = ip.sent.packets > 0 ? ip.sent.bytes / ip.sent.packets : 0;
        received = ip.received.packets > 0 ? ip.received.bytes / ip.received.packets : 0;
        total = (sent + received) / 2; // average of both directions
        break;
      case 'packetRate':
      case 'dataRate':
        // For static data, fallback to packet count
        sent = ip.sent.packets;
        received = ip.received.packets;
        total = sent + received;
        break;
      default:
        sent = ip.sent.packets;
        received = ip.received.packets;
        total = sent + received;
    }
    return {
      ip: ip.ip,
      total: total,
      sent: sent,
      received: received,
    };
  });

  // Get top 10 IPs by total traffic
  const topIPs = ipData
    .sort((a, b) => b.total - a.total)
    .slice(0, 10);

  if (topIPs.length === 0) {
    return (
      <EmptyState description="No IP information available" />
    );
  }

  const columns = [
    {
      title: 'IP Address',
      dataIndex: 'ip',
      key: 'ip',
      ellipsis: true,
      width: 150,
    },
    {
      title: metricType === 'dataVolume' ? 'Sent (Bytes)' : 
             metricType === 'avgPacketSize' ? 'Sent (Avg bytes)' : 'Sent (Packets)',
      dataIndex: 'sent',
      key: 'sent',
      align: 'right',
      width: 120,
      sorter: (a, b) => a.sent - b.sent,
      render: (val) => metricType === 'dataVolume' ? this.formatBytes(val) : 
                       metricType === 'avgPacketSize' ? `${val.toFixed(0)} bytes` :
                       val.toLocaleString(),
    },
    {
      title: metricType === 'dataVolume' ? 'Received (Bytes)' : 
             metricType === 'avgPacketSize' ? 'Received (Avg bytes)' : 'Received (Packets)',
      dataIndex: 'received',
      key: 'received',
      align: 'right',
      width: 120,
      sorter: (a, b) => a.received - b.received,
      render: (val) => metricType === 'dataVolume' ? this.formatBytes(val) : 
                       metricType === 'avgPacketSize' ? `${val.toFixed(0)} bytes` :
                       val.toLocaleString(),
    },
    {
      title: metricType === 'dataVolume' ? 'Total (Bytes)' : 
             metricType === 'avgPacketSize' ? 'Avg (bytes)' : 'Total (Packets)',
      dataIndex: 'total',
      key: 'total',
      align: 'right',
      width: 120,
      sorter: (a, b) => a.total - b.total,
      defaultSortOrder: 'descend',
      render: (val) => metricType === 'dataVolume' ? this.formatBytes(val) : 
                       metricType === 'avgPacketSize' ? `${val.toFixed(0)} bytes` :
                       val.toLocaleString(),
    },
  ];

  const dataSource = topIPs.map((ip, index) => ({
    key: index,
    ...ip,
  }));

  return (
    <Table
      columns={columns}
      dataSource={dataSource}
      pagination={false}
      size="small"
      scroll={{ y: 300 }}
    />
  );
}

export function renderBidirectionalFlow() {
  const { conversations, isRunning, metricType } = this.state;

  if (!conversations || conversations.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '300px' }}>
        <Spin spinning={true} tip="Loading flow data...">
          <div style={{ minHeight: '300px' }}></div>
        </Spin>
      </div>
    );
  }

  // Group conversations bidirectionally
  const flowMap = {};
  conversations.forEach(conv => {
    if (!conv.srcIP || !conv.dstIP) return;
    
    // Create bidirectional key (sorted IPs)
    const ips = [conv.srcIP, conv.dstIP].sort();
    const flowKey = `${ips[0]} <-> ${ips[1]}`;
    
    if (!flowMap[flowKey]) {
      flowMap[flowKey] = {
        ip1: ips[0],
        ip2: ips[1],
        ip1ToIp2: { packets: 0, bytes: 0 },
        ip2ToIp1: { packets: 0, bytes: 0 },
      };
    }
    
    // Determine direction
    if (conv.srcIP === ips[0]) {
      // ip1 -> ip2
      flowMap[flowKey].ip1ToIp2.packets += conv.packets || 0;
      flowMap[flowKey].ip1ToIp2.bytes += conv.bytes || 0;
    } else {
      // ip2 -> ip1
      flowMap[flowKey].ip2ToIp1.packets += conv.packets || 0;
      flowMap[flowKey].ip2ToIp1.bytes += conv.bytes || 0;
    }
  });

  // Convert to array and calculate totals based on metric
  const flows = Object.values(flowMap).map(flow => {
    let metric1to2, metric2to1;
    
    switch(metricType) {
      case 'dataVolume':
        metric1to2 = flow.ip1ToIp2.bytes;
        metric2to1 = flow.ip2ToIp1.bytes;
        break;
      case 'packetCount':
        metric1to2 = flow.ip1ToIp2.packets;
        metric2to1 = flow.ip2ToIp1.packets;
        break;
      case 'avgPacketSize':
        metric1to2 = flow.ip1ToIp2.packets > 0 ? flow.ip1ToIp2.bytes / flow.ip1ToIp2.packets : 0;
        metric2to1 = flow.ip2ToIp1.packets > 0 ? flow.ip2ToIp1.bytes / flow.ip2ToIp1.packets : 0;
        break;
      case 'packetRate':
      case 'dataRate':
        // For aggregated data, fallback to packet count
        metric1to2 = flow.ip1ToIp2.packets;
        metric2to1 = flow.ip2ToIp1.packets;
        break;
      default:
        metric1to2 = flow.ip1ToIp2.packets;
        metric2to1 = flow.ip2ToIp1.packets;
    }
    
    return {
      ...flow,
      total: metric1to2 + metric2to1,
      ip1ToIp2Value: metric1to2,
      ip2ToIp1Value: metric2to1,
    };
  });

  // Get top 10 flows
  const topFlows = flows
    .sort((a, b) => b.total - a.total)
    .slice(0, 10);

  if (topFlows.length === 0) {
    return (
      <EmptyState description="No bidirectional flows detected" />
    );
  }

  const columns = [
    {
      title: 'IP 1',
      dataIndex: 'ip1',
      key: 'ip1',
      ellipsis: true,
      width: 130,
    },
    {
      title: 'IP 2',
      dataIndex: 'ip2',
      key: 'ip2',
      ellipsis: true,
      width: 130,
    },
    {
      title: 'IP1→IP2',
      dataIndex: 'ip1ToIp2Value',
      key: 'ip1ToIp2',
      align: 'right',
      width: 100,
      sorter: (a, b) => a.ip1ToIp2Value - b.ip1ToIp2Value,
      render: (val) => {
        if (metricType === 'dataVolume') return this.formatBytes(val);
        if (metricType === 'avgPacketSize') return `${val.toFixed(0)} bytes`;
        return val.toLocaleString();
      },
    },
    {
      title: 'IP2→IP1',
      dataIndex: 'ip2ToIp1Value',
      key: 'ip2ToIp1',
      align: 'right',
      width: 100,
      sorter: (a, b) => a.ip2ToIp1Value - b.ip2ToIp1Value,
      render: (val) => {
        if (metricType === 'dataVolume') return this.formatBytes(val);
        if (metricType === 'avgPacketSize') return `${val.toFixed(0)} bytes`;
        return val.toLocaleString();
      },
    },
    {
      title: 'Total',
      dataIndex: 'total',
      key: 'total',
      align: 'right',
      width: 100,
      sorter: (a, b) => a.total - b.total,
      defaultSortOrder: 'descend',
      render: (val) => {
        if (metricType === 'dataVolume') return this.formatBytes(val);
        if (metricType === 'avgPacketSize') return `${val.toFixed(0)} bytes`;
        return val.toLocaleString();
      },
    },
  ];

  const dataSource = topFlows.map((flow, index) => ({
    key: index,
    ...flow,
  }));

  return (
    <Table
      columns={columns}
      dataSource={dataSource}
      pagination={false}
      size="small"
      scroll={{ y: 300 }}
    />
  );
}
