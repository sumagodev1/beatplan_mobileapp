import { useCallback, useEffect } from 'react';
import { useFocusEffect } from 'expo-router';
import { StatusBar, type StatusBarStyle } from 'expo-status-bar';

/**
 * Status-bar text colour follows the focused screen: light on the dark brand header, automatic elsewhere.
 * Tab screens stay mounted, so a declarative <StatusBar> per screen would fight; focus decides instead.
 */
let current: StatusBarStyle = 'auto';

export function applyStatusBar(style: StatusBarStyle) {
  current = style;
  StatusBar.setStyle(style, true);
}

/** Temporarily override (e.g. while the drawer is open) and restore the focused screen's style afterwards. */
export function overrideStatusBar(style: StatusBarStyle) {
  StatusBar.setStyle(style, true);
  return () => StatusBar.setStyle(current, true);
}

export function useFocusStatusBar(style: StatusBarStyle) {
  useFocusEffect(
    useCallback(() => {
      applyStatusBar(style);
    }, [style]),
  );
}

/**
 * Sim run 2 L1: a full-screen sheet (signature, date, dropdown) opened over the dark brand header kept the white
 * status bar text on its light background — unreadable. While the sheet is open the text follows the sheet's colour
 * (dark text on light, light on dark); closing restores the screen's style.
 */
export function useSheetStatusBar(visible: boolean, isDark: boolean) {
  useEffect(() => {
    if (!visible) return;
    return overrideStatusBar(isDark ? 'light' : 'dark');
  }, [visible, isDark]);
}
