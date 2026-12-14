import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { LOCK_POLICY } from '../core/security/lockPolicy';
import { Body, Button, Screen, Title } from '../ui/components';
import { InlineError } from '../ui/authComponents';
import { biometricMethodKey } from '../ui/authFlow';

/** MB-04 biometric lock. Fallback is a fresh OTP/password sign-in; unsynced work is kept. */
export default function Unlock() {
  const { t } = useTranslation();
  const kind = useApp((s) => s.biometric.kind);
  const method = t(biometricMethodKey(kind, Platform.OS));
  const [busy, setBusy] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const prompted = useRef(false);

  const fallback = useCallback(async () => {
    await actions.lockFallbackToLogin();
    router.replace('/(auth)/login');
  }, []);

  const unlock = useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await actions.unlock({ prompt: t('biometric.prompt'), cancel: t('common.cancel'), fallback: t('biometric.fallback') });
    setBusy(false);
    if (result === 'success' || result === 'unavailable') {
      router.replace(actions.nextRoute());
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
      <Button testID="unlock-button" title={t('biometric.unlock')} onPress={unlock} loading={busy} />
      <Button testID="unlock-fallback" title={t('biometric.signInAgain')} variant={attempts >= LOCK_POLICY.maxPromptAttempts ? 'primary' : 'ghost'} onPress={fallback} />
    </Screen>
  );
}
