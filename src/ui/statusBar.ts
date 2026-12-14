import { useCallback } from 'react';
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
