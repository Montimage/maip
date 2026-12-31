import React from 'react';
import { Pie } from '../../components/charts';
import { EmptyState } from '../../components/ui';
import { colors } from '../../theme';
import NetworkTopologyGraph from './NetworkTopologyGraph';
import { EnvironmentOutlined, GlobalOutlined, SwapOutlined } from '@ant-design/icons';
import { Col, Row, Spin, Table, Tag, Tooltip, Typography } from 'antd';

/**
 * Network page sections: top users, geographic map, topology, top links.
 * Methods of NetworkPage: called as this.<name>(), so `this` is the page.
 */
export function renderTopUsersTable() {
  const { topUsers, loading } = this.state;

  if (loading) {
    return (
      <div style={{ position: 'relative', minHeight: '400px' }}>
        <Spin spinning={true} tip="Loading top users...">
          <div style={{ minHeight: '400px' }}></div>
        </Spin>
      </div>
    );
  }

  if (!topUsers || topUsers.length === 0) {
    return (
      <EmptyState description="No user data available. Please select a PCAP file." />
    );
  }

  const columns = [
    {
      title: 'Rank',
      key: 'rank',
      width: 60,
      align: 'center',
      render: (text, record, index) => index + 1,
    },
    {
      title: 'IP Address',
      dataIndex: 'ip',
      key: 'ip',
      width: 150,
      ellipsis: true,
      render: (ip) => (
        <Tooltip title={ip}>
          <span>{ip}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Location',
      dataIndex: 'location',
      key: 'location',
      width: 150,
      ellipsis: true,
      render: (location) => location ? (
        <span>
          <EnvironmentOutlined style={{ marginRight: 4, color: colors.success }} />
          {location.country || 'Unknown'}
          {location.city && ` (${location.city})`}
        </span>
      ) : <Typography.Text type="secondary">Unknown</Typography.Text>,
    },
    {
      title: 'Sent',
      children: [
        {
          title: 'Packets',
          dataIndex: ['sent', 'packets'],
          key: 'sentPackets',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.sent?.packets || 0) - (b.sent?.packets || 0),
          render: (val) => val ? val.toLocaleString() : '-',
        },
        {
          title: 'Bytes',
          dataIndex: ['sent', 'bytes'],
          key: 'sentBytes',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.sent?.bytes || 0) - (b.sent?.bytes || 0),
          render: (val) => val ? this.formatBytes(val) : '-',
        },
      ],
    },
    {
      title: 'Received',
      children: [
        {
          title: 'Packets',
          dataIndex: ['received', 'packets'],
          key: 'receivedPackets',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.received?.packets || 0) - (b.received?.packets || 0),
          render: (val) => val ? val.toLocaleString() : '-',
        },
        {
          title: 'Bytes',
          dataIndex: ['received', 'bytes'],
          key: 'receivedBytes',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.received?.bytes || 0) - (b.received?.bytes || 0),
          render: (val) => val ? this.formatBytes(val) : '-',
        },
      ],
    },
    {
      title: 'Total',
      children: [
        {
          title: 'Packets',
          dataIndex: 'totalPackets',
          key: 'totalPackets',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.totalPackets || 0) - (b.totalPackets || 0),
          render: (val) => val ? <strong>{val.toLocaleString()}</strong> : '-',
        },
        {
          title: 'Bytes',
          dataIndex: 'totalBytes',
          key: 'totalBytes',
          align: 'right',
          width: 120,
          sorter: (a, b) => (a.totalBytes || 0) - (b.totalBytes || 0),
          render: (val) => val ? <strong>{this.formatBytes(val)}</strong> : '-',
        },
      ],
    },
    {
      title: 'Sessions',
      dataIndex: 'sessions',
      key: 'sessions',
      align: 'right',
      width: 90,
      sorter: (a, b) => (a.sessions || 0) - (b.sessions || 0),
      render: (val) => val ? val.toLocaleString() : '-',
    },
  ];

  const dataSource = topUsers.map((user, index) => ({
    key: index,
    ...user,
  }));

  return (
    <Table
      columns={columns}
      dataSource={dataSource}
      pagination={{ 
        pageSize: 10, 
        size: 'small',
        showTotal: (total) => `Total ${total} users`,
      }}
      size="small"
      scroll={{ x: 1200, y: 400 }}
      bordered
    />
  );
}

