import { useEffect } from 'react';
import { router, useSegments, type Href } from 'expo-router';
import { actions, useApp } from '../core/app';
import { needsLocationDisclosure } from '../core/authz';
import { LOCATION_NOTICE_PATH, type AppLink } from '../core/fieldwork/notifications';
import { needsTrackingConsent } from '../core/fieldwork/tracking';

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
 * What a link opens now, or `null` for nothing. The location notice is decided at this moment, not when the phone wrote
 * its notice: already on it (the start and the unlock lead there by themselves) → it is not opened a second time; agreed
 * meanwhile → Home, not the page with nothing to agree to.
 */
export function landingFor(link: AppLink, segments: readonly string[], consentMissing: boolean): { how: 'push' | 'navigate'; to: AppLink } | null {
  if (link.pathname !== LOCATION_NOTICE_PATH) return { how: 'push', to: link };
  if (`/${segments.slice(0, 2).join('/')}` === LOCATION_NOTICE_PATH) return null;
  // `from`: agreeing (or "Not now") leads back to where the person was
  return consentMissing ? { how: 'push', to: { ...link, params: { from: 'action' } } } : { how: 'navigate', to: { pathname: '/(app)/(tabs)' } };
}

/**
 * PHASE10 §5: a push link waits for the session, lock and gates (`clear`), then for the app proper, then opens once.
 * The pending link itself is checked against the person who signed in (resumePendingOpen: another person's is
 * dropped, never opened).
 */
export function usePushLanding(clear: boolean) {
  const pushNav = useApp((s) => s.pushNav);
  const segments = useSegments() as string[];
  const top = segments.slice(0, 2).join('/');
  const consentMissing = useApp((s) => needsLocationDisclosure(s.bootstrap) || needsTrackingConsent(s.trackingConfig));
  // the location notice is a sign-in step too: its own link does not wait there, it is done
  const ready = clear && (pushLandingReady(segments) || (pushNav?.pathname === LOCATION_NOTICE_PATH && `/${top}` === LOCATION_NOTICE_PATH));
  useEffect(() => {
    if (clear) void actions.resumePushOpen().catch(() => null);
  }, [clear]);
  useEffect(() => {
    if (!pushNav || !ready) return;
    actions.clearPushNav();
    const land = landingFor(pushNav, top.split('/'), consentMissing);
    if (!land) return;
    router[land.how]((land.to.params ? { pathname: land.to.pathname, params: land.to.params } : land.to.pathname) as Href);
  }, [pushNav, ready, top, consentMissing]);
}
