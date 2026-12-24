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
  /** F9: an organization is remembered — signing in again from the lock screen goes straight to its sign-in. */
  orgKnown?: boolean;
};

export function gateRedirect(s: GateRouteState, top: string | undefined): string | null {
  if (s.gate?.kind === 'FORCE_UPDATE' && top !== 'update-required') return '/update-required';
  if (s.gate?.kind === 'MAINTENANCE' && top !== 'maintenance') return '/maintenance';
  // Review of 5f6e767 (1): while the gate blocks, no other rule applies (with the app lock on, maintenance and the
  // lock screen sent the person back and forth for ever).
  if (gateBlocks(s.gate)) return null;
  // Review of e7b22d3 (1): the stored session could not be read — whatever was opened (the lock, the sign-in screens,
  // the account state, the language or developer screens …) goes to the splash, which says so and offers to try
  // again. Nothing behind it is shown and nothing can sign anybody in or out meanwhile. A link into the app stays: the
  // app layout shows the same message itself (review of 5f6e767, 2: "/" and "/(app)/(tabs)" are the same path, so a
  // redirect from there never ended).
  if (s.storageUnavailable && top !== undefined && top !== '(app)') return '/';
  // Review of 5f6e767 (1): the same for an account notice and the lock — the notice first, and on its screen nothing
  // else (they sent the person back and forth before).
  if (s.notice) return top !== 'account-state' && top !== undefined ? '/account-state' : null;
  if (s.session === 'signedIn' && s.locked && top !== 'unlock' && top !== undefined) return '/unlock';
  if (s.session === 'signedOut' && top === 'unlock' && s.orgKnown) return '/(auth)/login';
  if (s.session === 'signedOut' && (top === '(app)' || top === 'unlock')) return '/(auth)/org-code';
  // Simulator M2: the block was lifted (foreground re-check, retry): leave the gate screen.
  if (!gateBlocks(s.gate) && (top === 'update-required' || top === 'maintenance')) return '/';
  return null;
}

/** PHASE10 §5: a push link may open only with a session that is known, unlocked and not blocked. */
export function pushClear(s: GateRouteState & { needsProfileConfirm: boolean }): boolean {
  return s.session === 'signedIn' && !s.storageUnavailable && !s.locked && !gateBlocks(s.gate) && !s.notice && !s.needsProfileConfirm;
}

/**
 * Simulator report 1, F5: the content stays covered while it is in the background with the app lock on, and while a
 * redirect to the lock screen is pending (the screen behind would show for a moment otherwise).
 */
export function coverContent(s: GateRouteState & { covered: boolean }, top: string | undefined): boolean {
  if (top === 'unlock') return false;
  return s.covered || gateRedirect(s, top) === '/unlock';
}

/**
 * F8: the screen inside the app that the lock replaced (a link opened from outside, or where the person was), opened
 * again after the unlock instead of Home. Kept for this run only; the app's root ("/", which the stack shows while it
 * leaves for the lock) never replaces it; it goes with the unlock and with the session.
 */
let lockedAt: string | null = null;
export function rememberLockedScreen(path: string | null) {
  if (path && path !== '/' && path !== '/unlock') lockedAt = path;
}
export function forgetLockedScreen() {
  lockedAt = null;
}
export function screenAfterUnlock(next: string, consume = true): string {
  const at = lockedAt;
  if (consume) lockedAt = null;
  return at && next === '/(app)/(tabs)' ? at : next;
}
