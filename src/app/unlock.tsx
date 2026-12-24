import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, pendingWorkTotal, useApp } from '../core/app';
import { LOCK_POLICY } from '../core/security/lockPolicy';
import { Body, Button, Screen, Title } from '../ui/components';
import { InlineError } from '../ui/authComponents';
import { biometricMethodKey } from '../ui/authFlow';
import { pendingWorkList } from '../ui/logout';
import { screenAfterUnlock } from '../ui/gateRoute';

/**
 * MB-04 biometric lock. Fallback is a fresh OTP/password sign-in; unsynced work is kept.
 * Android report 1 K7: offline the fallback does not sign out (signing in needs the internet; the session, the queue and
 * the tracking stay as they are); online it first says what signing in again interrupts (open day, unsent work).
 */
export default function Unlock() {
  const session = useApp((s) => s.session);
  const locked = useApp((s) => s.locked);
  // Android report 1 (seen once): after signing in again the locked screen was still in the stack under Home; going
  // back to it showed "Beatplan is locked" (and asked for the fingerprint) to a signed-in, unlocked person. The screen
  // only exists while the app is locked: otherwise it leaves for where the app goes now.
  if (session !== 'signedIn') return <Redirect href="/" />;
  if (!locked) return <Redirect href={screenAfterUnlock(actions.nextRoute(), false) as never} />;
  return <Locked />;
}

function Locked() {
  const { t } = useTranslation();
  const kind = useApp((s) => s.biometric.kind);
  const method = t(biometricMethodKey(kind, Platform.OS));
  const [busy, setBusy] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** Why signing in again did nothing: offline, or online but our server did not answer (round 5 (1)). */
  const [help, setHelp] = useState<'OFFLINE' | 'UNREACHABLE' | null>(null);
  /** Round 5 (1): checking whether our server answers takes up to 5 s — the button shows it is working. */
  const [checking, setChecking] = useState(false);
  const online = useApp((s) => s.online);
  const prompted = useRef(false);

  const signInAgain = useCallback(async () => {
    setChecking(true);
    try {
      const result = await actions.lockFallbackToLogin();
      if (result === 'SIGNED_OUT') router.replace('/(auth)/login');
      // round 5 (2): maintenance / forced update — the gate screen opens (root layout); nothing is signed out
      else setHelp(result === 'BLOCKED' ? null : result);
    } finally {
      setChecking(false);
    }
  }, []);

  const fallback = useCallback(async () => {
    const impact = await actions.lockFallbackImpact();
    if (!impact.online) return setHelp('OFFLINE');
    setHelp(null);
    const total = impact.work ? pendingWorkTotal(impact.work) : 0;
    // Third review of 12f7f38 (must 2): unsent work that could not be checked is said, never taken as none
    const unknown = !impact.work || !!impact.work.unknown;
    if (!impact.dayOpen && !total && !unknown) return signInAgain();
    const lines = [
      impact.dayOpen ? t('biometric.signInAgainDayOpen') : null,
      total && impact.work ? t('biometric.signInAgainWork', { list: pendingWorkList(t, impact.work) }) : null,
      unknown ? t('biometric.signInAgainUnknown') : null,
    ];
    Alert.alert(t('biometric.signInAgainTitle'), lines.filter(Boolean).join('\n\n'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('biometric.fallback'), onPress: () => void signInAgain() },
    ]);
  }, [signInAgain, t]);

  const unlock = useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await actions.unlock({ prompt: t('biometric.prompt'), cancel: t('common.cancel'), fallback: t('biometric.fallback') });
    setBusy(false);
    if (result === 'success' || result === 'unavailable') {
      // F8: back to the screen the lock replaced (a link from outside), unless a step of the sign-in comes first
      router.replace(screenAfterUnlock(actions.nextRoute()) as never);
      return;
    }
    if (result === 'fallback') return fallback();
    const n = attempts + 1;
    setAttempts(n);
    setError(result === 'lockout' || n >= LOCK_POLICY.maxPromptAttempts ? t('biometric.lockout') : result === 'cancelled' ? null : t('biometric.failed'));
  }, [attempts, fallback, t]);

  useEffect(() => {
    if (prompted.current) return;
    prompted.current = true;
    void unlock();
  }, [unlock]);

  return (
    <Screen testID="unlock-screen" scroll={false}>
      <Title>{t('biometric.lockedTitle')}</Title>
      <Body muted>{t('biometric.lockedBody', { method })}</Body>
      <InlineError message={error} />
      {help === 'OFFLINE' && !online ? <Body testID="unlock-offline">{t('biometric.signInNeedsInternet', { method })}</Body> : null}
      {help === 'UNREACHABLE' ? <Body testID="unlock-unreachable">{t('biometric.signInServerUnreachable', { method })}</Body> : null}
      <Button testID="unlock-button" title={t('biometric.unlock')} onPress={unlock} loading={busy} />
      <Button testID="unlock-fallback" title={t('biometric.signInAgain')} variant={attempts >= LOCK_POLICY.maxPromptAttempts ? 'primary' : 'ghost'} loading={checking} disabled={checking} onPress={fallback} />
    </Screen>
  );
}
