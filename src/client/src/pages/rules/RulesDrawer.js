import React from 'react';
import { Button, Drawer, Input, Popconfirm, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { DeleteOutlined, EditOutlined, FileTextOutlined, PlusOutlined } from '@ant-design/icons';
import { GatedButton, LockMark } from '../../components/ui';

const typeColor = (t) => ({ attack: 'red', evasion: 'orange', anomaly: 'gold' }[String(t).toLowerCase()] || 'blue');

/**
 * Rule catalog drawer: choose the rules to run (include spec such as "110-117, 56"), view their
 * XML and, for admins with rule editing enabled, add / edit / remove user rules.
 */
export default function RulesDrawer({
  open, onClose, rules, rulesLoading, enabledRuleIds, disabled, canEdit, editingEnabled, isSignedIn,
  useRulesInput, onUseRulesInputChange, onApply, onReset, onViewXml, onEdit, onDelete, onAdd,
}) {
  const usingAll = enabledRuleIds.length === 0 || enabledRuleIds.length === rules.length;
  const enabledSet = new Set(enabledRuleIds);
  const displayedRules = usingAll ? rules : rules.filter((r) => enabledSet.has(r.id));
  const columns = [
    { title: 'Rule ID', dataIndex: 'id', key: 'id', width: 90, sorter: (a, b) => a.id - b.id },
    {
      title: 'Type', dataIndex: 'type', key: 'type', width: 110,
      filters: [...new Set(rules.map((r) => r.type))].filter(Boolean).map((t) => ({ text: t, value: t })),
      onFilter: (v, r) => r.type === v,
      render: (t) => (t ? <Tag color={typeColor(t)}>{t}</Tag> : '-'),
    },
    {
      title: 'Description', dataIndex: 'description', key: 'description', ellipsis: true,
      render: (d) => <Tooltip title={d}>{d || '-'}</Tooltip>,
    },
    {
      title: 'Action', key: 'action', width: 210,
      render: (_, r) => (
        <Space size={4}>
          {r.hasXml
            ? <Button size="small" icon={<FileTextOutlined />} onClick={() => onViewXml(r.id)}>XML</Button>
            : <Typography.Text type="secondary" style={{ fontSize: 12 }}>no source</Typography.Text>}
          {r.userAdded && canEdit && (
            <>
              <Button size="small" icon={<EditOutlined />} aria-label={`Edit rule ${r.id}`} disabled={disabled} onClick={() => onEdit(r.id)} />
              <Popconfirm title={`Remove rule ${r.id}?`} okText="Remove" okButtonProps={{ danger: true }}
                onConfirm={() => onDelete(r.id)} disabled={disabled}>
                <Button size="small" danger icon={<DeleteOutlined />} aria-label={`Remove rule ${r.id}`} disabled={disabled} />
              </Popconfirm>
            </>
          )}
        </Space>
      ),
    },
  ];
  return (
    <Drawer
      title="Rules"
      width={720}
      open={open}
      onClose={onClose}
      extra={editingEnabled ? (
        <GatedButton need="admin" icon={<PlusOutlined />} disabled={disabled} onClick={onAdd}>
          Add rule
        </GatedButton>
      ) : null}
    >
      <Typography.Paragraph type="secondary">
        {usingAll
          ? `All ${rules.length} rules run.`
          : <span>Using {displayedRules.length} of {rules.length} rules (the others are excluded with <code>-x</code>).</span>}
      </Typography.Paragraph>
      <Space style={{ marginBottom: 12 }} wrap>
        <Tooltip title={isSignedIn
          ? 'Run only these rule IDs. Accepts ranges and lists, e.g. 110-117, 56, 90-93. Leave empty to run all rules.'
          : 'Sign in required: anonymous visitors run all rules'}>
          <Typography.Text strong>Use only rules{!isSignedIn && <LockMark />}</Typography.Text>
        </Tooltip>
        <Input
          data-testid="rules-use-only"
          placeholder="e.g. 110-117, 56  (empty = all rules)"
          value={useRulesInput}
          onChange={(e) => onUseRulesInputChange(e.target.value)}
          onPressEnter={onApply}
          disabled={disabled || !isSignedIn}
          style={{ width: 320 }}
          allowClear
        />
        <GatedButton need="signin" type="primary" onClick={onApply} disabled={disabled}>Apply</GatedButton>
        <Button onClick={onReset} disabled={disabled || usingAll}>Show all</Button>
      </Space>
      <Table
        rowKey="id"
        size="small"
        loading={rulesLoading}
        columns={columns}
        dataSource={displayedRules}
        pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `Total ${t} rules` }}
      />
    </Drawer>
  );
}
