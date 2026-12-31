import React from 'react';
import { Column, Pie } from '../../components/charts';
import { EmptyState } from '../../components/ui';
import { colors } from '../../theme';
import { Divider, Spin, Table } from 'antd';

/**
 * DPI page sections: protocol hierarchy, ports, application protocols, protocol shares.
 * Methods of DPIPage: called as this.<name>(), so `this` is the page.
 */
export function renderProtocolHierarchy() {
  const { hierarchyData, selectedProtocols, isRunning } = this.state;
  
  if (!hierarchyData || hierarchyData.length === 0) {
    if (!isRunning) {
      return null;
    }
    // Show empty table with loading overlay when running
    return (
      <div style={{ position: 'relative', minHeight: '200px' }}>
        <Spin spinning={true} tip="Loading protocol data...">
          <div style={{ minHeight: '200px' }}></div>
        </Spin>
      </div>
    );
  }
  
  // Table view with clickable rows
  const columns = [
    {
      title: 'Name',
      dataIndex: 'title',
      key: 'title',
      width: 200,
    },
    {
      title: 'Packets',
      dataIndex: 'packets',
      key: 'packets',
      align: 'right',
      width: 120,
      render: (val) => val ? val.toLocaleString() : '0',
    },
    {
      title: 'Data (B)',
      dataIndex: 'dataVolume',
      key: 'dataVolume',
      align: 'right',
      width: 120,
      render: (bytes) => this.formatBytes(bytes || 0),
    },
  ];
  
  return (
    <div style={{ maxHeight: '600px', overflowY: 'auto' }}>
      <Table
        columns={columns}
        dataSource={hierarchyData}
        pagination={false}
        size="small"
        expandable={{
          defaultExpandAllRows: true,
          childrenColumnName: 'children',
        }}
        onRow={(record) => ({
          onClick: () => this.toggleProtocolSelection(record.key),
          style: {
            cursor: 'pointer',
            backgroundColor: selectedProtocols.includes(record.key) ? `${colors.primary}1f` : 'transparent',
          },
        })}
        rowClassName={(record) => 
          selectedProtocols.includes(record.key) ? 'selected-row' : ''
        }
      />
      <Divider />
      <div style={{ fontSize: '12px', color: 'var(--maip-text-secondary)' }}>
        {this.countDistinctProtocols()} distinct protocols/applications
      </div>
    </div>
  );
}

export function convertHierarchyToTable(treeData) {
  const result = [];
  
  const traverse = (nodes) => {
    nodes.forEach(node => {
      // Extract name from the title if it's a React element
      let name = node.key;
      let packets = 0;
      let dataVolume = 0;
      
      // Try to extract from title
      if (typeof node.title === 'object' && node.title.props) {
        const tags = node.title.props.children;
        if (Array.isArray(tags)) {
          tags.forEach(child => {
            if (child && child.props) {
              if (child.props.color === 'blue') {
                packets = parseInt(child.props.children) || 0;
              } else if (child.props.color === 'green') {
                // Extract bytes from formatted string
                const text = child.props.children;
                if (typeof text === 'string') {
                  const match = text.match(/[\d.]+/);
                  if (match) {
                    dataVolume = parseFloat(match[0]);
                    if (text.includes('KB')) dataVolume *= 1024;
                    else if (text.includes('MB')) dataVolume *= 1024 * 1024;
                    else if (text.includes('GB')) dataVolume *= 1024 * 1024 * 1024;
                  }
                }
              }
            }
          });
        }
      }
      
      const item = {
        key: node.key,
        name: name,
        packets: packets,
        dataVolume: dataVolume,
      };
      
      if (node.children && node.children.length > 0) {
        item.children = this.convertHierarchyToTable(node.children);
      }
      
      result.push(item);
    });
  };
  
  traverse(treeData);
  return result;
}

export function countDistinctProtocols() {
  const { hierarchyData } = this.state;
  
  const countNodes = (nodes) => {
    let count = 0;
    nodes.forEach(node => {
      count += 1;
      if (node.children && node.children.length > 0) {
        count += countNodes(node.children);
      }
    });
    return count;
  };
  
  return countNodes(hierarchyData);
}

