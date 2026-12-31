import React, { Component } from "react";
import { connect } from "react-redux";
import { Button, Layout } from "antd";
import { Link } from "react-router-dom";
import { LoginOutlined, MenuOutlined } from "@ant-design/icons";
import "./AppHeader.css";
import { useUserRole } from '../hooks/useUserRole';
import { ThemeToggle } from './ThemeMode';
import { layout } from '../theme';

// Determine if Clerk is configured at build time
const HAS_CLERK_KEY = !!(process.env.REACT_APP_CLERK_PUBLISHABLE_KEY);

// Conditionally import Clerk components only if key is present
let SignedIn, SignedOut, SignInButton, UserButton;
if (HAS_CLERK_KEY) {
  try {
    const clerkReact = require('@clerk/clerk-react');
    SignedIn = clerkReact.SignedIn;
    SignedOut = clerkReact.SignedOut;
    SignInButton = clerkReact.SignInButton;
    UserButton = clerkReact.UserButton;
  } catch (error) {
    console.warn('[AppHeader] Clerk not available:', error);
  }
}

const { Header } = Layout;

class AppHeader extends Component {

  render() {

    return (
      <Header className="maip-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: layout.headerHeight }}>
        <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
          {this.props.onMenuClick && (
            <Button
              type="text"
              icon={<MenuOutlined />}
              aria-label="Open navigation"
              onClick={this.props.onMenuClick}
              style={{ color: '#fff', marginRight: 8 }}
            />
          )}
          <a href="https://www.montimage.com/" aria-label="Montimage website" style={{ display: 'flex', alignItems: 'center' }}>
            <img
              src={'/img/logo-montimage.png'}
              className="logo"
              alt="Montimage"
              style={{ width: 80, height: layout.headerHeight, objectFit: 'contain' }}
            />
          </a>
          <Link to="/" className="maip-header-title">
            Montimage AI Platform
          </Link>
        </div>
        
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <ThemeToggle />
          {/* Clerk Authentication - Sign in button */}
          {HAS_CLERK_KEY && SignedOut && SignInButton && (
            <SignedOut>
              <SignInButton mode="modal">
                <span style={{
                  color: '#fff',
                  cursor: 'pointer',
                  fontSize: '14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '6px 12px',
                  transition: 'opacity 0.2s'
                }}
                onMouseEnter={(e) => e.currentTarget.style.opacity = '0.8'}
                onMouseLeave={(e) => e.currentTarget.style.opacity = '1'}>
                  <LoginOutlined />
                  <span>Sign in</span>
                </span>
              </SignInButton>
            </SignedOut>
          )}

          {/* User avatar when signed in */}
          {HAS_CLERK_KEY && SignedIn && UserButton && (
            <SignedIn>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                {this.props.user && (
                  <span style={{ color: '#fff', fontSize: '16px' }}>
                    Welcome, {this.props.user.firstName || this.props.user.username || 'User'}
                  </span>
                )}
                <UserButton
                  afterSignOutUrl="/"
                  appearance={{
                    elements: {
                      avatarBox: "width-32 height-32"
                    }
                  }}
                />
              </div>
            </SignedIn>
          )}
        </div>
      </Header>
    );
  }
}

const mapPropsToStates = ({ requesting }) => ({
  requesting,
});

// HOC to inject user role and user info into class component
function withUserRole(Component) {
  return function WrappedComponent(props) {
    const userRole = useUserRole();
    // user is already in userRole, no need to call useUser separately
    return <Component {...props} isAdmin={userRole.isAdmin} isSignedIn={userRole.isSignedIn} isLoaded={userRole.isLoaded} user={userRole.user} />;
  };
}

export default withUserRole(connect(mapPropsToStates)(AppHeader));
