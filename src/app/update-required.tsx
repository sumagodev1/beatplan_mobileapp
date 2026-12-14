import { router } from 'expo-router';
import { Linking, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { unsyncedTotal } from '../core/sync/types';
import { env } from '../config/env';
import { Body, Button, Card, Screen, Title } from '../ui/components';

const FALLBACK_STORE = Platform.select({
  ios: 'https://apps.apple.com/app/id0000000000',
  default: 'market://details?id=com.sumago.beatplan',
});

/** Hard block. No back navigation, no dismiss. Unsynced data stays safe in the encrypted DB. */
export default function UpdateRequired() {
  const { t } = useTranslation();
  const gate = useApp((s) => s.gate);
  const pending = useApp((s) => unsyncedTotal(s.counts));
  const info = gate?.kind === 'FORCE_UPDATE' ? gate : null;
  const body =
    info?.reason === 'BLOCKED_BUILD'
      ? t('gate.blockedBody')
      : info?.latestVersionName
        ? t('gate.forceBody', { version: info.latestVersionName })
        : t('gate.forceBodyNoVersion');
  return (
    <Screen testID="force-update-screen">
      <Title>{t('gate.forceTitle')}</Title>
      <Body>{body}</Body>
      {pending > 0 ? (
        <Card>
          <Body>{t('gate.pendingWarning', { count: pending })}</Body>
        </Card>
      ) : null}
      <Button testID="update-now" title={t('gate.updateNow')} onPress={() => Linking.openURL(info?.storeUrl || FALLBACK_STORE!)} />
      <Body muted>{t('gate.currentBuild', { version: env.appVersion, build: env.buildNumber })}</Body>
      {env.apiMode === 'mock' ? (
        // Dev-only escape hatch for the mock server; never rendered against the live backend.
        <Button
          testID="dev-reset-policy"
          variant="ghost"
          title={t('profile.resetPolicy')}
          onPress={async () => {
            const d = await actions.setMockPolicy(null);
            if (d.kind !== 'FORCE_UPDATE') router.replace('/');
          }}
        />
      ) : null}
    </Screen>
  );
}
