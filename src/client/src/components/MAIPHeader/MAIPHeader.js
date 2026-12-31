import React, { Component } from "react";
import { connect } from "react-redux";
import { Layout } from "antd";
import { Link } from "react-router-dom";
import {
  LoginOutlined,
} from "@ant-design/icons";
import "./styles.css";
import { useUserRole } from '../../hooks/useUserRole';
import { ThemeToggle } from '../ThemeMode';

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
    console.warn('[MAIPHeader] Clerk not available:', error);
  }
}

const { Header } = Layout;

class MAIPHeader extends Component {

  render() {

    return (
      <Header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 24px', height: 64 }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <a href="https://www.montimage.com/" style={{ display: 'flex', alignItems: 'center' }}>
            <img
              src={'/img/logo-montimage.png'}
              className="logo"
              alt="Logo"
              style={{ width: "100px", height: '64px' }}
            />
          </a>
          <Link to="/" style={{ textDecoration: 'none', marginLeft: '24px' }}>
            <div style={{ color: '#fff', fontSize: '24px', fontWeight: 700, whiteSpace: 'nowrap', cursor: 'pointer' }}>
              Montimage AI Platform
            </div>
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

export default withUserRole(connect(mapPropsToStates)(MAIPHeader));
