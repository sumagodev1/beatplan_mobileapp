import { useState } from 'react';
import { Platform, ScrollView, Switch, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp, type ThemePreference } from '../../core/app';
import { env } from '../../config/env';
import { isModuleEnabled } from '../../core/modules';
import { native } from '../../core/native/registry';
import { usePermissions } from '../../core/native/permissionStore';
import type { NotificationPreferences } from '../../core/fieldwork/contract';
import { pickLabel } from '../../core/approvals';
import { Body, Card, Choice, Empty, ErrorView, ListRow, Loading, Pill, Row, Screen, ScreenHeader, SectionLabel } from '../../ui/components';
import { AsOfNotice, useCachedRead } from '../../ui/fieldwork';
import { useErrorText } from '../../ui/hooks';
import { spacing, useTheme } from '../../ui/theme';
import { showsRouteSharing } from '../../core/tracking/routeSharing';

/**
 * Settings (PHASE10 N.14): theme, language, notification channels per event (mandatory ones locked) with the
 * organization's quiet hours, privacy (what the phone keeps, location disclosure, device permissions) and device
 * info. Everyone signed in has it; notification choices need the notifications module and a connection to change.
 */
export default function Settings() {
  const { t, i18n } = useTranslation();
  const pref = useApp((s) => s.themePreference);
  const route = useApp((s) => s.routeSharing);
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(app)/(tabs)/profile'));
  return (
    <Screen testID="settings-screen" scroll={false} padded={false} header={<ScreenHeader title={t('settings.title')} onBack={goBack} backTestID="settings-back" />}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}>
        <SectionLabel text={t('settings.appearance')} />
        <Card>
          <Choice
            label={t('settings.theme')}
            testIDPrefix="settings-theme"
            value={pref}
            onChange={(v) => void actions.setThemePreference(v as ThemePreference)}
            options={(['system', 'light', 'dark'] as const).map((v) => ({ value: v, label: t(`settings.themeOption.${v}`) }))}
          />
        </Card>
        <ListRow testID="settings-language" icon="language" title={t('profile.language')} value={t(`language.${i18n.language}`)} onPress={() => router.push('/language')} />

        <NotificationSettings />

        <SectionLabel text={t('settings.privacy')} />
        <Card testID="settings-privacy">
          <Body>{t('settings.privacyBody')}</Body>
          <Body muted>{t('settings.pushPrivacy')}</Body>
        </Card>
        <ListRow testID="settings-permissions" icon="shield" title={t('perm.title')} onPress={() => router.push('/(app)/permissions')} />
        <ListRow testID="settings-disclosure" icon="location" title={t('settings.locationDisclosure')} onPress={() => router.push('/(app)/location-disclosure')} />
        {showsRouteSharing(route) ? (
          <ListRow testID="settings-route-sharing" icon="location" title={t('routeSharing.title')} value={t(route!.accepted === null ? 'routeSharing.isOpen' : route!.accepted ? 'routeSharing.isYes' : 'routeSharing.isNo')} onPress={() => router.push('/(app)/route-sharing')} />
        ) : null}

        <DeviceInfo />
      </ScrollView>
    </Screen>
  );
}

