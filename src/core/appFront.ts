/**
 * Phase 11 (owner's phone, MIUI ended the app for its CPU use with the screen off): is the app in front?
 * The tracking service keeps JavaScript alive behind the screen, so a timer has to ask before it works.
 * 'inactive' (iPhone: control centre, a call) still counts as in front; only 'background' does not.
 */
import { AppState } from 'react-native';

let seen: string | null = null;
/** Called by the app's one AppState listener (core/app.ts); null: not told yet, ask the system. */
export function noteAppState(state: string | null): void {
  seen = state;
}
export function inFront(): boolean {
  return (seen ?? AppState.currentState) !== 'background';
}
