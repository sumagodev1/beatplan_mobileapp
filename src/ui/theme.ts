import { useColorScheme } from 'react-native';
import { useApp } from '../core/app';

/** Design tokens (BUILD_GUIDE J.1). Primary colour comes from tenant branding at runtime. */
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 6, md: 10, lg: 16, pill: 999 } as const;
export const font = { xs: 12, sm: 14, md: 16, lg: 20, xl: 24, xxl: 30 } as const;
export const TOUCH_MIN = 48;

const light = {
  bg: '#F6F7FB', surface: '#FFFFFF', text: '#111827', textMuted: '#5B6475', border: '#E3E6EE',
  success: '#167C3A', successBg: '#E5F5EA', warning: '#9A5B00', warningBg: '#FFF4DC',
  danger: '#B42318', dangerBg: '#FDECEA', info: '#1D4ED8', infoBg: '#E7EEFF', neutralBg: '#EEF0F4', onPrimary: '#FFFFFF',
};
const dark: typeof light = {
  bg: '#0E1116', surface: '#171B22', text: '#F2F4F8', textMuted: '#A3ACBA', border: '#2A303B',
  success: '#5CD08A', successBg: '#12301E', warning: '#F2B544', warningBg: '#332409',
  danger: '#FF8A80', dangerBg: '#3A1512', info: '#8AB4FF', infoBg: '#14213D', neutralBg: '#222833', onPrimary: '#FFFFFF',
};

export type Theme = typeof light & { primary: string; primaryBg: string };

export function useTheme(): Theme {
  const scheme = useColorScheme();
  const brand = useApp((s) => s.bootstrap?.tenant.branding.primaryColor) ?? '#2457D6';
  const base = scheme === 'dark' ? dark : light;
  return { ...base, primary: brand, primaryBg: scheme === 'dark' ? '#16224A' : '#EAF0FF' };
}
