/**
 * Biometric app-lock policy (MB-04). ALL lock timing / behaviour values live here — nowhere else.
 * Contract §5: offered after first login, on by default when hardware is enrolled,
 * required on cold start and after 5 min in background, fallback = OTP/password re-login.
 */
export type LockPolicy = {
  backgroundTimeoutMs: number;
  requireOnColdStart: boolean;
  offerAfterFirstLogin: boolean;
  defaultOnWhenEnrolled: boolean;
  maxPromptAttempts: number;
  allowDeviceCredentialFallback: boolean;
  lockoutWaitMs: number;
  askAgainAfterMs: number;
  answerGraceMs: number;
  promptSettleMs: number;
  noneAgainAfterMs: number;
};

export const LOCK_POLICY: Readonly<LockPolicy> = {
  /** Lock when the app was in the background at least this long. */
  backgroundTimeoutMs: 5 * 60 * 1000,
  /** Lock on every cold start while a session exists. */
  requireOnColdStart: true,
  /** Show the one-time "use biometrics?" offer after the first successful login. */
  offerAfterFirstLogin: true,
  /** Pre-select "on" in the offer when biometrics are enrolled. */
  defaultOnWhenEnrolled: true,
  /** Failed prompts before the screen says what else helps (cancelled ones do not count). */
  maxPromptAttempts: 3,
  /** System passcode is NOT a fallback; the fallback is re-login (contract §5). */
  allowDeviceCredentialFallback: false,
  /** Android refuses the sensor for 30 s after 5 failed tries (BiometricPrompt ERROR_LOCKOUT); iOS names no time. */
  lockoutWaitMs: 30_000,
  /** A question without an answer: from then on "Unlock" asks a new one. It never unlocks. */
  askAgainAfterMs: 1_500,
  /** Android, our window has the focus again (no question lies over it): that long its answer may still be on the way. */
  answerGraceMs: 1_000,
  /** Android shows no new question while the one just taken back is still closing. */
  promptSettleMs: 300,
  /** Android: "no fingerprint or face set up" counts only when it is said again at least that much later. */
  noneAgainAfterMs: 3_000,
};

export type LockInputs = {
  signedIn: boolean;
  /**
   * Whether the sensor can be used right now does not count: a sensor that is not available must not open the app
   * (P11-M134). When the phone surely has no fingerprint or face any more, the lock is switched off (core/app.ts).
   */
  biometricEnabled: boolean;
};

export function lockApplies(i: LockInputs) {
  return i.signedIn && i.biometricEnabled;
}

export function shouldLockOnColdStart(i: LockInputs, policy: Pick<LockPolicy, 'requireOnColdStart'> = LOCK_POLICY): boolean {
  return lockApplies(i) && policy.requireOnColdStart;
}

/** `backgroundedAt` = when the app went to background (null if it never did). */
export function shouldLockOnResume(
  i: LockInputs,
  backgroundedAt: number | null,
  now: number,
  policy: Pick<LockPolicy, 'backgroundTimeoutMs'> = LOCK_POLICY,
): boolean {
  if (!lockApplies(i) || backgroundedAt === null) return false;
  // A clock going backwards (user changed time) must not unlock — treat as timed out.
  const elapsed = now - backgroundedAt;
  return elapsed < 0 || elapsed >= policy.backgroundTimeoutMs;
}

export function shouldOfferBiometric(
  s: { biometricAvailable: boolean; alreadyOffered: boolean },
  policy: Pick<LockPolicy, 'offerAfterFirstLogin'> = LOCK_POLICY,
): boolean {
  return policy.offerAfterFirstLogin && s.biometricAvailable && !s.alreadyOffered;
}