function NotificationSettings() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const errorText = useErrorText();
  const online = useApp((s) => s.online);
  const enabled = useApp((s) => isModuleEnabled(s.bootstrap?.modules, 'notifications'));
  const pushPermission = usePermissions((s) => s.rows.notifications?.display ?? null);
  const view = useCachedRead(() => (enabled ? actions.notificationPreferences() : Promise.resolve({ cached: null })), [enabled]);
  const [local, setLocal] = useState<NotificationPreferences | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  if (!enabled) return null;
  const prefs = local ?? view.data;

  async function toggle(eventCode: string, channel: string, value: boolean) {
    if (!prefs) return;
    const key = `${eventCode}:${channel}`;
    setBusy(key);
    setError(null);
    try {
      setLocal(await actions.updateNotificationPreferences({ version: prefs.version, events: [{ eventCode, channel, enabled: value }] }));
    } catch (e) {
      setError(e);
      // Server wins: a version conflict reloads what the server holds now.
      setLocal(null);
      void view.reload();
    } finally {
      setBusy(null);
    }
  }

  let body;
  if (view.loading && !prefs) body = <Loading variant="list" count={2} />;
  else if (!prefs && !online) body = <Empty icon="offline" message={t('settings.notifications.offlineEmpty')} />;
  else if (!prefs) body = <ErrorView message={errorText(view.error)} onRetry={() => void view.reload()} />;
  else
    body = (
      <>
        <AsOfNotice testID="settings-notifications-as-of" fetchedAt={view.fetchedAt} error={view.error} />
        <Card testID="settings-quiet-hours">
          <Body style={{ fontWeight: '700' }}>{t('settings.notifications.quietHours')}</Body>
          <Body muted>
            {prefs.quietHours.start && prefs.quietHours.end
              ? t('settings.notifications.quietRange', { from: prefs.quietHours.start, to: prefs.quietHours.end })
              : t('settings.notifications.quietNone')}
          </Body>
          {!prefs.quietHours.editable ? <Body muted>{t('settings.notifications.quietOrg')}</Body> : null}
        </Card>
        {!online ? <Body muted testID="settings-notifications-offline">{t('settings.notifications.offline')}</Body> : null}
        {error ? <Body testID="settings-notifications-error" style={{ color: theme.danger }}>{errorText(error)}</Body> : null}
        {prefs.events.length === 0 ? <Body muted>{t('settings.notifications.none')}</Body> : null}
        {prefs.events.map((e) => (
          <Card key={e.eventCode} testID={`settings-event-${e.eventCode}`}>
            <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <Body style={{ fontWeight: '700', flexShrink: 1 }}>{pickLabel(e.labels, i18n.language, e.eventCode)}</Body>
              {e.mandatory ? <Pill label={t('settings.notifications.mandatory')} tone="info" /> : null}
            </Row>
            {e.channels.filter((c) => c.available).map((c) => (
              <Row key={c.channel} style={{ justifyContent: 'space-between' }}>
                <Body>{t(`settings.channel.${c.channel}`, { defaultValue: c.channel })}</Body>
                {c.locked ? (
                  <Pill testID={`settings-${e.eventCode}-${c.channel}-locked`} label={t('settings.notifications.alwaysOn')} tone="neutral" />
                ) : (
                  <Switch
                    testID={`settings-${e.eventCode}-${c.channel}`}
                    value={c.enabled}
                    disabled={!online || busy !== null}
                    accessibilityState={{ disabled: !online || busy !== null, checked: c.enabled }}
                    onValueChange={(v) => void toggle(e.eventCode, c.channel, v)}
                    accessibilityLabel={`${pickLabel(e.labels, i18n.language, e.eventCode)} · ${t(`settings.channel.${c.channel}`, { defaultValue: c.channel })}`}
                  />
                )}
              </Row>
            ))}
          </Card>
        ))}
      </>
    );
  return (
    <View style={{ gap: spacing.md }} testID="settings-notifications">
      <SectionLabel text={t('settings.notifications.title')} />
      {pushPermission && pushPermission !== 'granted' ? (
        <ListRow testID="settings-push-permission" icon="bell" title={t('settings.notifications.permissionOff')} onPress={() => router.push('/(app)/permissions')} />
      ) : null}
      {body}
    </View>
  );
}

function DeviceInfo() {
  const { t } = useTranslation();
  const deviceId = actions.deviceIdNow();
  const facts = native().device.facts();
  const rows: [string, string][] = [
    ['settings.device.model', facts.model ?? t('common.notAvailable')],
    ['settings.device.os', [facts.osName ?? Platform.OS, facts.osVersion].filter(Boolean).join(' ')],
    ['settings.device.app', `${env.appVersion} (${env.buildNumber})`],
    ['settings.device.id', deviceId ? `…${deviceId.slice(-8)}` : t('common.notAvailable')],
    ['settings.device.push', t(`settings.pushProvider.${native().kind === 'mock' ? 'mock' : env.push}`)],
  ];
  return (
    <>
      <SectionLabel text={t('settings.device.title')} />
      <Card testID="settings-device">
        {rows.map(([k, v]) => (
          <Row key={k} style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <Body muted>{t(k)}</Body>
            <Body testID={`${k.replace(/\./g, '-')}`}>{v}</Body>
          </Row>
        ))}
      </Card>
    </>
  );
}
