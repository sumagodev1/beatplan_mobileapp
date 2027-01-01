/**
 * Phase 11 (owner's phone, MIUI ended the app for its CPU use with the screen off): is the app in front?
 * The tracking service keeps JavaScript alive behind the screen, so a timer has to ask before it works.
 * 'inactive' (iPhone: control centre, a call) still counts as in front; only 'background' does not.
 */
import { AppState, Platform } from 'react-native';

let seen: string | null = null;
/** Called by the app's one AppState listener (core/app.ts); null: not told yet, ask the system. */
export function noteAppState(state: string | null): void {
  seen = state;
  if (state === 'background') noteFocus(false);
}
export function inFront(): boolean {
  return (seen ?? AppState.currentState) !== 'background';
}

/** Android: does our own window have the focus? A system question, the recent apps or the notifications take it. The iPhone does not tell. */
let focused = true;
export function noteFocus(has: boolean): void {
  focused = has || Platform.OS !== 'android';
}
/** In front with nothing over it; only then a question of the system (fingerprint, face) is sure to be shown. */
export function reallyInFront(): boolean {
  return inFront() && AppState.currentState !== 'inactive' && focused;
}
