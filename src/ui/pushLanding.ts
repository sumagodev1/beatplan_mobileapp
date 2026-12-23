import { useEffect } from 'react';
import { router, useSegments, type Href } from 'expo-router';
import { actions, useApp } from '../core/app';

/** Screens the sign-in flow passes through before the app proper (each ends with a replace to the next one). */
const SIGN_IN_STEPS: ReadonlySet<string> = new Set(['profile-confirm', 'location-disclosure', 'biometric-setup']);

/**
 * Sim run 2 H4: where a push link may open — inside the app, past the sign-in steps. Opened earlier (on the sign-in
 * screen, or while index / a step still redirects), the step's own `replace` to Home threw the link away (2 of 2 after
 * a signed-out tap, 1 of 5 cold starts).
 */
export function pushLandingReady(segments: readonly string[]): boolean {
  return segments[0] === '(app)' && !SIGN_IN_STEPS.has(segments[1] ?? '');
}

/**
 * PHASE10 §5: a push link waits for the session, lock and gates (`clear`), then for the app proper, then opens once.
 * The pending link itself is checked against the person who signed in (resumePendingOpen: another person's is
 * dropped, never opened).
 */
export function usePushLanding(clear: boolean) {
  const pushNav = useApp((s) => s.pushNav);
  const segments = useSegments() as string[];
  const ready = clear && pushLandingReady(segments);
  useEffect(() => {
    if (clear) void actions.resumePushOpen().catch(() => null);
  }, [clear]);
  useEffect(() => {
    if (!pushNav || !ready) return;
    actions.clearPushNav();
    router.push((pushNav.params ? { pathname: pushNav.pathname, params: pushNav.params } : pushNav.pathname) as Href);
  }, [pushNav, ready]);
}
