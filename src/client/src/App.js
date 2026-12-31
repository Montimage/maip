import React, { lazy, Suspense, useEffect, useState } from "react";
import { Alert, Button, Grid, Layout, Result, Spin } from 'antd';
import "antd/dist/reset.css";
import { layout } from "./theme";
import { ThemeModeProvider } from "./components/ThemeMode";
import {
  BrowserRouter as Router,
  Routes,
  Route,
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { bindNavigate } from "./utils/navigation";

import AppHeader from "./components/AppHeader";
import AppSidebar from "./components/AppSidebar";
import AppFooter from "./components/AppFooter";
import AdminRoute from "./components/AdminRoute";
import LandingPage from "./pages/LandingPage";

// Pages load on demand: the first visit only downloads the shell and the landing page
const ModelsPage = lazy(() => import("./pages/ModelsPage"));
const ComparePage = lazy(() => import("./pages/ComparePage"));
const DatasetPage = lazy(() => import("./pages/DatasetPage"));
const BuildPage = lazy(() => import("./pages/BuildPage"));
const RetrainPage = lazy(() => import("./pages/RetrainPage"));
const AttacksPage = lazy(() => import("./pages/AttacksPage"));
const RulesPage = lazy(() => import("./pages/RulesPage"));
const PredictPage = lazy(() => import("./pages/PredictPage"));
const LimePage = lazy(() => import("./pages/LimePage"));
const ShapPage = lazy(() => import("./pages/ShapPage"));
const AccountabilityPage = lazy(() => import("./pages/AccountabilityPage"));
const ResiliencePage = lazy(() => import("./pages/ResiliencePage"));
const FeaturesPage = lazy(() => import("./pages/FeaturesPage"));
const DPIPage = lazy(() => import("./pages/DPIPage"));
const NetworkPage = lazy(() => import("./pages/NetworkPage"));
const SignInPage = lazy(() => import("./pages/SignInPage"));
const SignUpPage = lazy(() => import("./pages/SignUpPage"));
const EdgesPage = lazy(() => import("./pages/EdgesPage"));

const { ErrorBoundary } = Alert;

// Public pages; actions that need a sign-in are locked in the pages and refused by the API
const ROUTES = [
  ["/", LandingPage],
  ["/about", LandingPage],
  ["/sign-in", SignInPage],
  ["/sign-up", SignUpPage],
  ["/dpi", DPIPage],
  ["/network", NetworkPage],
  ["/features", FeaturesPage],
  ["/models", ModelsPage],
  ["/models/compare", ComparePage],
  ["/models/datasets/:modelId/:datasetType", DatasetPage],
  ["/predict/:modelId?", PredictPage],
  ["/rules", RulesPage],
  ["/xai/shap/:modelId?", ShapPage],
  ["/xai/lime/:modelId?", LimePage],
  ["/metrics/accountability/:modelId?", AccountabilityPage],
  ["/metrics/resilience/:modelId?", ResiliencePage],
];

// Admins only: the sidebar disables them, AdminRoute shows a notice, the API refuses them
const ADMIN_ROUTES = [
  ["/build", BuildPage],
  ["/models/retrain/:modelId?", RetrainPage],
  ["/attacks/:modelId?", AttacksPage],
  ["/edges", EdgesPage],
];

// Old paths, kept working for bookmarks and links
const MOVED = {
  "/build/ad": "/build",
  "/models/all": "/models",
  "/models/comparison": "/models/compare",
  "/predict/rule-based": "/rules",
  "/predict/online/:modelId?": "/predict?mode=online",
  "/predict/offline/:modelId?": "/predict",
};

function Moved({ to }) {
  const { modelId } = useParams();
  const { search } = useLocation();
  const [path, query] = to.split("?");
  const params = new URLSearchParams(search);
  new URLSearchParams(query).forEach((v, k) => params.set(k, v));
  const qs = params.toString();
  return <Navigate replace to={{ pathname: modelId ? `${path}/${modelId}` : path, search: qs ? `?${qs}` : "" }} />;
}

function NotFound() {
  return (
    <Result
      status="404"
      title="Page not found"
      subTitle="This page does not exist or has moved."
      extra={<Link to="/"><Button type="primary">Back to home</Button></Link>}
    />
  );
}

function AppShell() {
  const location = useLocation();
  bindNavigate(useNavigate());
  // Pages read their params from the URL when they mount, so remount them on every navigation,
  // as a full page load did. The page's error boundary resets too, so one broken page doesn't stick.
  const routeKey = location.pathname + location.search;

  // Below the lg breakpoint (992px) the sidebar becomes a drawer opened from the header
  const screens = Grid.useBreakpoint();
  const narrow = screens.lg === false;
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => setNavOpen(false), [location.pathname, narrow]);

  return (
        <Layout style={{ minHeight: "100vh" }}>
          <AppHeader onMenuClick={narrow ? () => setNavOpen(true) : undefined} />
          <Layout style={{ paddingTop: layout.headerHeight }}>
            <AppSidebar drawer={narrow} open={navOpen} onClose={() => setNavOpen(false)} />
            <Layout style={{ marginLeft: narrow ? 0 : layout.siderWidth }}>
              <Layout.Content style={{ padding: narrow ? 12 : 24, minHeight: `calc(100vh - ${layout.headerHeight + 46}px)` }}>
                <ErrorBoundary key={routeKey}>
                <Suspense fallback={<div style={{ textAlign: "center", padding: 64 }}><Spin size="large" /></div>}>
                <Routes key={routeKey}>
                  {ROUTES.map(([path, Page]) => <Route key={path} path={path} element={<Page />} />)}
                  {ADMIN_ROUTES.map(([path, Page]) => <Route key={path} path={path} element={<AdminRoute><Page /></AdminRoute>} />)}
                  {Object.entries(MOVED).map(([from, to]) => <Route key={from} path={from} element={<Moved to={to} />} />)}
                  <Route path="*" element={<NotFound />} />
                </Routes>
                </Suspense>
                </ErrorBoundary>
              </Layout.Content>
              <AppFooter />
            </Layout>
          </Layout>
        </Layout>
  );
}

function App() {
  return (
    <ThemeModeProvider>
      <Router>
        <AppShell />
      </Router>
    </ThemeModeProvider>
  );
}


export default App;
