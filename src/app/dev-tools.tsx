import { Redirect, router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { env } from '../config/env';
import { Button, Screen, Title } from '../ui/components';
import { DevToolsPanel } from '../ui/DevToolsPanel';
import { DevDevicePanel } from '../ui/DevDevicePanel';

/** Mock-only: lets a developer set auth/device states before signing in. Redirects away against the live API. */
export default function DevTools() {
  const { t } = useTranslation();
  if (env.apiMode !== 'mock') return <Redirect href="/" />;
  return (
    <Screen testID="dev-tools-screen">
      <Title>{t('profile.openDevTools')}</Title>
      <DevDevicePanel />
      <DevToolsPanel />
      <Button testID="dev-tools-back" title={t('common.back')} variant="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
