import { useThemeMode } from '../components/ThemeMode';

/** Theme name for @ant-design/plots charts: <Column theme={useChartTheme()} ... /> */
export default function useChartTheme() {
  return useThemeMode().isDark ? 'dark' : 'default';
}
