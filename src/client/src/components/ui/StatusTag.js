import React from 'react';
import { Tag } from 'antd';
import {
  CheckCircleOutlined, CloseCircleOutlined, ClockCircleOutlined, MinusCircleOutlined, SyncOutlined,
} from '@ant-design/icons';

/** One look for every job / capture / upload state across the platform. */
const STATES = {
  running: { color: 'processing', icon: <SyncOutlined spin />, label: 'Running' },
  processing: { color: 'processing', icon: <SyncOutlined spin />, label: 'Processing' },
  capturing: { color: 'processing', icon: <SyncOutlined spin />, label: 'Capturing' },
  uploading: { color: 'processing', icon: <SyncOutlined spin />, label: 'Uploading' },
  active: { color: 'processing', icon: <SyncOutlined spin />, label: 'Active' },
  pending: { color: 'default', icon: <ClockCircleOutlined />, label: 'Pending' },
  queued: { color: 'default', icon: <ClockCircleOutlined />, label: 'Queued' },
  waiting: { color: 'default', icon: <ClockCircleOutlined />, label: 'Waiting' },
  done: { color: 'success', icon: <CheckCircleOutlined />, label: 'Done' },
  completed: { color: 'success', icon: <CheckCircleOutlined />, label: 'Completed' },
  success: { color: 'success', icon: <CheckCircleOutlined />, label: 'Success' },
  ready: { color: 'success', icon: <CheckCircleOutlined />, label: 'Ready' },
  failed: { color: 'error', icon: <CloseCircleOutlined />, label: 'Failed' },
  error: { color: 'error', icon: <CloseCircleOutlined />, label: 'Error' },
  stopped: { color: 'default', icon: <MinusCircleOutlined />, label: 'Stopped' },
  cancelled: { color: 'default', icon: <MinusCircleOutlined />, label: 'Cancelled' },
};

export const statusColor = (status) => (STATES[String(status || '').toLowerCase()] || {}).color || 'default';

/** <StatusTag status="running" /> or with a custom text: <StatusTag status="done">7 files</StatusTag> */
export default function StatusTag({ status, children, style }) {
  const s = STATES[String(status || '').toLowerCase()] || { color: 'default', label: status || 'Unknown' };
  return <Tag color={s.color} icon={s.icon} style={style}>{children || s.label}</Tag>;
}