export function renderGeoLocationMap() {
  const { geoLocations, loading } = this.state;

  if (loading) {
    return (
      <div style={{ position: 'relative', minHeight: '400px' }}>
        <Spin spinning={true} tip="Loading geographic data...">
          <div style={{ minHeight: '400px' }}></div>
        </Spin>
      </div>
    );
  }

  if (!geoLocations || geoLocations.length === 0) {
    return (
      <EmptyState description="No geographic data available. Please select a PCAP file." />
    );
  }

  // Prepare data for pie chart (top countries)
  const countryData = geoLocations
    .reduce((acc, loc) => {
      const country = loc.country || 'Unknown';
      if (!acc[country]) {
        acc[country] = { country, packets: 0, bytes: 0, count: 0 };
      }
      acc[country].packets += loc.packets || 0;
      acc[country].bytes += loc.bytes || 0;
      acc[country].count += 1;
      return acc;
    }, {});

  const pieData = Object.values(countryData)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 10)
    .map(item => ({
      type: item.country,
      value: item.bytes,
    }));

  const pieConfig = {
    data: pieData,
    angleField: 'value',
    colorField: 'type',
    radius: 0.8,
    label: {
      type: 'outer',
      content: '{name} {percentage}',
    },
    interactions: [
      { type: 'element-active' },
      { type: 'pie-legend-active' },
    ],
    legend: {
      position: 'right',
    },
    tooltip: {
      formatter: (datum) => {
        return {
          name: datum.type,
          value: this.formatBytes(datum.value),
        };
      },
    },
  };

  // Table for detailed geo data
  const geoColumns = [
    {
      title: 'Country',
      dataIndex: 'country',
      key: 'country',
      width: 150,
      render: (country) => (
        <span>
          <GlobalOutlined style={{ marginRight: 8, color: colors.primary }} />
          {country || 'Unknown'}
        </span>
      ),
    },
    {
      title: 'City',
      dataIndex: 'city',
      key: 'city',
      width: 120,
      render: (city) => city || '-',
    },
    {
      title: 'IPs',
      dataIndex: 'ipCount',
      key: 'ipCount',
      align: 'right',
      width: 80,
      sorter: (a, b) => (a.ipCount || 0) - (b.ipCount || 0),
      render: (val) => val ? val.toLocaleString() : '-',
    },
    {
      title: 'Packets',
      dataIndex: 'packets',
      key: 'packets',
      align: 'right',
      width: 120,
      sorter: (a, b) => (a.packets || 0) - (b.packets || 0),
      render: (val) => val ? val.toLocaleString() : '-',
    },
    {
      title: 'Bytes',
      dataIndex: 'bytes',
      key: 'bytes',
      align: 'right',
      width: 120,
      sorter: (a, b) => (a.bytes || 0) - (b.bytes || 0),
      render: (val) => val ? this.formatBytes(val) : '-',
    },
    {
      title: '% of Total',
      dataIndex: 'percentage',
      key: 'percentage',
      align: 'right',
      width: 100,
      render: (val) => val ? `${val.toFixed(2)}%` : '-',
    },
  ];

  const totalBytes = geoLocations.reduce((sum, loc) => sum + (loc.bytes || 0), 0);
  const geoDataSource = Object.values(countryData)
    .map((item, index) => ({
      key: index,
      ...item,
      ipCount: item.count,
      percentage: totalBytes > 0 ? (item.bytes / totalBytes) * 100 : 0,
    }))
    .sort((a, b) => b.bytes - a.bytes);

  return (
    <div>
      <Row gutter={[16, 16]}>
        <Col span={12}>
          <div style={{ height: 400 }}>
            <Pie {...pieConfig} />
          </div>
        </Col>
        <Col span={12}>
          <Table
            columns={geoColumns}
            dataSource={geoDataSource}
            pagination={{ 
              pageSize: 8, 
              size: 'small',
              showTotal: (total) => `Total ${total} locations`,
            }}
            size="small"
            scroll={{ y: 350 }}
            bordered
          />
        </Col>
      </Row>
    </div>
  );
}

