import React, { useEffect, useState } from "react";
import { Drawer, Layout, Menu, Tooltip } from "antd";
import { Link, useLocation } from "react-router-dom";
import {
  DeploymentUnitOutlined, BlockOutlined, LineChartOutlined, SolutionOutlined, BugOutlined,
  ExperimentOutlined, InfoCircleOutlined, ApartmentOutlined, LockOutlined, CloudServerOutlined,
} from "@ant-design/icons";
import { useUserRole } from "../../hooks/useUserRole";
import { colors, layout } from "../../theme";
import "./styles.css";

const { Sider } = Layout;

/**
 * Navigation. `adminOnly` pages show a lock for non-admins (the page itself or the API
 * enforces it); `admin` pages are disabled for them. Groups open for any path in `paths`.
 */
const NAV = [
  {
    key: "traffic", label: "Traffic Analysis", icon: <ApartmentOutlined />, paths: ["/dpi", "/network", "/features"],
    children: [
      { key: "/dpi", label: "Deep Packet Inspection" },
      { key: "/network", label: "Network Analysis" },
      { key: "/features", label: "Feature Extraction" },
    ],
  },
  { key: "/build/ad", label: "Build", icon: <DeploymentUnitOutlined />, adminOnly: true },
  {
    key: "models", label: "Models", icon: <BlockOutlined />, paths: ["/models"],
    children: [
      { key: "/models/all", label: "All Models", paths: ["/models/datasets"] },
      { key: "/models/comparison", label: "Models Comparison" },
      { key: "/models/retrain", label: "Models Retraining", adminOnly: true },
    ],
  },
  {
    key: "detect", label: "Detect", icon: <LineChartOutlined />, paths: ["/predict"],
    children: [
      { key: "/predict/rule-based", label: "Rule-based Detection" },
      { key: "/predict", label: "Anomaly Prediction" },
    ],
  },
  { key: "/attacks", label: "Attacks", icon: <BugOutlined /> },
  { key: "/edges", label: "Edge Monitoring", icon: <CloudServerOutlined />, admin: true },
  {
    key: "xai", label: "XAI", icon: <SolutionOutlined />, paths: ["/xai"],
    children: [
      { key: "/xai/shap", label: "SHAP" },
      { key: "/xai/lime", label: "LIME" },
    ],
  },
  {
    key: "metrics", label: "Metrics", icon: <ExperimentOutlined />, paths: ["/metrics"],
    children: [
      { key: "/metrics/accountability", label: "Accountability Metrics" },
      { key: "/metrics/resilience", label: "Resilience Metrics" },
    ],
  },
  { key: "/about", label: "About", icon: <InfoCircleOutlined /> },
];

const matches = (pathname, path) => pathname === path || pathname.startsWith(`${path}/`);

/** The menu entry for a path: the longest matching link (so /predict/rule-based beats /predict). */
function selectedKey(pathname) {
  let best = null;
  for (const item of NAV.flatMap((i) => i.children || [i])) {
    for (const p of [item.key, ...(item.paths || [])]) {
      if (matches(pathname, p) && (!best || p.length > best.len)) best = { key: item.key, len: p.length };
    }
  }
  return best ? best.key : null;
}

const Lock = () => <LockOutlined style={{ fontSize: 12, color: colors.error, marginLeft: 8 }} />;

/** Fixed sidebar, or (`drawer`) a left drawer below the header on narrow screens. */
function MAIPSidebar({ drawer = false, open = false, onClose }) {
  const { isAdmin, isLoaded } = useUserRole();
  const nonAdmin = isLoaded && !isAdmin;
  const { pathname } = useLocation();

  const toItem = (n) => {
    const blocked = n.admin && nonAdmin;
    const label = (
      <span>
        {n.label}
        {(n.adminOnly || n.admin) && nonAdmin && <Lock />}
      </span>
    );
    return {
      key: n.key,
      icon: n.icon,
      disabled: blocked,
      label: blocked
        ? <Tooltip title="Admin access required" placement="right">{label}</Tooltip>
        : <Link to={n.key}>{label}</Link>,
    };
  };

  const items = NAV.map((n) => (n.children
    ? { key: n.key, icon: n.icon, label: n.label, children: n.children.map(toItem) }
    : toItem(n)));

  const openGroup = NAV.find((n) => n.children && n.paths.some((p) => matches(pathname, p)));
  const selected = selectedKey(pathname);

  // Groups the user opened stay open; the current page's group opens on every navigation
  const [openKeys, setOpenKeys] = useState(openGroup ? [openGroup.key] : []);
  useEffect(() => {
    if (openGroup) setOpenKeys((keys) => (keys.includes(openGroup.key) ? keys : [...keys, openGroup.key]));
  }, [openGroup]);

  const menu = (
    <nav aria-label="Main navigation" style={{ minHeight: "100%", display: "flex" }}>
      <Menu
        mode="inline"
        items={items}
        selectedKeys={selected ? [selected] : []}
        openKeys={openKeys}
        onOpenChange={setOpenKeys}
        style={{ borderInlineEnd: 0, paddingBlock: 8, flex: 1 }}
      />
    </nav>
  );

  if (drawer) {
    return (
      <Drawer
        placement="left"
        open={open}
        onClose={onClose}
        width={layout.siderWidth}
        closable={false}
        rootClassName="maip-sider"
        rootStyle={{ top: layout.headerHeight }}
        styles={{ body: { padding: 0 } }}
      >
        {menu}
      </Drawer>
    );
  }

  return (
    <Sider
      width={layout.siderWidth}
      className="maip-sider"
      style={{ position: "fixed", top: layout.headerHeight, left: 0, bottom: 0, overflow: "auto" }}
    >
      {menu}
    </Sider>
  );
}

export default MAIPSidebar;
