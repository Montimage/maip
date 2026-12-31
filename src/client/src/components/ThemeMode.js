/**
 * Light / dark mode: remembered in localStorage, defaulting to the system setting
 * (or forced with ?theme=dark / ?theme=light in the URL).
 *
 *   <ThemeModeProvider> wraps the app (antd ConfigProvider + App)
 *   useThemeMode()      -> { mode, isDark, toggle }
 *   <ThemeToggle />     sun / moon button (header)
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, ConfigProvider, Tooltip, theme as antdTheme } from 'antd';
import { MoonOutlined, SunOutlined } from '@ant-design/icons';
import { getTheme } from '../theme';

const STORAGE_KEY = 'maip-theme-mode';
const ThemeModeContext = createContext({ mode: 'light', isDark: false, toggle: () => {} });

function initialMode() {
  // ?theme=dark or ?theme=light in the URL wins (handy for links and screenshots)
  const fromUrl = new URLSearchParams(window.location.search).get('theme');
  if (fromUrl === 'light' || fromUrl === 'dark') return fromUrl;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch (e) { /* storage disabled */ }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Exposes theme tokens as CSS variables (--maip-*) for the few CSS files, and themes <body>. */
function CssVariables({ mode }) {
  const { token } = antdTheme.useToken();
  useEffect(() => {
    const root = document.documentElement;
    const vars = {
      '--maip-bg': token.colorBgLayout,
      '--maip-bg-container': token.colorBgContainer,
      '--maip-bg-subtle': token.colorFillQuaternary,
      '--maip-text': token.colorText,
      '--maip-text-secondary': token.colorTextSecondary,
      '--maip-border': token.colorBorderSecondary,
      '--maip-primary': token.colorPrimary,
      '--maip-error': token.colorError,
    };
    Object.entries(vars).forEach(([k, v]) => root.style.setProperty(k, v));
    root.style.colorScheme = mode;
    root.dataset.theme = mode;
  }, [token, mode]);
  return null;
}

export function ThemeModeProvider({ children }) {
  const [mode, setMode] = useState(initialMode);
  const toggle = useCallback(() => setMode((m) => (m === 'dark' ? 'light' : 'dark')), []);
  const themeConfig = useMemo(() => getTheme(mode), [mode]);

  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_KEY, mode); } catch (e) { /* storage disabled */ }
    // notification.*, message.* and Modal.* called outside components follow the theme too
    ConfigProvider.config({ holderRender: (node) => <ConfigProvider theme={themeConfig} form={{ colon: false }}>{node}</ConfigProvider> });
  }, [mode, themeConfig]);

  const value = useMemo(() => ({ mode, isDark: mode === 'dark', toggle }), [mode, toggle]);
  return (
    <ThemeModeContext.Provider value={value}>
      <ConfigProvider theme={themeConfig} form={{ colon: false }}>
        <CssVariables mode={mode} />
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </ThemeModeContext.Provider>
  );
}

export const useThemeMode = () => useContext(ThemeModeContext);

export function ThemeToggle() {
  const { isDark, toggle } = useThemeMode();
  const label = isDark ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        shape="circle"
        aria-label={label}
        onClick={toggle}
        icon={isDark ? <SunOutlined /> : <MoonOutlined />}
        style={{ color: 'rgba(255, 255, 255, 0.85)' }}
      />
    </Tooltip>
  );
}
