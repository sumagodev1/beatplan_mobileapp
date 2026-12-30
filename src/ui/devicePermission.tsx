/**
 * PHASE10 §2.7 — device permissions in the UI.
 *
 * - `useDevicePermission(cap)`: `ensure()` resolves true when the feature may run. It re-checks the OS state every time
 *   ("allow once" is never cached) and walks the state machine: rationale sheet → OS prompt; blocked / revoked → a
 *   settings sheet; limited photos / approximate location → continue (the screen shows a notice).
 * - `<DevicePermissionDenied>`: the device-permission-denied state of a screen (why + Open settings).
 * - `<PermissionWarningCard>`: Home card when something was turned off while working.
 * Explained before the OS asks (J.3): the OS prompt never appears without the rationale first.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Alert, Modal, Platform, Pressable, Text, View } from 'react-native';
import { CoverInModal } from './contentCover';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { native } from '../core/native/registry';
import { gateStep, isUsable } from '../core/native/permissionState';
import { backgroundNeeded, backgroundOfferedTo, claimBackgroundOffer, claimTrackingNoticeAsk, openPermissionSettings, requestPermission, shouldOfferBackground, usePermissions, refreshPermissions } from '../core/native/permissionStore';
import type { DeviceCapability } from '../core/native/types';
import { actions, useApp } from '../core/app';
import { trackingOf } from '../core/fieldwork/contract';
import { DEFAULT_PERIODIC_MINUTES, recordingIntervalSec } from '../core/fieldwork/tracking';
import { BODY_LINE_HEIGHT, Button, Card, IconChip, Row } from './components';
import { Icon, type IconName } from './icons';
import { font, radius, spacing, useTheme } from './theme';

export const CAPABILITY_ICON: Record<DeviceCapability, IconName> = {
  location: 'location', backgroundLocation: 'route', camera: 'camera', photos: 'photo', notifications: 'bell', batteryOptimization: 'battery',
};

/** Policy-aware "why" text (§2.7): background tracking names the organization's interval. */
export function useWhyText() {
  const { t } = useTranslation();
  const tracking = useApp((s) => s.trackingConfig ?? trackingOf(s.bootstrap));
  return (cap: DeviceCapability): string => {
    const mode = String(tracking?.mode ?? '').toUpperCase();
    // Android shows the notice of the running recording only with this permission
    if (cap === 'notifications' && Platform.OS === 'android' && backgroundNeeded(tracking)) return `${t('perm.why.trackingNotice')} ${t('perm.why.notifications')}`;
    if (cap !== 'backgroundLocation') return t(`perm.why.${cap}`);
    // Android report 1 K6: the interval the tracker really records at in the active mode (Live: seconds)
    const sec = tracking ? recordingIntervalSec({ ...tracking, mode }) : null;
    const every = sec === null ? '' : sec % 60 === 0 ? t('tracking.line.everyMinutes', { count: sec / 60 }) : t('tracking.line.everySeconds', { count: sec });
    if (mode === 'LIVE') return [t('perm.why.backgroundLive'), every].filter(Boolean).join(' ');
    if (mode === 'GEOFENCE') return [t('perm.why.backgroundGeofence'), every].filter(Boolean).join(' ');
    return t('perm.why.backgroundPeriodic', { minutes: sec !== null && sec % 60 === 0 ? sec / 60 : (tracking?.periodicMinutes ?? DEFAULT_PERIODIC_MINUTES) });
  };
}

type Sheet = { cap: DeviceCapability; kind: 'rationale' | 'settings' } | null;

/** A message shown while the sheet still slides out ends up under it (Android) or not at all (iOS). */
const SHEET_CLOSING_MS = 400;
let sheetClosedAt: number | null = null;
export async function afterSheetClosed(): Promise<void> {
  const left = sheetClosedAt === null ? 0 : SHEET_CLOSING_MS - (performance.now() - sheetClosedAt);
  if (left > 0) await new Promise((r) => setTimeout(r, left));
}

