import { requireOptionalNativeModule } from 'expo';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';
import { LOCK_POLICY } from './lockPolicy';

export type BiometricKind = 'face' | 'fingerprint' | 'iris' | 'generic';
/** Is a fingerprint or face set up on the phone? NONE only when that is certain; UNKNOWN: no answer, or the sensor cannot be used now. */
export type Enrolment = 'SOME' | 'NONE' | 'UNKNOWN';
/** `available`: can be used right now. */
export type BiometricCapability = { available: boolean; kind: BiometricKind; enrolment?: Enrolment };
/** `noPasscode` (iPhone only): the phone has no code, without which Face ID and Touch ID do not work. */
export type BiometricResult = 'success' | 'cancelled' | 'fallback' | 'lockout' | 'unavailable' | 'noPasscode' | 'failed';

/** Thin wrapper over expo-local-authentication so the rest of the app (and tests) never touch the module. */
export async function getBiometricCapability(): Promise<BiometricCapability> {
  if (Platform.OS === 'web') return { available: false, kind: 'generic', enrolment: 'UNKNOWN' };
  let enrolment: Enrolment = 'UNKNOWN';
  try {
    const [hardware, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()]);
    enrolment = enrolled ? 'SOME' : await surelyNone(hardware);
    return { available: hardware && enrolled, kind: await kindOf(), enrolment };
  } catch {
    return { available: false, kind: 'generic', enrolment };
  }
}

async function kindOf(): Promise<BiometricKind> {
  const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
  // Android lists what the phone could do, not what was set up: with more than one the name stays general.
  if (Platform.OS === 'android' && new Set(types).size > 1) return 'generic';
  if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return 'face';
  if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return 'fingerprint';
  return types.includes(LocalAuthentication.AuthenticationType.IRIS) ? 'iris' : 'generic';
}

/**
 * "Not enrolled" of expo-local-authentication 58.0.3 can also mean that the sensor cannot be used now.
 * iPhone: `hardware` is false then (not available, also when Face ID was refused for this app in the settings), so with
 * it nothing is set up; the phone must also say that it has a code and nothing more than that. Android: only our own module gets the system's exact answer.
 */
async function surelyNone(hardware: boolean): Promise<Enrolment> {
  if (Platform.OS === 'ios') {
    // asked again: the two answers before may stem from different moments
    if (!hardware || (await LocalAuthentication.isEnrolledAsync()) || !(await LocalAuthentication.hasHardwareAsync())) return 'UNKNOWN';
    return (await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.SECRET ? 'NONE' : 'UNKNOWN';
  }
  // a build from before this has no such function
  const native = requireOptionalNativeModule<{ enrolment?(): Promise<string> }>('RecentsCover');
  return (await native?.enrolment?.().catch(() => 'UNKNOWN')) === 'NONE' ? 'NONE' : 'UNKNOWN';
}

let asked = 0;
let unanswered = false;
/** The question that is still open is not wanted any more: its answer counts as none. */
export async function takeBackQuestion(): Promise<void> {
  if (!unanswered) return;
  asked++;
  if (Platform.OS === 'android') await LocalAuthentication.cancelAuthenticate().catch(() => undefined);
}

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
      // no word of its own that nothing is set up: the caller asks for the enrolment (P11-M134)
      case 'not_enrolled':
      case 'not_available':
        return 'unavailable';
      case 'passcode_not_set':
        return 'noPasscode';
      default:
        return 'failed';
    }
  } catch {
    return mine === asked ? 'failed' : 'cancelled';
  } finally {
    if (mine === asked) unanswered = false;
  }
}
