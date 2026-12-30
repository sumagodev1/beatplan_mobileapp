import { Spoken } from '../../ui/spoken';
import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp } from '../../core/app';
import { trackingOf } from '../../core/fieldwork/contract';
import { gateStep, type DisplayState } from '../../core/native/permissionState';
import { backgroundNeeded, openPermissionSettings, refreshPermissions, requestPermission, usePermissions, visibleCapabilities, type CapabilityRow } from '../../core/native/permissionStore';
import type { DeviceCapability } from '../../core/native/types';
import { formatTime } from '../../i18n';
import { Body, Button, Card, IconChip, Loading, Pill, Row, Screen, ScreenHeader } from '../../ui/components';
import { CAPABILITY_ICON, useDevicePermission, useWhyText } from '../../ui/devicePermission';
import { goHome } from '../../ui/moduleGate';
import { font, spacing, useTheme } from '../../ui/theme';

/**
 * Permission centre (PHASE10 §2.7, screen 31): one row per capability with its state, why the organization needs it
 * (policy-aware) and the one action that helps (Allow / Open settings / nothing). Own device — no permission key,
 * works offline. Re-checked whenever the app comes back to the front.
 */
export default function PermissionCentre() {
  const { t, i18n } = useTranslation();
  const rows = usePermissions((s) => s.rows);
  const checkedAt = usePermissions((s) => s.checkedAt);
  const tracking = useApp((s) => s.trackingConfig ?? trackingOf(s.bootstrap));
  const needsBackground = backgroundNeeded(tracking);
  const caps = visibleCapabilities(needsBackground);
  const goBack = () => (router.canGoBack() ? router.back() : goHome());

  useEffect(() => {
    void refreshPermissions();
  }, []);

  return (
    <Screen testID="permission-centre" header={<ScreenHeader title={t('perm.title')} subtitle={t('perm.subtitle')} onBack={goBack} backTestID="permissions-back" />}>
      {!checkedAt ? (
        <Loading variant="list" count={caps.length} />
      ) : (
        <>
          {caps.map((cap) => (rows[cap] ? <CapabilityCard key={cap} row={rows[cap]!} /> : null))}
          {needsBackground && rows.backgroundLocation && rows.backgroundLocation.status.state !== 'granted' ? (
            <Body muted testID="perm-foreground-only">{t('perm.foregroundOnly')}</Body>
          ) : null}
          {Platform.OS === 'ios' ? <Body muted testID="perm-ios-low-power">{t('perm.iosLowPower')}</Body> : null}
          <Body muted testID="perm-checked">{t('perm.checked', { time: formatTime(checkedAt, i18n.language) })}</Body>
        </>
      )}
    </Screen>
  );
}

function stateLabel(row: CapabilityRow, t: (k: string) => string): { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } {
  const d: DisplayState = row.display;
  if (row.cap === 'batteryOptimization') return d === 'granted' ? { label: t('perm.state.batteryOff'), tone: 'success' } : { label: t('perm.state.batteryOn'), tone: 'warning' };
  if (row.cap === 'location' && d === 'granted') return { label: t(row.status.scope === 'always' ? 'perm.state.always' : 'perm.state.whenInUse'), tone: 'success' };
  const tone = d === 'granted' ? 'success' : d === 'limited' || d === 'reduced' || d === 'undetermined' ? 'warning' : d === 'unavailable' ? 'neutral' : 'danger';
  return { label: t(`perm.state.${d}`), tone };
}

function CapabilityCard({ row }: { row: CapabilityRow }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const why = useWhyText();
  const gate = useDevicePermission(row.cap);
  const [busy, setBusy] = useState(false);
  const { label, tone } = stateLabel(row, t);
  const step = gateStep(row.status, row.display === 'revoked');

  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }, []);

  let action: { title: string; onPress: () => void; testID: string; variant?: 'primary' | 'secondary' } | null = null;
  if (row.cap === 'batteryOptimization') {
    if (row.status.state !== 'granted') action = { title: t('perm.action.settings'), testID: `perm-settings-${row.cap}`, onPress: () => void act(() => requestPermission('batteryOptimization')) };
  } else if (step === 'rationale') {
    action = { title: t('perm.action.allow'), testID: `perm-allow-${row.cap}`, onPress: () => void act(() => gate.ensure()) };
  } else if (step === 'open-settings' || step === 'proceed-flagged') {
    action = { title: step === 'proceed-flagged' && row.cap === 'photos' ? t('perm.action.selectMore') : t('perm.action.settings'), testID: `perm-settings-${row.cap}`, variant: 'secondary', onPress: () => void act(() => openPermissionSettings(row.cap)) };
  }

  // With a button in the card its lines stay apart, so the button can be reached.
  const spoken = action ? null : [
    t(`perm.cap.${row.cap}`), label, why(row.cap),
    row.cap === 'batteryOptimization' && row.status.state !== 'granted' ? t('perm.batterySteps') : null,
    row.status.simulationRefused ? t('perm.simulationRefused') : null,
    row.cap === 'location' && row.status.state === 'reduced' ? t('perm.preciseOff') : null,
    t('perm.action.none'),
  ].filter(Boolean).join(', ');

  return (
    <Card testID={`perm-row-${row.cap}`}>
      <Spoken testID={`perm-spoken-${row.cap}`} label={spoken}>
      <Row style={{ gap: spacing.md, alignItems: 'flex-start' }}>
        <IconChip name={CAPABILITY_ICON[row.cap as DeviceCapability]} tone={tone === 'success' ? 'success' : tone === 'danger' ? 'danger' : 'primary'} />
        <View style={{ flex: 1, gap: spacing.xs }}>
          <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{t(`perm.cap.${row.cap}`)}</Text>
          <Pill testID={`perm-state-${row.cap}`} label={label} tone={tone} />
          <Text style={{ color: theme.textMuted, fontSize: font.sm, lineHeight: font.sm * 1.5 }}>{why(row.cap)}</Text>
          {row.cap === 'batteryOptimization' && row.status.state !== 'granted' ? <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('perm.batterySteps')}</Text> : null}
          {row.status.simulationRefused ? <Text testID={`perm-refused-${row.cap}`} style={{ color: theme.warning, fontSize: font.sm }}>{t('perm.simulationRefused')}</Text> : null}
          {row.cap === 'location' && row.status.state === 'reduced' ? <Text style={{ color: theme.warning, fontSize: font.sm }}>{t('perm.preciseOff')}</Text> : null}
        </View>
      </Row>
      {action ? (
        <Button testID={action.testID} variant={action.variant ?? 'primary'} title={action.title} loading={busy} onPress={action.onPress} style={{ marginTop: spacing.md }} />
      ) : (
        <Body muted testID={`perm-none-${row.cap}`}>{t('perm.action.none')}</Body>
      )}
      </Spoken>
      {gate.sheet}
    </Card>
  );
}
