import React, { lazy, Suspense, useEffect, useState } from "react";
import { Alert, Grid, Layout, Spin } from 'antd';
import "antd/dist/reset.css";
import { layout } from "./theme";
import { ThemeModeProvider } from "./components/ThemeMode";
import {
  BrowserRouter as Router,
  Routes,
  Route,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { bindNavigate } from "./utils/navigation";

import MAIPHeader from "./components/MAIPHeader";
import MAIPSidebar from "./components/MAIPSidebar";
import MAIPFooter from "./components/MAIPFooter";
import AdminRoute from "./components/AdminRoute";
import LandingPage from "./pages/LandingPage";

// Pages load on demand: the first visit only downloads the shell and the landing page
const ModelListPage = lazy(() => import("./pages/ModelListPage"));
const ModelsComparisonPage = lazy(() => import("./pages/ModelsComparisonPage"));
const DatasetPage = lazy(() => import("./pages/DatasetPage"));
const BuildADPage = lazy(() => import("./pages/BuildADPage"));
const RetrainPage = lazy(() => import("./pages/RetrainPage"));
const AttacksPage = lazy(() => import("./pages/AttacksPage"));
const PredictRuleBasedPage = lazy(() => import("./pages/PredictRuleBasedPage"));
const PredictPage = lazy(() => import("./pages/PredictPage"));
const XAILimePage = lazy(() => import("./pages/XAILimePage"));
const XAIShapPage = lazy(() => import("./pages/XAIShapPage"));
const AccountabilityMetricsPage = lazy(() => import("./pages/AccountabilityMetricsPage"));
const ResilienceMetricsPage = lazy(() => import("./pages/ResilienceMetricsPage"));
const FeatureExtractionPage = lazy(() => import("./pages/FeatureExtractionPage"));
const DPIPage = lazy(() => import("./pages/DPIPage"));
const NetworkPage = lazy(() => import("./pages/NetworkPage"));
const SignInPage = lazy(() => import("./pages/SignInPage"));
const SignUpPage = lazy(() => import("./pages/SignUpPage"));
const EdgesPage = lazy(() => import("./pages/EdgesPage"));

const { ErrorBoundary } = Alert;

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
          <MAIPHeader onMenuClick={narrow ? () => setNavOpen(true) : undefined} />
          <Layout style={{ paddingTop: layout.headerHeight }}>
            <MAIPSidebar drawer={narrow} open={navOpen} onClose={() => setNavOpen(false)} />
            <Layout style={{ marginLeft: narrow ? 0 : layout.siderWidth }}>
              <Layout.Content style={{ padding: narrow ? 12 : 24, minHeight: `calc(100vh - ${layout.headerHeight + 46}px)` }}>
                <ErrorBoundary key={routeKey}>
                <Suspense fallback={<div style={{ textAlign: "center", padding: 64 }}><Spin size="large" /></div>}>
                <Routes key={routeKey}>
            {/* Public routes */}
            <Route path="/" element={<LandingPage />} />
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/sign-up" element={<SignUpPage />} />
            <Route path="/about" element={<LandingPage />} />
            
            {/* Public read-only routes */}
            <Route path="/features" element={<FeatureExtractionPage />} />
            <Route path="/models/all" element={<ModelListPage />} />
            <Route path="/models/comparison" element={<ModelsComparisonPage />} />
            <Route path="/models/datasets/:modelId/:datasetType" element={<DatasetPage />} />
            <Route path="/dpi" element={<DPIPage />} />
            <Route path="/network" element={<NetworkPage />} />
            
            {/* Build and Retrain routes - accessible to all (pages have frozen overlays for non-admins) */}
            <Route 
              path="/models/retrain" 
              element={<RetrainPage />} 
            />
            <Route 
              path="/models/retrain/:modelId" 
              element={<RetrainPage />} 
            />
            <Route 
              path="/build/ad" 
              element={<BuildADPage app="ad" />} 
            />
            
            {/* XAI routes - public */}
            <Route 
              path="/xai/shap" 
              element={<XAIShapPage />} 
            />
            <Route 
              path="/xai/shap/:modelId" 
              element={<XAIShapPage />} 
            />
            <Route 
              path="/xai/lime" 
              element={<XAILimePage />} 
            />
            <Route 
              path="/xai/lime/:modelId" 
              element={<XAILimePage />} 
            />
            
            {/* Metrics routes - public */}
            <Route 
              path="/metrics/accountability" 
              element={<AccountabilityMetricsPage />} 
            />
            <Route 
              path="/metrics/accountability/:modelId" 
              element={<AccountabilityMetricsPage />} 
            />
            <Route 
              path="/metrics/resilience" 
              element={<ResilienceMetricsPage />} 
            />
            <Route 
              path="/metrics/resilience/:modelId" 
              element={<ResilienceMetricsPage />} 
            />
            
            {/* Edge monitoring - admins only (the API enforces it too) */}
            <Route path="/edges" element={<AdminRoute><EdgesPage /></AdminRoute>} />

            {/* Attack routes - public */}
            <Route 
              path="/attacks" 
              element={<AttacksPage />} 
            />
            <Route 
              path="/attacks/:modelId" 
              element={<AttacksPage />} 
            />
            
            {/* Prediction routes - public access (online mode restricted to admins within page) */}
            <Route path="/predict" element={<PredictPage />} />
            <Route path="/predict/online" element={<PredictPage />} />
            <Route path="/predict/online/:modelId" element={<PredictPage />} />
            <Route path="/predict/offline" element={<PredictPage />} />
            <Route path="/predict/offline/:modelId" element={<PredictPage />} />
            <Route path="/predict/rule-based" element={<PredictRuleBasedPage />} />
            <Route path="/predict/:modelId" element={<PredictPage />} />
            
                </Routes>
                </Suspense>
                </ErrorBoundary>
              </Layout.Content>
              <MAIPFooter />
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
