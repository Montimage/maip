// Tests render the app without a ClerkProvider: run them in no-login mode even when a local
// .env sets Clerk keys (CRA loads .env into tests too). Runs before each test file's imports.
delete process.env.REACT_APP_CLERK_PUBLISHABLE_KEY;
delete process.env.REACT_APP_ADMIN_EMAILS;
delete process.env.REACT_APP_ADMIN_USER_IDS;
