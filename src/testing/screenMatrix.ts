/**
 * PHASE10 §9.1 — helpers for the screen render matrix (en / hi / mr × light / dark). Jest only.
 */
import { screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

export const LANGS = ['en', 'hi', 'mr'] as const;
export const SCHEMES = ['light', 'dark'] as const;
export const MATRIX = LANGS.flatMap((lng) => SCHEMES.map((scheme) => [lng, scheme] as const));

/** No raw i18n key ("perm.cap.camera") and no unfilled interpolation ("{{") on screen. */
export function rawKeysOnScreen(): string[] {
  const texts = screen.UNSAFE_root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string);
  return texts.filter((s) => /^[a-z]+[A-Za-z]*(\.[A-Za-z_0-9]+)+$/.test(s) || s.includes('{{'));
}

/** Every pressable with a role of button on screen is at least `min` tall (J.3: ≥ 44 pt). */
export function smallTouchTargets(min = 44): string[] {
  return screen.UNSAFE_root
    .findAll((n) => n.props.accessibilityRole === 'button' && typeof n.type !== 'string' && n.props.onPress)
    .filter((n) => {
      const st = StyleSheet.flatten(typeof n.props.style === 'function' ? n.props.style({ pressed: false }) : n.props.style) ?? {};
      const h = (st as { minHeight?: number; height?: number }).minHeight ?? (st as { height?: number }).height;
      return typeof h === 'number' && h < min;
    })
    .map((n) => String(n.props.testID ?? n.props.accessibilityLabel ?? '?'));
}

/** Icon-only buttons need an accessible name. */
export function unlabelledButtons(): string[] {
  return screen.UNSAFE_root
    .findAll((n) => n.props.accessibilityRole === 'button' && typeof n.type !== 'string' && n.props.onPress)
    .filter((n) => !n.props.accessibilityLabel && !n.findAll((c) => typeof c.props.children === 'string').length)
    .map((n) => String(n.props.testID ?? '?'));
}
