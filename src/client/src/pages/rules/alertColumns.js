import React from 'react';
import { Button, Dropdown, Tooltip } from 'antd';
import { LockMark } from '../../components/ui';
import { colors } from '../../theme';

const formatAlertTime = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? new Date(n * 1000).toLocaleString() : '';
};

/**
 * Columns of the rule-based alerts table.
 *   countOf(row): occurrences of a non-aggregated alert (rule verdicts or per-rule counts)
 *   canAsk: the AI assistant is available (admins); onAsk(row) opens it
 */
export default function alertColumns({ countOf, canAsk, onAsk }) {
  return [
    { title: 'Rule', dataIndex: 'code', key: 'code', width: 80 },
    { title: 'Probe ID', dataIndex: 'probeId', key: 'probeId', width: 100 },
    { title: 'First seen', dataIndex: 'firstSeen', key: 'firstSeen', width: 180, render: (v, row) => formatAlertTime(v ?? row.timestamp) },
    {
      title: 'Last seen', dataIndex: 'lastSeen', key: 'lastSeen', width: 180, defaultSortOrder: 'descend',
      sorter: (a, b) => Number(a.lastSeen ?? a.timestamp) - Number(b.lastSeen ?? b.timestamp),
      render: (v, row) => formatAlertTime(v ?? row.timestamp),
    },
    {
      title: 'Category', dataIndex: 'category', key: 'category', width: 140,
      render: (v) => {
        const t = String(v || '');
        const isAttack = t.trim().toLowerCase() === 'attack';
        return <span style={isAttack ? { color: colors.error, fontWeight: 600 } : {}}>{t}</span>;
      },
    },
    { title: 'Status', dataIndex: 'status', key: 'status', width: 120 },
    { title: 'Description', dataIndex: 'description', key: 'description' },
    { title: 'Src IP', dataIndex: 'srcIp', key: 'srcIp', width: 140 },
    { title: 'Dst IP', dataIndex: 'dstIp', key: 'dstIp', width: 140 },
    {
      title: 'Count', dataIndex: 'count', key: 'count', width: 90,
      sorter: (a, b) => (a.count || 0) - (b.count || 0),
      // Aggregated alerts carry the occurrences of their signature (rule + src + dst)
      render: (_, row) => (Number.isFinite(row?.count) ? row.count : countOf(row)),
    },
    {
      title: 'Targets', key: 'targets', width: 160,
      render: (_, row) => {
        const targets = Array.isArray(row?.targets) ? row.targets : [];
        if (targets.length === 0) return '';
        const n = row.distinctTargets || targets.length;
        const more = n > targets.length ? `\n… and ${n - targets.length} more` : '';
        return (
          <Tooltip title={<pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{targets.join('\n') + more}</pre>}>
            <span>{n === 1 ? targets[0] : `${n} distinct`}</span>
          </Tooltip>
        );
      },
    },
    {
      title: 'Actions', key: 'actions', width: 140, fixed: 'right', align: 'center',
      render: (_, row) => (
        <Dropdown
          trigger={['click']}
          placement="bottomRight"
          menu={{
            items: [{ key: 'explain-gpt', disabled: !canAsk, label: <span>Ask Assistant{!canAsk && <LockMark />}</span> }],
            onClick: ({ key }) => { if (key === 'explain-gpt') onAsk(row); },
          }}
        >
          <Button size="small">Actions</Button>
        </Dropdown>
      ),
    },
  ];
}
