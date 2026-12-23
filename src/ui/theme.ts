import { useColorScheme, type ViewStyle } from 'react-native';
import { useApp } from '../core/app';
import { activeBranding } from './branding';

/**
 * Design tokens (BUILD_GUIDE J.1). The default brand is deep teal; tenant branding (bootstrap
 * `branding.primaryColor`) overrides the primary colour at runtime and every derived surface
 * (hero, tints, chips, readable brand text) is recalculated from it — nothing brand-specific is hard-coded in screens.
 */
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 14, lg: 20, xl: 24, sheet: 28, pill: 999 } as const;
export const font = { xs: 12, sm: 14, md: 16, lg: 20, xl: 24, xxl: 30, hero: 34 } as const;

/**
 * Line height of a large heading (simulator low: tall Devanagari marks were clipped at 1.2–1.25×). Hindi and Marathi
 * get 1.5×, other languages `latin`×.
 */
export function headingLineHeight(size: number, lang: string, latin = 1.25): number {
  return Math.ceil(size * (/^(hi|mr)\b/.test(lang) ? 1.5 : latin));
}
export const TOUCH_MIN = 48;

const light = {
  bg: '#F2F6F6', surface: '#FFFFFF', text: '#0F1F1E', textMuted: '#556B69', border: '#E1EAE8',
  success: '#167C3A', successBg: '#E3F4EA', warning: '#8F5500', warningBg: '#FFF3DA',
  danger: '#B42318', dangerBg: '#FDECEA', info: '#1D5FB4', infoBg: '#E6EFFA', neutralBg: '#EAF0EF', onPrimary: '#FFFFFF',
  /** Text/icon colour on a `danger` filled background (≥ 4.5:1). */
  onDanger: '#FFFFFF',
  /** Light sheet that overlaps coloured headers (rounded top corners). */
  sheet: '#F2F6F6',
  /** Soft diffuse shadow colour for cards and the floating tab bar. */
  shadow: 'rgba(11, 61, 59, 0.10)',
  /** Positive accent dot (e.g. "something new" on the header bell). */
  accent: '#1FB59A',
};
const dark: typeof light = {
  bg: '#0A1413', surface: '#13201F', text: '#E8F2F1', textMuted: '#9DB3B0', border: '#223533',
  success: '#5CD08A', successBg: '#12301E', warning: '#F2B544', warningBg: '#332409',
  danger: '#FF8A80', dangerBg: '#3A1512', info: '#8AB4FF', infoBg: '#14213D', neutralBg: '#1B2A29', onPrimary: '#FFFFFF',
  // Light-red danger buttons in dark mode carry dark text (white on #FF8A80 is only ~2:1).
  onDanger: '#2B0B08',
  sheet: '#0A1413',
  shadow: 'rgba(0, 0, 0, 0.45)',
  accent: '#3DD6B5',
};

export type Theme = typeof light & {
  isDark: boolean;
  /** Tenant brand colour: filled buttons and accents. */
  primary: string;
  /** Pale brand tint: icon chips, stat tiles, selected choices (light mint for the default teal). */
  primaryBg: string;
  /** A slightly stronger tint for outlines/dividers on tinted surfaces (decorative only, never text). */
  primarySoft: string;
  /** Brand colour adjusted for text/links/ghost buttons on bg/surface/primaryBg (≥ 4.5:1 in light and dark mode). */
  primaryText: string;
  /** Dark brand surface for hero cards and coloured headers. */
  hero: string;
  /** Text on `hero` (≥ 7:1 so the muted variant still reads). */
  onHero: string;
  /** Secondary text on `hero` (≥ 4.5:1). */
  onHeroMuted: string;
  /** Translucent fill for round buttons on `hero` (back, more, menu). */
  heroButton: string;
};

/** Default brand: deep teal. */
export const DEFAULT_BRAND = '#0F5C57';