export function renderNetworkTopology() {
  const { topologyData, loading } = this.state;

  if (loading) {
    return (
      <div style={{ position: 'relative', minHeight: '500px' }}>
        <Spin spinning={true} tip="Loading network topology...">
          <div style={{ minHeight: '500px' }}></div>
        </Spin>
      </div>
    );
  }

  if (!topologyData || !topologyData.nodes || topologyData.nodes.length === 0) {
    return (
      <EmptyState description="No topology data available. Please select a PCAP file with network traffic." />
    );
  }

  // Render network topology graph using vis-network
  return (
    <div>
      <div style={{ marginBottom: 12, fontSize: '12px', color: 'var(--maip-text-secondary)' }}>
        <strong>{topologyData.nodes.length}</strong> nodes | 
        <strong> {topologyData.edges.length}</strong> connections
      </div>
      <NetworkTopologyGraph 
        nodes={topologyData.nodes} 
        edges={topologyData.edges} 
      />
    </div>
  );
}

export function renderTopLinksTable() {
  const { topLinks, loading } = this.state;

  if (loading) {
    return (
      <div style={{ position: 'relative', minHeight: '400px' }}>
        <Spin spinning={true} tip="Loading top links...">
          <div style={{ minHeight: '400px' }}></div>
        </Spin>
      </div>
    );
  }

  if (!topLinks || topLinks.length === 0) {
    return (
      <EmptyState description="No link data available. Please select a PCAP file." />
    );
  }

  const columns = [
    {
      title: 'Rank',
      key: 'rank',
      width: 60,
      align: 'center',
      render: (text, record, index) => index + 1,
    },
    {
      title: 'Source IP',
      dataIndex: 'srcIP',
      key: 'srcIP',
      width: 150,
      ellipsis: true,
      render: (ip) => (
        <Tooltip title={ip}>
          <span>{ip}</span>
        </Tooltip>
      ),
    },
    {
      title: '',
      key: 'arrow',
      width: 40,
      align: 'center',
      render: () => <SwapOutlined style={{ color: colors.primary }} />,
    },
    {
      title: 'Destination IP',
      dataIndex: 'dstIP',
      key: 'dstIP',
      width: 150,
      ellipsis: true,
      render: (ip) => (
        <Tooltip title={ip}>
          <span>{ip}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Protocols',
      dataIndex: 'protocols',
      key: 'protocols',
      width: 150,
      ellipsis: true,
      render: (protocols) => {
        if (!protocols || protocols.length === 0) return '-';
        return protocols.map((proto, idx) => (
          <Tag key={idx} color="blue" style={{ marginBottom: 2 }}>
            {proto}
          </Tag>
        ));
      },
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
      title: 'Forward',
      children: [
        {
          title: 'Packets',
          dataIndex: ['forward', 'packets'],
          key: 'forwardPackets',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.forward?.packets || 0) - (b.forward?.packets || 0),
          render: (val) => val ? val.toLocaleString() : '-',
        },
        {
          title: 'Bytes',
          dataIndex: ['forward', 'bytes'],
          key: 'forwardBytes',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.forward?.bytes || 0) - (b.forward?.bytes || 0),
          render: (val) => val ? this.formatBytes(val) : '-',
        },
      ],
    },
    {
      title: 'Backward',
      children: [
        {
          title: 'Packets',
          dataIndex: ['backward', 'packets'],
          key: 'backwardPackets',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.backward?.packets || 0) - (b.backward?.packets || 0),
          render: (val) => val ? val.toLocaleString() : '-',
        },
        {
          title: 'Bytes',
          dataIndex: ['backward', 'bytes'],
          key: 'backwardBytes',
          align: 'right',
          width: 100,
          sorter: (a, b) => (a.backward?.bytes || 0) - (b.backward?.bytes || 0),
          render: (val) => val ? this.formatBytes(val) : '-',
        },
      ],
    },
    {
      title: 'Total Bytes',
      dataIndex: 'totalBytes',
      key: 'totalBytes',
      align: 'right',
      width: 120,
      sorter: (a, b) => (a.totalBytes || 0) - (b.totalBytes || 0),
      render: (val) => val ? <strong>{this.formatBytes(val)}</strong> : '-',
    },
  ];

  const dataSource = topLinks.map((link, index) => ({
    key: index,
    ...link,
  }));

  return (
    <Table
      columns={columns}
      dataSource={dataSource}
      pagination={{ 
        pageSize: 10, 
        size: 'small',
        showTotal: (total) => `Total ${total} links`,
      }}
      size="small"
      scroll={{ x: 1400, y: 400 }}
      bordered
    />
  );
}
