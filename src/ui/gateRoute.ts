/**
 * Global redirects, decided from the app state and the screen on top (segments[0]; undefined = the splash "/").
 * They can arrive at ANY time (launch, foreground, API error, sync), in this order: force update / maintenance →
 * storage that cannot be read → account / device state → biometric lock → signed out.
 */
import { gateBlocks, type GateDecision } from '../core/version/versionPolicy';

export type GateRouteState = {
  gate: GateDecision | null;
  session: 'unknown' | 'signedIn' | 'signedOut';
  locked: boolean;
  notice: unknown;
  storageUnavailable: boolean;
};

export function gateRedirect(s: GateRouteState, top: string | undefined): string | null {
  if (s.gate?.kind === 'FORCE_UPDATE' && top !== 'update-required') return '/update-required';
  if (s.gate?.kind === 'MAINTENANCE' && top !== 'maintenance') return '/maintenance';
  // Review of e7b22d3 (1): the stored session could not be read — whatever was opened (a link into the app, the lock,
  // the sign-in screens, the account state, the language or developer screens …) goes to the splash, which says so
  // and offers to try again. Nothing behind it is shown and nothing can sign anybody in or out meanwhile.
  if (s.storageUnavailable && top !== undefined && top !== 'update-required' && top !== 'maintenance') return '/';
  if (s.notice && top !== 'account-state' && top !== undefined) return '/account-state';
  if (s.session === 'signedIn' && s.locked && top !== 'unlock' && top !== undefined) return '/unlock';
  if (s.session === 'signedOut' && (top === '(app)' || top === 'unlock')) return '/(auth)/org-code';
  // Simulator M2: the block was lifted (foreground re-check, retry): leave the gate screen.
  if (!gateBlocks(s.gate) && (top === 'update-required' || top === 'maintenance')) return '/';
  return null;
}

/** PHASE10 §5: a push link may open only with a session that is known, unlocked and not blocked. */
export function pushClear(s: GateRouteState & { needsProfileConfirm: boolean }): boolean {
  return s.session === 'signedIn' && !s.storageUnavailable && !s.locked && !gateBlocks(s.gate) && !s.notice && !s.needsProfileConfirm;
}