export function flattenHierarchy(nodes, result = []) {
  nodes.forEach(node => {
    result.push({
      name: node.title || node.key,
      packets: node.packets || 0,
      dataVolume: node.dataVolume || 0,
    });
    if (node.children && node.children.length > 0) {
      this.flattenHierarchy(node.children, result);
    }
  });
  return result;
}

export function renderPortDistribution() {
  const { conversations, isRunning, metricType } = this.state;

  if (!conversations || conversations.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '300px' }}>
        <Spin spinning={true} tip="Loading port data...">
          <div style={{ minHeight: '300px' }}></div>
        </Spin>
      </div>
    );
  }

  // Aggregate by destination port (service ports)
  const portMap = {};
  conversations.forEach(conv => {
    // Use destination port (typically the service port)
    const port = conv.dstPort || conv.srcPort;
    if (!port) return;
    
    const portKey = `${port}`;
    if (!portMap[portKey]) {
      portMap[portKey] = {
        port: port,
        protocol: conv.protocol,
        packets: 0,
        bytes: 0,
      };
    }
    
    portMap[portKey].packets += conv.packets || 0;
    portMap[portKey].bytes += conv.bytes || 0;
  });

  // Convert to array and get top 15 ports
  const portData = Object.values(portMap)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 15)
    .map(p => {
      let value;
      switch(metricType) {
        case 'dataVolume':
          value = p.bytes;
          break;
        case 'packetCount':
          value = p.packets;
          break;
        case 'avgPacketSize':
          value = p.packets > 0 ? p.bytes / p.packets : 0;
          break;
        case 'packetRate':
        case 'dataRate':
          // For static aggregated data, use packet count as fallback
          value = p.packets;
          break;
        default:
          value = p.packets;
      }
      return {
        port: `${p.port}`,
        value: value,
        protocol: p.protocol,
      };
    });

  if (portData.length === 0) {
    return (
      <EmptyState description="No port information available" />
    );
  }

  const config = {
    data: portData,
    xField: 'port',
    yField: 'value',
    seriesField: 'protocol',
    isGroup: true,
    columnStyle: {
      radius: [4, 4, 0, 0],
    },
    label: {
      position: 'top',
      style: {
        opacity: 0.6,
        fontSize: 10,
      },
      formatter: (datum) => {
        if (metricType === 'dataVolume') {
          return this.formatBytes(datum.value);
        }
        return datum.value > 1000 ? `${(datum.value / 1000).toFixed(1)}K` : datum.value;
      },
    },
    xAxis: {
      label: {
        autoRotate: true,
        autoHide: false,
      },
      title: {
        text: 'Port',
      },
    },
    yAxis: {
      title: {
        text: metricType === 'dataVolume' ? 'Bytes' : 
              metricType === 'avgPacketSize' ? 'Avg Size (bytes)' : 'Packets',
      },
      label: {
        formatter: (v) => {
          if (metricType === 'dataVolume') {
            return this.formatBytes(Number(v));
          }
          if (metricType === 'avgPacketSize') {
            return `${Number(v).toFixed(0)}`;
          }
          return Number(v) > 1000 ? `${(Number(v) / 1000).toFixed(1)}K` : v;
        },
      },
    },
    legend: {
      position: 'top',
    },
    tooltip: {
      formatter: (datum) => {
        let value;
        if (metricType === 'dataVolume') {
          value = this.formatBytes(datum.value);
        } else if (metricType === 'avgPacketSize') {
          value = `${datum.value.toFixed(0)} bytes`;
        } else {
          value = datum.value.toLocaleString();
        }
        return {
          name: `Port ${datum.port} (${datum.protocol})`,
          value: value,
        };
      },
    },
  };

  return <Column {...config} />;
}

