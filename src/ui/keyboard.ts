/**
 * Android report 1, K1: the keyboard covered fields and buttons (New Outlet: Save completely hidden; sign-in about
 * 60 px; the task comment sheet). The cause: Android draws edge-to-edge (Expo SDK 58), so `adjustResize` no longer
 * shrinks the window and only KeyboardAvoidingView moves anything — and RN's KeyboardAvoidingView compares its frame
 * from onLayout (relative to its PARENT) with the keyboard's top in WINDOW coordinates. Everything above the parent (the
 * status bar, the dark header) was left out, exactly the part that stayed covered. iOS is not changed by any of this.
 *  - Screen: the window position of the view around it is measured and given as keyboardVerticalOffset.
 *  - Full-screen sheets (a Modal: its own window, no KeyboardAvoidingView): the keyboard's height as bottom padding.
 */
import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/** The window position (top) of a view, for keyboardVerticalOffset (a seam for tests: Jest has no layout). */
export function measureWindowY(view: { measureInWindow?: (cb: (x: number, y: number) => void) => void } | null, done: (y: number) => void): void {
  view?.measureInWindow?.((_x, y) => {
    if (Number.isFinite(y)) done(Math.max(0, Math.round(y)));
  });
}

/** Android: the keyboard's height while it is shown (dp), else 0. Always 0 on iOS (nothing changes there). */
export function useAndroidKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', (e) => setHeight(Math.max(0, e?.endCoordinates?.height ?? 0)));
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

/**
 * Bottom padding of a full-screen sheet: the navigation bar's inset, and with the keyboard shown also the keyboard (its
 * reported height is above the navigation bar: RN gives ime − system bars).
 */
export function sheetBottomPadding(insetBottom: number, keyboardHeight: number): number {
  return keyboardHeight > 0 ? keyboardHeight + insetBottom : insetBottom;
}
