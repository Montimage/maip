import { useEffect, useState } from 'react';
// Same import style as index.js: require() would load a second copy of Clerk without the provider
import { useAuth, useUser } from '@clerk/clerk-react';
import { SERVER_URL } from '../constants';

// Check if Clerk is configured
const PUBLISHABLE_KEY = process.env.REACT_APP_CLERK_PUBLISHABLE_KEY;
const hasClerkKey = !!PUBLISHABLE_KEY;

/*
 * Admin rights come from the server (GET /api/me): the admin list stays in the server's
 * environment and is never built into the client. One request per signed-in user, shared
 * by every component; the UI only shows or locks controls, the API makes the decisions.
 */
const adminRequests = new Map(); // userId -> Promise<boolean>
const adminKnown = new Map(); // userId -> boolean, once answered

function fetchIsAdmin(userId) {
  if (!adminRequests.has(userId)) {
    const request = fetch(`${SERVER_URL}/api/me`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((me) => {
        // Sent without a token (Clerk hiccup): the server saw a visitor, so ask again next time
        if (!me.isSignedIn) throw new Error('request was not signed in');
        adminKnown.set(userId, !!me.isAdmin);
        return !!me.isAdmin;
      })
      .catch((e) => {
        console.warn('[auth] Could not load the user role:', e.message);
        adminRequests.delete(userId); // ask again on the next page
        return false;
      });
    adminRequests.set(userId, request);
  }
  return adminRequests.get(userId);
}

const SIGNED_OUT = {
  isSignedIn: false,
  isAdmin: false,
  canPerformOnlineActions: false,
  canPerformOfflineActions: false, // anonymous visitors are read-only
  userId: null,
  userEmail: null,
};

/**
 * Hook when Clerk is enabled
 */
const useClerkUserRole = () => {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { user } = useUser();
  const [role, setRole] = useState(() => ({ userId, isAdmin: adminKnown.get(userId) }));

  useEffect(() => {
    if (!isSignedIn || !userId) return undefined;
    let live = true;
    fetchIsAdmin(userId).then((isAdmin) => live && setRole({ userId, isAdmin }));
    return () => { live = false; };
  }, [isSignedIn, userId]);

  if (!isLoaded) return { ...SIGNED_OUT, isLoaded: false };
  if (!isSignedIn) return { ...SIGNED_OUT, isLoaded: true };

  const known = role.userId === userId ? role.isAdmin : adminKnown.get(userId);
  if (known === undefined) {
    // Signed in, role not answered yet: pages wait instead of flashing locked controls
    return { ...SIGNED_OUT, isLoaded: false, isSignedIn: true, canPerformOfflineActions: true, userId, user };
  }

  return {
    isLoaded: true,
    isSignedIn: true,
    isAdmin: known,
    canPerformOnlineActions: known,
    canPerformOfflineActions: true,
    userId,
    userEmail: user?.primaryEmailAddress?.emailAddress,
    user,
  };
};

/**
 * Hook when Clerk is disabled - grant admin access to all
 */
const useNoAuthUserRole = () => {
  return {
    isLoaded: true,
    isSignedIn: true, // Treat as signed in so features aren't blocked
    isAdmin: true, // All users are admin when no auth
    canPerformOnlineActions: true, // All actions allowed
    canPerformOfflineActions: true,
    userId: 'anonymous', // Provide a dummy user ID
    userEmail: 'anonymous@localhost',
    user: {
      // Minimal user object for compatibility
      id: 'anonymous',
      primaryEmailAddress: { emailAddress: 'anonymous@localhost' }
    },
  };
};

/**
 * Export appropriate hook based on configuration
 */
export const useUserRole = (hasClerkKey && useAuth && useUser) ? useClerkUserRole : useNoAuthUserRole;
