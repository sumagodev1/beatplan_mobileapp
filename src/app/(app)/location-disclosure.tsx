import { useState } from 'react';
import { View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../core/app';
import { Body, Button, Card, IconChip, Row, Screen, Title } from '../../ui/components';
import { InlineError } from '../../ui/authComponents';
import { useErrorText } from '../../ui/hooks';
import { spacing } from '../../ui/theme';

/**
 * Prominent location disclosure (PHASE4_CONTRACT §7; Google Play "prominent disclosure" / App Store purpose text).
 * Shown after sign-in while the bootstrap says mustAcceptLocationDisclosure, and before any field action. "Not now"
 * keeps the app usable for viewing and syncing work already saved on this phone; field actions ask again.
 * The OS location permission prompt is a separate, later step (on the first action that needs a fix).
 */
export default function LocationDisclosure() {
  const { t } = useTranslation();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const online = useApp((s) => s.online);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorText = useErrorText();
  const fromAction = from === 'action';

  const leave = () => {
    if (fromAction && router.canGoBack()) router.back();
    else router.replace(actions.nextRoute());
  };

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      await actions.acceptLocationDisclosure();
      leave();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function notNow() {
    actions.deferLocationDisclosure();
    leave();
  }

  const points = [
    { key: 'use', icon: 'location' as const },
    { key: 'background', icon: 'clock' as const },
    { key: 'sharing', icon: 'shield' as const },
    { key: 'choice', icon: 'info' as const },
  ];

  return (
    <Screen
      testID="location-disclosure-screen"
      footer={
        <View style={{ gap: spacing.sm }}>
          <Button testID="disclosure-accept" title={t('disclosure.accept')} onPress={accept} loading={busy} />
          <Button testID="disclosure-not-now" title={t('disclosure.notNow')} variant="ghost" onPress={notNow} disabled={busy} />
        </View>
      }
    >
      <IconChip name="location" size={64} />
      <Title>{t('disclosure.title')}</Title>
      <Body>{t('disclosure.intro')}</Body>
      <Card>
        {points.map((p) => (
          <Row key={p.key} style={{ alignItems: 'flex-start', gap: spacing.md }}>
            <IconChip name={p.icon} size={36} />
            <View style={{ flex: 1 }}>
              <Body testID={`disclosure-${p.key}`}>{t(`disclosure.${p.key}`)}</Body>
            </View>
          </Row>
        ))}
      </Card>
      {!online ? <Body muted testID="disclosure-offline-note">{t('disclosure.offlineNote')}</Body> : null}
      <InlineError message={error} />
    </Screen>
  );
}