let messageOpen: Promise<void> = Promise.resolve();
/** A message of the capture ("no camera" …). It does not hold up what was asked for; sheets that come by themselves wait for it. */
export async function tellAfterSheet(title: string, body: string, ok: string): Promise<void> {
  await afterSheetClosed();
  messageOpen = new Promise((closed) => Alert.alert(title, body, [{ text: ok, onPress: () => closed() }], { cancelable: false }));
}

export function useDevicePermission(cap: DeviceCapability) {
  const { t } = useTranslation();
  const why = useWhyText();
  const [sheet, setSheet] = useState<Sheet>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const revoked = usePermissions((s) => s.revoked.includes(cap));

  const finish = useCallback((ok: boolean) => {
    setSheet(null);
    sheetClosedAt = performance.now();
    resolver.current?.(ok);
    resolver.current = null;
  }, []);

  const ensure = useCallback(async (): Promise<boolean> => {
    const status = await native().permissions.status(cap).catch(() => null);
    if (!status) return false;
    const step = gateStep(status, revoked);
    if (step === 'proceed' || step === 'proceed-flagged') return true;
    if (step === 'unavailable') return false;
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setSheet({ cap, kind: step === 'rationale' ? 'rationale' : 'settings' });
    });
  }, [cap, revoked]);

  const onAllow = async () => {
    const st = await requestPermission(cap).catch(() => null);
    finish(!!st && isUsable(st.state));
  };
  const onSettings = async () => {
    await openPermissionSettings(cap).catch(() => undefined);
    finish(false);
  };

  const element: ReactNode = sheet ? (
    <PermissionSheet
      cap={sheet.cap}
      kind={sheet.kind}
      title={sheet.kind === 'rationale' ? t('perm.rationaleTitle', { capability: t(`perm.cap.${cap}`) }) : t('perm.settingsTitle', { capability: t(`perm.cap.${cap}`) })}
      body={why(cap)}
      note={sheet.kind === 'rationale' ? (cap === 'backgroundLocation' && Platform.OS === 'android' ? t('perm.androidAlways') : t('perm.rationaleNext')) : t('perm.settingsBody')}
      onPrimary={sheet.kind === 'rationale' ? onAllow : onSettings}
      onCancel={() => finish(false)}
    />
  ) : null;

  return { ensure, sheet: element };
}

function PermissionSheet({ cap, kind, title, body, note, onPrimary, onCancel }: {
  cap: DeviceCapability; kind: 'rationale' | 'settings'; title: string; body: string; note: string; onPrimary: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  // Android report 1 K2: edge-to-edge — "Not now" ends above the navigation bar (Android only; iOS unchanged)
  const insets = useSafeAreaInsets();
  const bottom = Platform.OS === 'android' ? spacing.xl + insets.bottom : spacing.xl;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable accessibilityLabel={t('perm.action.notNow')} onPress={onCancel} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' }} />
      <View testID={`perm-sheet-${kind}`} style={{ backgroundColor: theme.surface, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, padding: spacing.xl, paddingBottom: bottom, gap: spacing.md }}>
        <IconChip name={CAPABILITY_ICON[cap]} tone={kind === 'settings' ? 'warning' : 'primary'} />
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: font.lg, fontWeight: '800' }}>{title}</Text>
        <Text style={{ color: theme.text, fontSize: font.md, lineHeight: BODY_LINE_HEIGHT }}>{body}</Text>
        <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{note}</Text>
        <Button testID={`perm-sheet-primary-${cap}`} title={kind === 'rationale' ? t('perm.action.continue') : t('perm.action.settings')} onPress={onPrimary} />
        <Button testID={`perm-sheet-cancel-${cap}`} variant="ghost" title={t('perm.action.notNow')} onPress={onCancel} />
      </View>
      <CoverInModal />
    </Modal>
  );
}

/**
 * Android report 1 K9: after a check-in, background location is offered by itself — once per person, with the
 * explanation (the same sheet as the Permission centre's "Allow"). "Not now" is kept: no second offer; the row stays in
 * the Permission centre. Granted → the tracker is decided again (now in the background too).
 */
