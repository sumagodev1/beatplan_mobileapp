import { LOCK_POLICY, shouldLockOnColdStart, shouldLockOnResume, shouldOfferBiometric } from '../core/security/lockPolicy';

const on = { signedIn: true, biometricEnabled: true, biometricAvailable: true };
const T0 = 1_700_000_000_000;

describe('biometric lock policy (MB-04)', () => {
  it('keeps every value in one config object (5 min background timeout)', () => {
    expect(LOCK_POLICY.backgroundTimeoutMs).toBe(5 * 60 * 1000);
    expect(LOCK_POLICY.requireOnColdStart).toBe(true);
    expect(LOCK_POLICY.allowDeviceCredentialFallback).toBe(false);
  });

  it('locks on cold start only when signed in, enabled and available', () => {
    expect(shouldLockOnColdStart(on)).toBe(true);
    expect(shouldLockOnColdStart({ ...on, signedIn: false })).toBe(false);
    expect(shouldLockOnColdStart({ ...on, biometricEnabled: false })).toBe(false);
    // No hardware / enrolment removed: feature hidden, never locks the user out.
    expect(shouldLockOnColdStart({ ...on, biometricAvailable: false })).toBe(false);
    expect(shouldLockOnColdStart(on, { requireOnColdStart: false })).toBe(false);
  });

  it('does not lock after a short trip to the background', () => {
    expect(shouldLockOnResume(on, T0, T0 + 1_000)).toBe(false);
    expect(shouldLockOnResume(on, T0, T0 + LOCK_POLICY.backgroundTimeoutMs - 1)).toBe(false);
  });

  it('locks at exactly 5 minutes and later', () => {
    expect(shouldLockOnResume(on, T0, T0 + LOCK_POLICY.backgroundTimeoutMs)).toBe(true);
    expect(shouldLockOnResume(on, T0, T0 + 60 * 60 * 1000)).toBe(true);
  });

  it('treats a clock that went backwards as timed out (cannot be used to bypass the lock)', () => {
    expect(shouldLockOnResume(on, T0, T0 - 10_000)).toBe(true);
  });

  it('never locks when never backgrounded, disabled, signed out or unavailable', () => {
    expect(shouldLockOnResume(on, null, T0)).toBe(false);
    expect(shouldLockOnResume({ ...on, biometricEnabled: false }, T0, T0 + 10 * 60_000)).toBe(false);
    expect(shouldLockOnResume({ ...on, signedIn: false }, T0, T0 + 10 * 60_000)).toBe(false);
    expect(shouldLockOnResume({ ...on, biometricAvailable: false }, T0, T0 + 10 * 60_000)).toBe(false);
  });

  it('honours a custom timeout from the policy object', () => {
    expect(shouldLockOnResume(on, T0, T0 + 61_000, { backgroundTimeoutMs: 60_000 })).toBe(true);
    expect(shouldLockOnResume(on, T0, T0 + 59_000, { backgroundTimeoutMs: 60_000 })).toBe(false);
  });

  it('offers biometrics once, only when enrolled', () => {
    expect(shouldOfferBiometric({ biometricAvailable: true, alreadyOffered: false })).toBe(true);
    expect(shouldOfferBiometric({ biometricAvailable: true, alreadyOffered: true })).toBe(false);
    expect(shouldOfferBiometric({ biometricAvailable: false, alreadyOffered: false })).toBe(false);
    expect(shouldOfferBiometric({ biometricAvailable: true, alreadyOffered: false }, { offerAfterFirstLogin: false })).toBe(false);
  });
});