// ---- WCAG contrast helpers (pure; tested in themeContrast.test.ts) ----
function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.replace(/./g, (c) => c + c) : m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function toHex([r, g, b]: [number, number, number]) {
  return '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
}
export function luminance(hex: string): number {
  const c = rgb(hex) ?? [0, 0, 0];
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
export function mix(hex: string, toward: string, amount: number): string {
  const a = rgb(hex) ?? [0, 0, 0];
  const b = rgb(toward) ?? [0, 0, 0];
  return toHex([a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount]);
}
/** White or near-black, whichever reads better on `bg`. */
export function textOn(bg: string, dark = '#111827', light = '#FFFFFF'): string {
  return contrastRatio(bg, light) >= contrastRatio(bg, dark) ? light : dark;
}
/** Lightens (dark mode) or darkens (light mode) `color` in small steps until it reaches `min` against `bg`. */
export function readableOn(color: string, bg: string, min = 4.5): string {
  if (!rgb(color)) return color;
  const toward = luminance(bg) < 0.5 ? '#FFFFFF' : '#000000';
  let c = color;
  for (let i = 1; i <= 20 && contrastRatio(c, bg) < min; i++) c = mix(color, toward, i * 0.05);
  return c;
}

/** Hex colour accepted by the theme (#RGB / #RRGGBB); anything else falls back to the default. */
export function isHexColor(c: unknown): c is string {
  return typeof c === 'string' && rgb(c) !== null;
}

export function buildTheme(scheme: 'light' | 'dark', brandColor: string | null | undefined, secondaryColor?: string | null): Theme {
  const base = scheme === 'dark' ? dark : light;
  // Tenant secondary colour drives the decorative accent (dots, highlights; never text), kept visible on the surface.
  const accent = isHexColor(secondaryColor) ? readableOn(secondaryColor, base.surface, 3) : base.accent;
  const primary = brandColor && rgb(brandColor) ? brandColor : DEFAULT_BRAND;
  const primaryBg = scheme === 'dark' ? mix(primary, base.surface, 0.78) : mix(primary, '#FFFFFF', 0.9);
  const primarySoft = scheme === 'dark' ? mix(primary, base.surface, 0.62) : mix(primary, '#FFFFFF', 0.8);
  // Hero: the brand darkened until white text reaches 7:1 (so 80 % white secondary text stays ≥ 4.5:1).
  const hero = readableOn(mix(primary, '#000000', scheme === 'dark' ? 0.4 : 0.3), '#FFFFFF', 7);
  return {
    ...base,
    accent,
    isDark: scheme === 'dark',
    primary,
    onPrimary: textOn(primary),
    primaryBg,
    primarySoft,
    // Checked against the lighter/darker of bg and surface so it works on cards and screens alike.
    primaryText: readableOn(readableOn(readableOn(primary, base.surface), base.bg), primaryBg),
    hero,
    onHero: '#FFFFFF',
    onHeroMuted: 'rgba(255, 255, 255, 0.82)',
    heroButton: 'rgba(255, 255, 255, 0.16)',
  };
}

/** Soft diffuse elevation (cross-platform boxShadow); dark mode leans on a hairline border instead. */
export function shadow(t: Theme, level: 'card' | 'float' = 'card'): ViewStyle {
  const border: ViewStyle = t.isDark ? { borderWidth: 1, borderColor: t.border } : {};
  return level === 'float'
    ? { boxShadow: `0px 10px 30px ${t.shadow}`, ...border }
    : { boxShadow: `0px 6px 18px ${t.shadow}`, ...border };
}

/**
 * Tenant branding in effect, every field from ONE source (activeBranding): the signed-in organization's bootstrap
 * branding, else (sign-in screens after the org code) the branding /auth/discover returned. PHASE3_CONTRACT §5.
 */
export function useBranding() {
  const primary = useApp((s) => activeBranding(s)?.primaryColor ?? null);
  const secondary = useApp((s) => activeBranding(s)?.secondaryColor ?? null);
  const logoUrl = useApp((s) => activeBranding(s)?.logoUrl ?? null);
  const appName = useApp((s) => activeBranding(s)?.appName ?? null);
  return { primary, secondary, logoUrl, appName };
}

export function useTheme(): Theme {
  const scheme = useColorScheme();
  const { primary, secondary } = useBranding();
  return buildTheme(scheme === 'dark' ? 'dark' : 'light', primary, secondary);
}
