import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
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
/**
 * Android report 1 K4 (white text on a light sheet, a27 / a31 / a57, not every time): on Android a Modal is its own
 * window, which copies the status-bar text colour from the activity's window when it is created. The colour was set in
 * an effect — sometimes after the Modal's window existed. On Android the sheet therefore shows one frame after the
 * colour is set: returns whether to show the Modal now. iOS shows it at once, as before.
 */
export function useSheetStatusBar(visible: boolean, isDark: boolean): boolean {
  const android = Platform.OS === 'android';
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const restore = overrideStatusBar(isDark ? 'light' : 'dark');
    const frame = android ? requestAnimationFrame(() => setReady(true)) : null;
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      restore();
      // closed (or the colour changes): the next opening waits for its colour again
      setReady(false);
    };
  }, [visible, isDark, android]);
  return android ? visible && ready : visible;
}
