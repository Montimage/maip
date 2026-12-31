/**
 * MAIP design tokens: the one place for colors, fonts and component styling, in a light and
 * a dark version. getTheme(mode) is passed to antd's ConfigProvider (see ThemeMode.js).
 *
 * In pages:
 *   - prefer antd components and props (type="secondary", Tag color="success", ...), which follow the theme
 *   - for custom elements, read tokens with antd's theme.useToken() (token.colorBorderSecondary, ...)
 *   - `colors` holds the status hues that are the same in both modes
 *   - CSS files can use the --maip-* variables set by ThemeMode.js
 */
import { theme as antdTheme } from 'antd';

export const colors = {
  primary: '#1677ff',
  success: '#52c41a',
  warning: '#faad14',
  error: '#ff4d4f',
  info: '#1677ff',
  purple: '#722ed1',
  cyan: '#13c2c2',
  orange: '#fa8c16',
  magenta: '#eb2f96',
};

/** Colors for the attack / normal classes, used by charts and tables. */
export const classColors = {
  normal: colors.success,
  malware: colors.error,
};

export const layout = {
  headerHeight: 52,
  siderWidth: 260,
  contentMaxWidth: 1440,
};

const palette = {
  light: {
    headerBg: '#001529',
    siderBg: '#f7f8fa',
    pageBg: '#ffffff',
    menuItem: '#595959',
    menuSelectedBg: '#e6f4ff',
    menuSelected: colors.primary,
    tableHeaderBg: '#fafafa',
    border: '#d9d9d9',
    containerBg: '#ffffff',
    textTertiary: 'rgba(0, 0, 0, 0.56)',
  },
  dark: {
    headerBg: '#0b0f17',
    siderBg: '#141414',
    pageBg: '#0c0c0d',
    menuItem: 'rgba(255, 255, 255, 0.72)',
    menuSelectedBg: 'rgba(22, 119, 255, 0.22)',
    menuSelected: '#69b1ff',
    tableHeaderBg: '#1f1f22',
    border: '#3a3a3d',
    containerBg: '#18181b',
    textTertiary: 'rgba(255, 255, 255, 0.5)',
  },
};

export function getTheme(mode = 'light') {
  const p = palette[mode] || palette.light;
  return {
    algorithm: mode === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: colors.primary,
      colorSuccess: colors.success,
      colorWarning: colors.warning,
      colorError: colors.error,
      colorInfo: colors.info,
      colorBgLayout: p.pageBg,
      colorBgContainer: p.containerBg,
      // Box outlines (cards, tables, dividers): visible against the page in both modes
      colorBorderSecondary: p.border,
      // Hints and descriptions: antd's default (45% alpha) is below WCAG AA contrast (4.5:1)
      colorTextTertiary: p.textTertiary,
      colorTextDescription: p.textTertiary,
      borderRadius: 6,
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif",
    },
    components: {
      // Offline/Online switch: a visible track on white or dark pages
      Segmented: {
        trackBg: mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#f0f2f5',
      },
      Layout: {
        headerBg: p.headerBg,
        headerHeight: layout.headerHeight,
        headerPadding: '0 24px',
        siderBg: p.siderBg,
        bodyBg: p.pageBg,
        footerBg: p.pageBg,
      },
      Menu: {
        itemBg: p.siderBg,
        subMenuItemBg: p.siderBg,
        itemColor: p.menuItem,
        itemSelectedBg: p.menuSelectedBg,
        itemSelectedColor: p.menuSelected,
        itemMarginInline: 8,
        iconSize: 16,
      },
      Table: {
        headerBg: p.tableHeaderBg,
      },
      Card: {
        headerFontSize: 16,
      },
    },
  };
}

export default getTheme('light');
