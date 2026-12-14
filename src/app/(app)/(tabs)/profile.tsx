import { useState } from 'react';
import { Alert, Switch, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../../../core/app';
import { env } from '../../../config/env';
import { Body, Button, Card, Row, Screen, Title } from '../../../ui/components';

export default function Profile() {
  const { t, i18n } = useTranslation();
  const { bootstrap: boot, orgCode, counts, devOffline } = useApp();
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);
  const unsynced = counts.pending + counts.failed + counts.conflicts;

  function logout() {
    if (unsynced > 0) {
      Alert.alert(t('profile.logout'), t('profile.logoutPending', { count: unsynced }), [
        { text: t('sync.syncNow'), onPress: () => actions.syncNow(true) },
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logoutAnyway'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    } else {
      Alert.alert(t('profile.logout'), t('profile.logoutConfirm'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('profile.logout'), style: 'destructive', onPress: () => actions.logout(true) },
      ]);
    }
  }

  return (
    <Screen testID="profile-screen">
      <Title>{t('profile.title')}</Title>
      <Card>
        <Body style={{ fontWeight: '700' }}>{boot?.user.name}</Body>
        <Body muted>{t('profile.employeeCode')}: {boot?.user.employeeCode}</Body>
        <Body muted>{t('profile.organization')}: {boot?.tenant.name} ({orgCode})</Body>
      </Card>
      <Card onPress={() => router.push('/language')} testID="profile-language" accessibilityLabel={t('profile.language')}>
        <Body style={{ fontWeight: '700' }}>{t('profile.language')}</Body>
        <Body muted>{t(`language.${i18n.language}`)}</Body>
      </Card>
      <Card>
        <Body testID="app-version">{t('profile.appVersion')}: {env.appVersion}</Body>
        <Body testID="app-build">{t('profile.build')}: {env.buildNumber} · {env.platform} · {env.appEnv}</Body>
        <Button
          testID="check-updates"
          title={t('profile.checkUpdates')}
          variant="secondary"
          loading={checking}
          onPress={async () => {
            setChecking(true);
            const d = await actions.checkGate().finally(() => setChecking(false));
            setCheckMsg(d.kind === 'OK' ? t('profile.upToDate') : null);
          }}
        />
        {checkMsg ? <Body muted>{checkMsg}</Body> : null}
      </Card>

      {env.apiMode === 'mock' ? (
        <Card testID="dev-tools">
          <Body style={{ fontWeight: '700' }}>{t('profile.devTools')}</Body>
          <Row>
            <Body style={{ flex: 1 }}>{t('profile.simulateOffline')}</Body>
            <Switch testID="toggle-offline" value={devOffline} onValueChange={(v) => actions.setDevOffline(v)} accessibilityLabel={t('profile.simulateOffline')} />
          </Row>
          <View style={{ gap: 8 }}>
            <Button testID="sim-force-update" variant="secondary" title={t('profile.simulateForceUpdate')} onPress={() => actions.setMockPolicy({ minimumSupportedBuild: env.buildNumber + 1, latestBuild: env.buildNumber + 1 })} />
            <Button testID="sim-recommended" variant="secondary" title={t('profile.simulateRecommended')} onPress={() => actions.setMockPolicy({ latestBuild: env.buildNumber + 1 })} />
            <Button testID="sim-maintenance" variant="secondary" title={t('profile.simulateMaintenance')} onPress={() => actions.setMockPolicy({ maintenanceMode: true })} />
            <Button testID="sim-reset" variant="ghost" title={t('profile.resetPolicy')} onPress={() => actions.setMockPolicy(null)} />
          </View>
        </Card>
      ) : null}

      <Button testID="logout" title={t('profile.logout')} variant="danger" onPress={logout} />
    </Screen>
  );
}
