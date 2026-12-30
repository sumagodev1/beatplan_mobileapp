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

export async function authenticateBiometric(labels: { prompt: string; cancel: string; fallback: string }): Promise<BiometricResult> {
  try {
    const r = await LocalAuthentication.authenticateAsync({
      promptMessage: labels.prompt,
      cancelLabel: labels.cancel,
      fallbackLabel: labels.fallback,
      disableDeviceFallback: !LOCK_POLICY.allowDeviceCredentialFallback,
    });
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
    return 'failed';
  }
}