export function renderApplicationProtocols() {
  const { hierarchyData, metricType, isRunning } = this.state;

  if (!hierarchyData || hierarchyData.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '300px' }}>
        <Spin spinning={true} tip="Loading protocol data...">
          <div style={{ minHeight: '300px' }}></div>
        </Spin>
      </div>
    );
  }

  // Comprehensive application protocols matching MMT-Operator
  const appProtocols = [
    // Web Protocols
    'HTTP', 'HTTPS', 'HTTP2', 'HTTP-ALT', 'HTTPS-ALT', 'HTTP_PROXY',
    // Mail Protocols
    'SMTP', 'SMTPS', 'POP3', 'POP3S', 'IMAP', 'IMAPS',
    // File Transfer
    'FTP', 'FTP-DATA', 'TFTP', 'SMB', 'NFS', 'AFP',
    // Database
    'MYSQL', 'POSTGRESQL', 'MSSQL', 'MONGODB', 'ORACLE', 'REDIS', 'ELASTICSEARCH',
    // Remote Access
    'SSH', 'TELNET', 'RDP', 'VNC', 'TEAMVIEWER', 'LDAP', 'LDAPS',
    // Network Services
    'DNS', 'DHCP', 'NTP', 'SNMP', 'SYSLOG',
    // Security & VPN
    'TLS/SSL', 'SSL', 'IPSEC', 'PPTP', 'L2TP', 'KERBEROS',
    // Messaging & Communication
    'SKYPE', 'WHATSAPP', 'VIBER', 'WECHAT', 'LINE', 'TANGO', 'GTALK', 'AIM',
    'FACETIME', 'YAHOOMSG', 'FBMSG',
    // Streaming & Media
    'RTP', 'RTSP', 'ICECAST', 'SHOUTCAST', 'SOPCAST', 'ZATTOO',
    // P2P
    'BITTORRENT', 'EDONKEY', 'GNUTELLA', 'DIRECTCONNECT', 'TORRENTZ',
    // Gaming
    'STEAM', 'XBOX', 'BATTLENET', 'LEAGUEOFLEGENDS', 'MINECRAFT', 'WORLDOFWARCRAFT',
    // Social Networks
    'FACEBOOK', 'TWITTER', 'INSTAGRAM', 'LINKEDIN', 'REDDIT', 'PINTEREST',
    'YOUTUBE', 'VIMEO', 'DAILYMOTION', 'NETFLIX', 'SPOTIFY', 'SOUNDCLOUD',
    // Cloud & CDN
    'DROPBOX', 'BOX', 'SKYDRIVE', 'AKAMAI', 'CLOUDFRONT', 'FASTLY',
    // VoIP & SIP
    'SIP', 'SIPS', 'STUN',
    // IoT & Industrial
    'MQTT', 'COAP', 'MODBUS', 'S7COMM', 'NDN',
    // Telecom
    'GTP', 'GTPv2', 'DIAMETER', 'RADIUS', 'S1AP', 'NGAP', 'NAS-5G',
    // Other
    'QUIC', 'QUIC_IETF', 'DTLS', 'SCTP', 'SLL'
  ];

  // Flatten hierarchy and filter for application protocols
  const flattenAndFilter = (nodes, result = []) => {
    nodes.forEach(node => {
      if (appProtocols.some(proto => node.title && node.title.includes(proto))) {
        result.push({
          protocol: node.title || node.key,
          packets: node.packets || 0,
          bytes: node.dataVolume || 0,
        });
      }
      if (node.children && node.children.length > 0) {
        flattenAndFilter(node.children, result);
      }
    });
    return result;
  };

  const appProtoData = flattenAndFilter(hierarchyData);

  if (appProtoData.length === 0) {
    return (
      <EmptyState description="No application-layer protocols detected in the traffic" />
    );
  }

  // Calculate metric values
  const appProtoDataWithMetric = appProtoData.map(proto => {
    let metricValue;
    switch(metricType) {
      case 'dataVolume':
        metricValue = proto.bytes;
        break;
      case 'packetCount':
        metricValue = proto.packets;
        break;
      case 'avgPacketSize':
        metricValue = proto.packets > 0 ? proto.bytes / proto.packets : 0;
        break;
      case 'packetRate':
      case 'dataRate':
        // For aggregated data, fallback to packet count
        metricValue = proto.packets;
        break;
      default:
        metricValue = proto.packets;
    }
    return { ...proto, metricValue };
  });

  // Sort by metric and take top 10
  const sortedData = appProtoDataWithMetric
    .sort((a, b) => b.metricValue - a.metricValue)
    .slice(0, 10);

  const columns = [
    {
      title: 'Protocol',
      dataIndex: 'protocol',
      key: 'protocol',
      width: 120,
    },
    {
      title: 'Packets',
      dataIndex: 'packets',
      key: 'packets',
      align: 'right',
      sorter: (a, b) => a.packets - b.packets,
      render: (val) => val.toLocaleString(),
    },
    {
      title: 'Bytes',
      dataIndex: 'bytes',
      key: 'bytes',
      align: 'right',
      sorter: (a, b) => a.bytes - b.bytes,
      defaultSortOrder: 'descend',
      render: (val) => this.formatBytes(val),
    },
    {
      title: 'Avg Size',
      key: 'avgSize',
      align: 'right',
      width: 100,
      sorter: (a, b) => (a.packets > 0 ? a.bytes / a.packets : 0) - (b.packets > 0 ? b.bytes / b.packets : 0),
      render: (_, record) => {
        const avg = record.packets > 0 ? record.bytes / record.packets : 0;
        return `${avg.toFixed(0)} B`;
      },
    },
  ];

  const dataSource = sortedData.map((proto, index) => ({
    key: index,
    ...proto,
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

export function renderProtocolDistributionPie() {
  const { hierarchyData, metricType, isRunning } = this.state;

  if (!hierarchyData || hierarchyData.length === 0) {
    if (!isRunning) {
      return null;
    }
    return (
      <div style={{ position: 'relative', minHeight: '300px' }}>
        <Spin spinning={true} tip="Loading protocol data...">
          <div style={{ minHeight: '300px' }}></div>
        </Spin>
      </div>
    );
  }

  // Flatten hierarchy to get all protocols
  const allProtocols = this.flattenHierarchy(hierarchyData);
  
  // Prepare data for pie chart with metric calculation
  const pieData = allProtocols.map(proto => {
    let value;
    switch(metricType) {
      case 'dataVolume':
        value = proto.dataVolume;
        break;
      case 'packetCount':
        value = proto.packets;
        break;
      case 'avgPacketSize':
        value = proto.packets > 0 ? proto.dataVolume / proto.packets : 0;
        break;
      case 'packetRate':
      case 'dataRate':
        // For aggregated hierarchy data, fallback to packet count
        value = proto.packets;
        break;
      default:
        value = proto.packets;
    }
    return {
      type: proto.name,
      value: value,
    };
  });

  // Sort by value and take top protocols (limit to avoid clutter)
  pieData.sort((a, b) => b.value - a.value);
  const topProtocols = pieData.slice(0, 10); // Top 10 protocols

  const config = {
    data: topProtocols,
    angleField: 'value',
    colorField: 'type',
    radius: 0.8,
    innerRadius: 0.6,
    label: {
      type: 'spider',
      labelHeight: 28,
      content: '{name}\n{percentage}',
    },
    legend: {
      position: 'bottom',
      itemName: {
        formatter: (text, item) => {
          const dataItem = topProtocols.find(d => d.type === text);
          if (dataItem) {
            let formattedValue;
            switch(metricType) {
              case 'dataVolume':
                formattedValue = this.formatBytes(dataItem.value);
                break;
              case 'avgPacketSize':
                formattedValue = `${dataItem.value.toFixed(0)} bytes`;
                break;
              default:
                formattedValue = dataItem.value.toLocaleString();
            }
            return `${text}: ${formattedValue}`;
          }
          return text;
        },
      },
    },
    interactions: [
      { type: 'element-selected' },
      { type: 'element-active' },
    ],
    statistic: {
      title: false,
      content: {
        style: {
          fontSize: '16px',
          fontWeight: 'bold',
        },
        content: metricType === 'dataVolume' ? 'Data\nVolume' : 
                 metricType === 'packetCount' ? 'Packet\nCount' :
                 metricType === 'packetRate' ? 'Packet\nRate' :
                 metricType === 'dataRate' ? 'Data\nRate' :
                 metricType === 'avgPacketSize' ? 'Avg\nSize' : 'Value',
      },
    },
    tooltip: {
      formatter: (datum) => {
        let value;
        switch(metricType) {
          case 'dataVolume':
            value = this.formatBytes(datum.value);
            break;
          case 'avgPacketSize':
            value = `${datum.value.toFixed(0)} bytes`;
            break;
          case 'packetRate':
            value = `${datum.value.toFixed(2)} pps`;
            break;
          case 'dataRate':
            value = `${datum.value.toFixed(3)} Mbps`;
            break;
          default:
            value = datum.value.toLocaleString();
        }
        return {
          name: datum.type,
          value: value,
        };
      },
    },
  };

  return <Pie {...config} />;
}
