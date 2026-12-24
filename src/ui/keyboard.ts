/**
 * Android report 1, K1: the keyboard covered fields and buttons (New Outlet: Save completely hidden; sign-in about
 * 60 px; the task comment sheet). The cause: Android draws edge-to-edge (Expo SDK 58), so `adjustResize` no longer
 * shrinks the window and only KeyboardAvoidingView moves anything — and RN's KeyboardAvoidingView compares its frame
 * from onLayout (relative to its PARENT) with the keyboard's top in WINDOW coordinates. Everything above the parent (the
 * status bar, the dark header) was left out, exactly the part that stayed covered. iOS is not changed by any of this.
 *  - Screen: the window position of the view around it is measured and given as keyboardVerticalOffset.
 *  - Full-screen sheets (a Modal: its own window, no KeyboardAvoidingView): the keyboard's height as bottom padding.
 * Simulator report 1, F4: the iPhone has the same fault (New Outlet: Save hidden; finishing a visit: its button) — the
 * KeyboardAvoidingView's frame is parent-relative on iOS too. One solution for both platforms now: the measured offset
 * on every Screen that avoids the keyboard, the keyboard's height under every full-screen sheet.
 */
import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/** The window position (top) of a view, for keyboardVerticalOffset (a seam for tests: Jest has no layout). */
export function measureWindowY(view: { measureInWindow?: (cb: (x: number, y: number) => void) => void } | null, done: (y: number) => void): void {
  view?.measureInWindow?.((_x, y) => {
    if (Number.isFinite(y)) done(Math.max(0, Math.round(y)));
  });
}

/** The keyboard's height while it is shown (dp / pt), else 0 — Android and iOS (F4; iOS also hears the "will" events). */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const shown = (e: { endCoordinates?: { height?: number } } | undefined) => setHeight(Math.max(0, e?.endCoordinates?.height ?? 0));
    const subs = [Keyboard.addListener('keyboardDidShow', shown), Keyboard.addListener('keyboardDidHide', () => setHeight(0))];
    if (ios) subs.push(Keyboard.addListener('keyboardWillShow', shown), Keyboard.addListener('keyboardWillHide', () => setHeight(0)));
    return () => subs.forEach((s) => s.remove());
  }, []);
  return height;
}

/**
 * Bottom padding of a full-screen sheet with the keyboard shown. Android: its reported height is above the navigation
 * bar (RN gives ime − system bars), so the inset comes on top. iOS: its height includes the home indicator's area.
 */
export function sheetBottomPadding(insetBottom: number, keyboardHeight: number, os: string = Platform.OS): number {
  if (keyboardHeight <= 0) return insetBottom;
  return os === 'android' ? keyboardHeight + insetBottom : Math.max(keyboardHeight, insetBottom);
}
