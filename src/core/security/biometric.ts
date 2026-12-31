import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';
import { LOCK_POLICY } from './lockPolicy';

export type BiometricKind = 'face' | 'fingerprint' | 'iris' | 'generic';
export type BiometricCapability = { available: boolean; kind: BiometricKind };
export type BiometricResult = 'success' | 'cancelled' | 'fallback' | 'lockout' | 'unavailable' | 'failed';

/** Thin wrapper over expo-local-authentication so the rest of the app (and tests) never touch the module. */
export async function getBiometricCapability(): Promise<BiometricCapability> {
  if (Platform.OS === 'web') return { available: false, kind: 'generic' };
  try {
    const [hardware, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
    if (!hardware || !enrolled) return { available: false, kind: 'generic' };
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    // Android lists what the phone could do, not what was set up: with more than one the name stays general.
    if (Platform.OS === 'android' && new Set(types).size > 1) return { available: true, kind: 'generic' };
    const kind: BiometricKind = types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)
      ? 'face'
      : types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)
        ? 'fingerprint'
        : types.includes(LocalAuthentication.AuthenticationType.IRIS)
          ? 'iris'
          : 'generic';
    return { available: true, kind };
  } catch {
    return { available: false, kind: 'generic' };
  }
}

let asked = 0;
let unanswered = false;

/**
 * P11-M131. Android drops a question that comes while the app is being hidden, without an answer; expo-local-authentication
 * then counts as busy and refuses every later one. So a new question first takes the old one back, and only the newest
 * counts: an answer to an earlier one that arrives late is none. (iPhone: each question is on its own and always answered.)
 */
export async function authenticateBiometric(labels: { prompt: string; cancel: string; fallback: string }): Promise<BiometricResult> {
  const mine = ++asked;
  const before = unanswered;
  unanswered = true;
  try {
    if (Platform.OS === 'android') {
      await LocalAuthentication.cancelAuthenticate().catch(() => undefined);
      if (before) await new Promise((r) => setTimeout(r, LOCK_POLICY.promptSettleMs));
      if (mine !== asked) return 'cancelled';
    }
    const r = await LocalAuthentication.authenticateAsync({
      promptMessage: labels.prompt,
      cancelLabel: labels.cancel,
      fallbackLabel: labels.fallback,
      disableDeviceFallback: !LOCK_POLICY.allowDeviceCredentialFallback,
    });
    if (mine !== asked) return 'cancelled';
    if (r.success) return 'success';
    switch (r.error) {
      case 'user_cancel':
      case 'system_cancel':
      case 'app_cancel':
        return 'cancelled';
      case 'user_fallback':
        return 'fallback';
      case 'lockout':
        return 'lockout';
      case 'not_enrolled':
      case 'not_available':
      case 'passcode_not_set':
        return 'unavailable';
      default:
        return 'failed';
    }
  } catch {
    return mine === asked ? 'failed' : 'cancelled';
  } finally {
    if (mine === asked) unanswered = false;
  }
}
