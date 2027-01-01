import { useCallback, useRef, useState } from 'react';
import { Platform, Switch, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { roleLabel } from '../../../i18n';
import { actions, useApp } from '../../../core/app';
import { env } from '../../../config/env';
import { Avatar, Body, Button, Card, Divider, HEADING_MAX_FONT_SCALE, ListRow, MenuButton, Row, Screen, ScreenHeader, SectionLabel } from '../../../ui/components';
import { useConfirmLogout } from '../../../ui/logout';
import { font, spacing, useTheme } from '../../../ui/theme';
import { biometricMethodKey } from '../../../ui/authFlow';
import { InlineError } from '../../../ui/authComponents';
import { useErrorText } from '../../../ui/hooks';
import { LOCK_POLICY } from '../../../core/security/lockPolicy';
import { PositionCard } from '../../../ui/positionCard';
import { CalendarCard } from '../../../ui/calendarCard';
import { teamOf } from '../../../core/fieldwork/contract';

export default function Profile() {
  const { t, i18n } = useTranslation();
  const { bootstrap: boot, me, orgCode, biometric, profileConfirmQueued } = useApp();
  // PHASE5: position from the bootstrap (refreshed on authz / scope changes); /auth/me's copy if the bootstrap has none.
  // Review L13: "as of" is when that copy was fetched from the server (stored with it), not the last data sync.
  const positionSource = boot?.hierarchy ? boot : me?.hierarchy ? me : null;
  const theme = useTheme();
  const bioTurn = useRef(0);
  const [bioMsg, setBioMsg] = useState<string | null>(null);
  const method = t(biometricMethodKey(biometric.kind, Platform.OS));
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const errorText = useErrorText();

  const onScreen = useRef(true);
  useFocusEffect(
    useCallback(() => {
      onScreen.current = true;
      return () => {
        onScreen.current = false;
      };
    }, []),
  );
  const { logout, busy: leaving } = useConfirmLogout(() => onScreen.current);
  const goBack = () => (router.canGoBack() ? router.back() : router.navigate('/(app)/(tabs)'));

  return (
    <Screen
      testID="profile-screen"
      header={
        <ScreenHeader title={t('profile.title')} subtitle={t('profile.subtitle')} onBack={goBack} backTestID="profile-back" right={<MenuButton />}>
          <Row style={{ gap: spacing.md }}>
            <Avatar name={boot?.user.name} size={64} tone="hero" />
            <View style={{ flex: 1, gap: 2 }}>
              <Text numberOfLines={2} maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: theme.onHero, fontSize: font.lg, fontWeight: '800' }}>{boot?.user.name}</Text>
              <Text maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: theme.onHeroMuted, fontSize: font.sm }}>
                {t('profile.employeeCode')}: {boot?.user.employeeCode}
              </Text>
              <Text maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: theme.onHeroMuted, fontSize: font.sm }}>
                {t('profile.organization')}: {boot?.tenant.name} ({orgCode})
              </Text>
            </View>
          </Row>
        </ScreenHeader>
      }
    >
      {profileConfirmQueued ? (
        <Card testID="profile-confirm-queued">
          <ListRow icon="pending" title={t('profile.confirmQueued')} />
        </Card>
      ) : null}
      <PositionCard hierarchy={positionSource?.hierarchy} asOf={positionSource?.hierarchyFetchedAt ?? null} />
      <CalendarCard />
      {(() => {
        // PHASE9 §10.2: bootstrap team block (manager on the phone). Older server → nothing shown.
        const team = teamOf(boot);
        return team?.hasTeam ? (
          <Card testID="profile-team">
            <ListRow icon="team" title={t('team.title')} value={t('team.counts', { direct: team.directCount, total: team.subtreeCount })} />
          </Card>
        ) : null;
      })()}
      {boot?.roles?.length || boot?.dataScope || typeof boot?.mustAcceptLocationDisclosure === 'boolean' ? (
        <Card testID="access-card">
          <SectionLabel text={t('authz.access')} />
          {boot?.roles?.length ? <ListRow testID="profile-roles" icon="person" title={t('authz.roles')} value={boot.roles.map((r) => roleLabel(r, i18n.language)).join(', ')} /> : null}
          {boot?.dataScope ? <ListRow testID="profile-data-scope" icon="building" title={t('authz.dataScope')} value={t(`authz.scope.${boot.dataScope}`, { defaultValue: boot.dataScope })} /> : null}
          {typeof boot?.mustAcceptLocationDisclosure === 'boolean' ? (
            <ListRow
              testID="profile-location-disclosure"
              icon="location"
              title={t('disclosure.title')}
              value={boot.mustAcceptLocationDisclosure ? t('disclosure.statusPending') : t('disclosure.statusAccepted')}
              // Pending → review and agree; agreed → read the text again (read-only).
              onPress={() => router.push({ pathname: '/(app)/location-disclosure', params: { from: boot.mustAcceptLocationDisclosure ? 'action' : 'review' } })}
            />
          ) : null}
        </Card>
      ) : null}
      {biometric.available || biometric.enabled ? (
        <Card testID="security-card">
          <SectionLabel text={t('profile.security')} />
          <ListRow
            icon="biometric"
            title={t('biometric.profileToggle', { method })}
            right={
              <Switch
                testID="toggle-biometric"
                value={biometric.enabled}
                accessibilityLabel={t('biometric.profileToggle', { method })}
                onValueChange={async (on) => {
                  const mine = ++bioTurn.current; // an earlier question that is overtaken says nothing any more
                  setBioMsg(null);
                  try {
                    const r = await actions.setBiometricEnabled(on, {
                      prompt: t('biometric.prompt'),
                      cancel: t('common.cancel'),
                      fallback: t('biometric.notNow'),
                    });
                    if (on && r !== 'success' && mine === bioTurn.current) setBioMsg(t('biometric.enableFailed'));
                  } catch {
                    setBioMsg(t('biometric.enableFailed'));
                  }
                }}
              />
            }
          />
          <Body muted>
            {t('biometric.profileHint', {
              minutes: Math.round(LOCK_POLICY.backgroundTimeoutMs / 60000),
            })}
          </Body>
          <InlineError testID="biometric-toggle-error" message={bioMsg} />
        </Card>
      ) : null}
      <Card>
        <SectionLabel text={t('profile.app')} />
        <ListRow
          testID="profile-language"
          icon="language"
          title={t('profile.language')}
          value={t(`language.${i18n.language}`)}
          onPress={() => router.push('/language')}
        />
        <Divider />
        {/* PHASE10 §2.7: the Permission centre is always reachable from Profile. */}
        <ListRow testID="profile-permissions" icon="shield" title={t('perm.openCentre')} onPress={() => router.push('/(app)/permissions')} />
        <Divider />
        <ListRow
          testID="app-version"
          icon="info"
          title={`${t('profile.appVersion')}: ${env.appVersion}`}
          value={`${t('profile.build')}: ${env.buildNumber}${env.apiMode === 'mock' || env.appEnv !== 'production' ? ` · ${env.platform} · ${env.appEnv}` : ''}`}
        />
        <Button
          testID="check-updates"
          icon="refresh"
          title={t('profile.checkUpdates')}
          variant="secondary"
          loading={checking}
          onPress={async () => {
            setChecking(true);
            setCheckMsg(null);
            setCheckErr(null);
            try {
              const d = await actions.checkGate();
              setCheckMsg(d.kind === 'OK' ? t('profile.upToDate') : null);
            } catch (e) {
              setCheckErr(errorText(e));
            } finally {
              setChecking(false);
            }
          }}
        />
        {checkMsg ? <Body muted testID="check-updates-result">{checkMsg}</Body> : null}
        <InlineError testID="check-updates-error" message={checkErr} />
      </Card>

      {env.apiMode === 'mock' ? (
        <Card>
          <ListRow testID="profile-dev-tools" icon="maintenance" title={t('profile.devTools')} onPress={() => router.push('/dev-tools')} />
        </Card>
      ) : null}

      <Button testID="logout" icon="logout" title={t('profile.logout')} variant="danger" loading={leaving} onPress={() => void logout()} />
      {leaving ? <Body muted testID="logout-sending" style={{ textAlign: 'center' }}>{t('profile.logoutSending')}</Body> : null}
    </Screen>
  );
}
