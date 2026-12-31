import React from 'react';
import { Button, Result, Spin } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useUserRole } from '../hooks/useUserRole';

/**
 * Admin-only pages: the sidebar disables their links, and a direct visit shows this notice
 * instead of the page. The API refuses their actions too.
 */
const AdminRoute = ({ children }) => {
  const { isLoaded, isSignedIn, isAdmin } = useUserRole();

  if (!isLoaded) {
    return <div style={{ textAlign: 'center', padding: 64 }}><Spin size="large" /></div>;
  }
  if (isAdmin) return children;

  return (
    <Result
      icon={<LockOutlined />}
      title="Admin access required"
      subTitle={isSignedIn
        ? 'This page is only available to administrators.'
        : 'This page is only available to administrators. Sign in with an administrator account.'}
      extra={isSignedIn
        ? <Link to="/models"><Button>Browse models</Button></Link>
        : <Link to="/sign-in"><Button type="primary">Sign in</Button></Link>}
    />
  );
};

export default AdminRoute;
