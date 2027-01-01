import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { Redirect, router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, pendingWorkTotal, useApp } from '../core/app';
import { inFront, noteFocus, reallyInFront } from '../core/appFront';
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
 * Phase 11: after too many tries the sensor is refused for a while (Android), or until the phone itself was unlocked
 * with its PIN, pattern or password (iPhone; Android after repeated lockouts). The screen says that; signing in again
 * stays the last way. A phone without such a PIN has no fingerprint or face either, so this lock does not apply there.
 * P11-M131: Android drops a question that comes while the app is being hidden and never answers it. So the screen asks by
 * itself only while the app is really in front, asks anew when it comes back to a question without an answer, and such a
 * question does not hold the button. Only an answer unlocks, never the time.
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
  const [blocked, setBlocked] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const wait = Math.max(0, Math.ceil((waitUntil - now) / 1000));
  const online = useApp((s) => s.online);
  /** The screen still owes its first question (the app was not really in front yet). */
  const due = useRef(true);
  /** The newest question: still without an answer? And `held`: asked just now, another tap is the same one. */
  const question = useRef({ open: false, held: false });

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
    // two quick taps are one: the second question would take the first one away
    if (question.current.held) return;
    due.current = false;
    const mine = { open: true, held: true };
    question.current = mine;
    setBusy(true);
    setError(null);
    const buttonBack = setTimeout(() => {
      mine.held = false;
      if (question.current === mine) setBusy(false);
    }, LOCK_POLICY.askAgainAfterMs);
    const result = await actions.unlock({ prompt: t('biometric.prompt'), cancel: t('common.cancel'), fallback: t('biometric.fallback') });
    clearTimeout(buttonBack);
    mine.open = mine.held = false;
    if (question.current !== mine) return; // a newer question is there
    setBusy(false);
    if (result === 'success' || result === 'off') {
      // F8: back to the screen the lock replaced (a link from outside), unless a step of the sign-in comes first
      router.replace(screenAfterUnlock(actions.nextRoute()) as never);
      return;
    }
    if (result === 'fallback') return fallback();
    if (result === 'lockout') {
      setBlocked(true);
      if (Platform.OS === 'android') {
        setNow(Date.now());
        setWaitUntil(Date.now() + LOCK_POLICY.lockoutWaitMs);
      }
      return setError(t('biometric.lockout'));
    }
    if (result === 'cancelled') return;
    if (result === 'noPasscode') return setError(t('biometric.noPasscode'));
    if (result === 'unavailable') return setError(t(Platform.OS === 'ios' && kind !== 'fingerprint' ? 'biometric.faceIdRefused' : 'biometric.notNowAvailable'));
    const n = attempts + 1;
    setAttempts(n);
    if (n >= LOCK_POLICY.maxPromptAttempts) setBlocked(true);
    setError(t('biometric.failed'));
  }, [attempts, fallback, kind, t]);

  useEffect(() => {
    if (!waitUntil) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= waitUntil) setWaitUntil(0);
    }, 1000);
    // back from the background: the phone was unlocked with its PIN meanwhile, or the time is over — try at once
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background') setWaitUntil(0);
    });
    return () => {
      clearInterval(timer);
      sub?.remove?.();
    };
  }, [waitUntil]);

  useEffect(() => {
    let grace: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (due.current) return void unlock();
      const q = question.current;
      if (Platform.OS !== 'android' || !q.open) return;
      // our window has the focus: no question lies over it. Its answer may be on the way; if none comes, it was dropped.
      clearTimeout(grace);
      grace = setTimeout(() => {
        if (question.current !== q || !q.open || !reallyInFront()) return;
        q.held = false;
        void unlock();
      }, LOCK_POLICY.answerGraceMs);
    };
    if (!inFront()) noteFocus(false); // started behind the screen: the focus comes with the app
    if (reallyInFront()) look();
    const subs = [
      AppState.addEventListener('change', (st) => {
        if (st === 'active') setTimeout(() => reallyInFront() && look(), 0); // the app notes the new state first
      }),
      AppState.addEventListener('focus', () => {
        noteFocus(true);
        if (reallyInFront()) look();
      }),
    ];
    return () => {
      clearTimeout(grace);
      subs.forEach((s) => s?.remove?.());
    };
  }, [unlock]);

  return (
    <Screen testID="unlock-screen" scroll={false}>
      <Title>{t('biometric.lockedTitle')}</Title>
      <Body muted>{t('biometric.lockedBody', { method })}</Body>
      <InlineError message={error} />
      {blocked ? <Body testID="unlock-lockout-help">{t('biometric.lockoutHelp')}</Body> : null}
      {help === 'OFFLINE' && !online ? <Body testID="unlock-offline">{t('biometric.signInNeedsInternet', { method })}</Body> : null}
      {help === 'UNREACHABLE' ? <Body testID="unlock-unreachable">{t('biometric.signInServerUnreachable', { method })}</Body> : null}
      <Button testID="unlock-button" title={wait ? t('biometric.tryAgainIn', { seconds: wait }) : t('biometric.unlock')} onPress={unlock} loading={busy} disabled={wait > 0} />
      <Button testID="unlock-fallback" title={t('biometric.signInAgain')} variant="ghost" loading={checking} disabled={checking} onPress={fallback} />
    </Screen>
  );
}
