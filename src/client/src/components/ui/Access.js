import React from 'react';
import { Alert, Button, Tooltip } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useUserRole } from '../../hooks/useUserRole';
import { colors } from '../../theme';

/**
 * One access model for the whole UI (the server enforces the same rules, see
 * src/server/middleware/accessPolicy.js):
 *   'signin'  signed-in users and admins
 *   'admin'   admins only
 * Locked controls are disabled, show a lock and say why in a tooltip.
 */
export const ACCESS_MESSAGE = {
  signin: 'Sign in required',
  admin: 'Admin access required',
};

/** Whether the current user may do something that needs `need` ('signin' | 'admin'). */
export function useAccess(need) {
  const { isLoaded, isSignedIn, isAdmin } = useUserRole();
  const allowed = need === 'admin' ? isAdmin : need === 'signin' ? isSignedIn : true;
  return { allowed: !!allowed, isLoaded, message: allowed ? null : ACCESS_MESSAGE[need] };
}

/** Lock icon shown next to a locked menu entry or label. */
export const LockMark = () => <LockOutlined style={{ fontSize: 12, color: colors.error, marginLeft: 8 }} />;

/** Label with a lock when `locked`: for menu items. */
export const lockedLabel = (label, locked) => (locked ? <span>{label}<LockMark /></span> : label);

/** antd Button that is disabled, with a lock and a tooltip, when the user lacks `need`. */
export function GatedButton({ need, tooltip, icon, disabled, children, ...props }) {
  const { allowed, message } = useAccess(need);
  const button = (
    <Button {...props} icon={allowed ? icon : <LockOutlined />} disabled={disabled || !allowed}>
      {children}
    </Button>
  );
  const title = allowed ? tooltip : message;
  return title ? <Tooltip title={title}><span style={{ display: 'inline-block' }}>{button}</span></Tooltip> : button;
}

/**
 * Notice at the top of a page whose actions need `need`; nothing when allowed.
 * `browse`: the page also shows existing results that anyone can look at.
 */
export function AccessNotice({ need, action, browse = true }) {
  const { allowed, isLoaded } = useAccess(need);
  if (allowed || !isLoaded) return null;
  const message = need === 'admin'
    ? `Admin access required to ${action}.`
    : <span><Link to="/sign-in">Sign in</Link> to {action}.{browse && ' You can still browse the existing results.'}</span>;
  return <Alert type="info" showIcon icon={<LockOutlined />} style={{ marginBottom: 16 }} message={message} />;
}
