/**
 * MAIP design tokens: the one place for colors, fonts and component styling.
 * Passed to antd's ConfigProvider in App.js; pages use antd components (which pick these up)
 * or `colors` below instead of hard-coded hex values.
 */

export const colors = {
  primary: '#1677ff',
  success: '#52c41a',
  warning: '#faad14',
  error: '#ff4d4f',
  info: '#1677ff',
  purple: '#722ed1',
  text: 'rgba(0, 0, 0, 0.88)',
  textSecondary: '#8c8c8c',
  border: '#f0f0f0',
  headerBg: '#001529',
  siderBg: '#f7f8fa',
  pageBg: '#ffffff',
};

export const layout = {
  headerHeight: 64,
  siderWidth: 260,
  contentMaxWidth: 1440,
};

const theme = {
  token: {
    colorPrimary: colors.primary,
    colorSuccess: colors.success,
    colorWarning: colors.warning,
    colorError: colors.error,
    colorInfo: colors.info,
    colorTextSecondary: colors.textSecondary,
    colorBgLayout: colors.pageBg,
    borderRadius: 6,
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Noto Sans', sans-serif",
  },
  components: {
    Layout: {
      headerBg: colors.headerBg,
      headerHeight: layout.headerHeight,
      headerPadding: '0 24px',
      siderBg: colors.siderBg,
      bodyBg: colors.pageBg,
      footerBg: colors.pageBg,
    },
    Menu: {
      itemBg: colors.siderBg,
      subMenuItemBg: colors.siderBg,
      itemColor: '#595959',
      itemHoverBg: 'rgba(0, 0, 0, 0.04)',
      itemSelectedBg: '#e6f4ff',
      itemSelectedColor: colors.primary,
      itemMarginInline: 8,
      iconSize: 16,
    },
    Table: {
      headerBg: '#fafafa',
      borderColor: colors.border,
    },
    Card: {
      headerFontSize: 16,
    },
  },
};

export default theme;
