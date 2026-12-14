import { useState } from 'react';
import { Platform, Switch } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { LOCK_POLICY } from '../../core/security/lockPolicy';
import { Body, Button, Card, Row, Screen, Title } from '../../ui/components';
import { BrandMark, InlineError } from '../../ui/authComponents';
import { biometricMethodKey } from '../../ui/authFlow';

/** MB-04: one-time offer after the first sign-in (only shown when biometrics are enrolled). */
export default function BiometricSetup() {
  const { t } = useTranslation();
  const kind = useApp((s) => s.biometric.kind);
  const method = t(biometricMethodKey(kind, Platform.OS));
  const minutes = Math.round(LOCK_POLICY.backgroundTimeoutMs / 60000);
  const [on, setOn] = useState<boolean>(LOCK_POLICY.defaultOnWhenEnrolled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels = { prompt: t('biometric.prompt'), cancel: t('common.cancel'), fallback: t('biometric.notNow') };

  async function finish(enable: boolean) {
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      const result = await actions.completeBiometricOffer(enable, labels);
      ok = !enable || result === 'success';
    } catch {
      ok = !enable;
    } finally {
      setBusy(false);
    }
    if (!ok) {
      // Not turned on (cancelled / failed / lockout): stay here so the user can try again or choose "Not now".
      setError(t('biometric.enableFailed'));
      return;
    }
    router.replace(actions.nextRoute());
  }

  return (
    <Screen testID="biometric-setup-screen">
      <BrandMark />
      <Title>{t('biometric.offerTitle', { method })}</Title>
      <Body muted>{t('biometric.offerBody', { method, minutes })}</Body>
      <Card>
        <Row>
          <Body style={{ flex: 1 }}>{t('biometric.useMethod', { method })}</Body>
          <Switch testID="biometric-offer-switch" value={on} onValueChange={setOn} accessibilityLabel={t('biometric.useMethod', { method })} />
        </Row>
      </Card>
      <InlineError testID="biometric-error" message={error} onRetry={error && on ? () => finish(true) : null} />
      <Button testID="biometric-continue" title={t('common.continue')} onPress={() => finish(on)} loading={busy} />
      <Button testID="biometric-not-now" title={t('biometric.notNow')} variant="ghost" onPress={() => finish(false)} disabled={busy} />
    </Screen>
  );
}
