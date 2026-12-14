import { router } from 'expo-router';
import { actions, PreviousUserDataError, useApp } from '../core/app';
import { isAccountStateError } from '../core/api/errorText';

/**
 * Shared handling for errors on the sign-in screens.
 * Account / device / channel states go to the full state screen (/account-state); everything
 * else stays inline. Returns true when the error was routed to a state screen.
 */
export function routeAuthError(e: unknown): boolean {
  if (e instanceof PreviousUserDataError) {
    // M9: another user's unsynced work is on this phone — the user decides before anything is wiped.
    router.replace('/(auth)/previous-user-data');
    return true;
  }
  if (isAccountStateError(e)) {
    // DEVICE_REVOKED already raised its notice (and wiped) in the API interceptor.
    if (e.code !== 'DEVICE_REVOKED') actions.showAuthNotice({ code: e.code, details: (e.details as Record<string, unknown>) ?? undefined });
    router.replace('/account-state');
    return true;
  }
  if (useApp.getState().authNotice?.code === 'SIGN_IN_INCOMPLETE') {
    router.replace('/account-state');
    return true;
  }
  return false;
}

/** After tokens + device + bootstrap: profile confirmation → biometric offer → home. */
export function goAfterSignIn() {
  router.replace(actions.nextRoute());
}

/** "Face ID" / "fingerprint" … in the user's language. */
export function biometricMethodKey(kind: string, os: string): string {
  if (kind === 'face') return os === 'ios' ? 'biometric.method.faceIos' : 'biometric.method.face';
  if (kind === 'fingerprint' || kind === 'iris') return `biometric.method.${kind}`;
  return 'biometric.method.generic';
}