export function useBackgroundOffer() {
  const gate = useDevicePermission('backgroundLocation');
  const offer = useCallback(async () => {
    const s = useApp.getState();
    const tracking = s.trackingConfig ?? trackingOf(s.bootstrap);
    const userId = s.bootstrap?.user.id ?? null;
    const [location, background, offeredBefore] = await Promise.all([
      native().permissions.status('location').catch(() => null),
      native().permissions.status('backgroundLocation').catch(() => null),
      backgroundOfferedTo(userId),
    ]);
    if (!shouldOfferBackground({ tracking, location, background, offeredBefore })) return false;
    await messageOpen; // emulator round on 230ef76: the sheet opened over "This device has no camera"
    if (!(await claimBackgroundOffer(userId))) return false;
    const ok = await gate.ensure();
    if (ok) await actions.syncTracking().catch(() => undefined);
    return ok;
  }, [gate]);
  return { offer, sheet: gate.sheet };
}

/** Phase 11 (Android 13+): before a check-in starts the recording. Whatever the answer, the check-in goes on. */
export function useTrackingNoticeAsk() {
  const gate = useDevicePermission('notifications');
  const ask = useCallback(async () => {
    const s = useApp.getState();
    if (await claimTrackingNoticeAsk(s.trackingConfig ?? trackingOf(s.bootstrap))) await gate.ensure();
  }, [gate]);
  return { ask, sheet: gate.sheet };
}

/** A screen's device-permission-denied state (P). */
export function DevicePermissionDenied({ cap, onRetry }: { cap: DeviceCapability; onRetry?: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const why = useWhyText();
  return (
    <View testID={`device-denied-${cap}`} accessibilityRole="alert" style={{ alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl }}>
      <IconChip name={CAPABILITY_ICON[cap]} size={64} tone="warning" />
      <Text style={{ color: theme.text, fontSize: font.lg, fontWeight: '800', textAlign: 'center' }}>{t('perm.deviceDeniedTitle', { capability: t(`perm.cap.${cap}`) })}</Text>
      <Text style={{ color: theme.textMuted, fontSize: font.md, lineHeight: BODY_LINE_HEIGHT, textAlign: 'center' }}>{why(cap)}</Text>
      <Button testID={`device-denied-settings-${cap}`} icon="settings" title={t('perm.action.settings')} onPress={() => void openPermissionSettings(cap)} />
      {onRetry ? <Button testID={`device-denied-retry-${cap}`} variant="ghost" title={t('common.retry')} onPress={onRetry} /> : null}
    </View>
  );
}

/** Notice inside a feature when it runs with a limited grant (approximate location, selected photos). */
export function LimitedNotice({ kind }: { kind: 'reduced' | 'limited' }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <Row testID={`perm-notice-${kind}`} style={{ backgroundColor: theme.warningBg, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm }}>
      <Icon name="warning" size={18} color={theme.warning} />
      <Text style={{ flex: 1, color: theme.text, fontSize: font.sm }}>{kind === 'reduced' ? t('perm.preciseOff') : t('perm.limitedNote')}</Text>
      <Pressable accessibilityRole="button" onPress={() => void openPermissionSettings(kind === 'reduced' ? 'location' : 'photos')} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: theme.primaryText, fontWeight: '700' }}>{t('perm.action.settings')}</Text>
      </Pressable>
    </Row>
  );
}

/** Home card: something was turned off while working (or precise location is off). */
export function PermissionWarningCard() {
  const { t } = useTranslation();
  const theme = useTheme();
  const revoked = usePermissions((s) => s.revoked);
  if (!revoked.length) return null;
  const names = revoked.map((c) => t(`perm.cap.${c}`)).join(', ');
  return (
    <Card testID="home-permission-warning" onPress={() => router.push('/(app)/permissions')} accessibilityLabel={`${t('perm.homeWarning')}. ${t('perm.revokedBanner', { capability: names })}`}>
      <Row style={{ gap: spacing.md }}>
        <IconChip name="warning" tone="warning" />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: theme.text, fontSize: font.md, fontWeight: '800' }}>{t('perm.homeWarning')}</Text>
          <Text style={{ color: theme.textMuted, fontSize: font.sm }}>{t('perm.revokedBanner', { capability: names })}</Text>
        </View>
        <Icon name="chevronRight" color={theme.textMuted} />
      </Row>
    </Card>
  );
}

/** Re-check (AppState active, screen focus). */
export { refreshPermissions };
