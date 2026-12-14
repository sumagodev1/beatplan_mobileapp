import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { isModuleEnabled, type ModuleKey } from '../core/modules';
import { heldReason } from './syncGroups';
import { Button, Screen, ScreenHeader } from './components';
import { Icon } from './icons';
import { font, radius, spacing, TOUCH_MIN, useTheme } from './theme';

export function useModuleEnabled(key: ModuleKey | null | undefined): boolean {
  return useApp((s) => isModuleEnabled(s.bootstrap?.modules, key));
}

/** Translated module name (tenant terminology applies, e.g. "Outlets"); unknown keys show the key. */
export function useModuleName() {
  const { t } = useTranslation();
  return (key: string) => t(`modules.${key}`, { defaultValue: key });
}

/** Back to Home from anywhere inside the signed-in app (pops stack screens such as Attendance first). */
export function goHome() {
  if (router.canDismiss()) router.dismissAll();
  router.navigate('/(app)/(tabs)');
}

/**
 * Wraps a screen that belongs to a module (PHASE3_CONTRACT §4).
 * - Module switched off while the screen is open (bootstrap refresh after a tenant config change) → back to Home,
 *   where the short notice explains why.
 * - Screen opened while the module is off (deep link, old notification) → a clear "not enabled" state.
 */
export function ModuleGate({ module, children }: { module: ModuleKey; children: ReactNode }) {
  const enabled = useModuleEnabled(module);
  const wasEnabled = useRef(enabled);
  useEffect(() => {
    if (wasEnabled.current && !enabled) goHome();
    wasEnabled.current = enabled;
  }, [enabled]);
  if (!enabled) return <ModuleNotEnabled module={module} />;
  return <>{children}</>;
}

export function ModuleNotEnabled({ module }: { module: ModuleKey }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const name = useModuleName()(module);
  return (
    <Screen testID="module-not-enabled" header={<ScreenHeader title={name} onBack={goHome} backTestID="module-not-enabled-back" />}>
      <View accessible accessibilityRole="alert" accessibilityLabel={`${t('modules.notEnabledTitle')}. ${t('modules.notEnabledBody', { module: name })}`} style={{ alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl }}>
        <View style={{ width: 76, height: 76, borderRadius: 26, backgroundColor: theme.neutralBg, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="lock" size={32} color={theme.textMuted} />
        </View>
        <Text style={{ color: theme.text, fontSize: font.lg, fontWeight: '800', textAlign: 'center' }}>{t('modules.notEnabledTitle')}</Text>
        <Text style={{ color: theme.textMuted, fontSize: font.md, lineHeight: 22, textAlign: 'center' }}>{t('modules.notEnabledBody', { module: name })}</Text>
      </View>
      <Button testID="module-not-enabled-home" icon="home" title={t('modules.goHome')} onPress={goHome} />
    </Screen>
  );
}

/**
 * Notice on Home after the organization switched modules off. It stays until the user dismisses it (M-M2: a
 * field user may look away; the text must not vanish on a timer). The same text is shown in the Sync centre
 * next to the items on hold (HeldNotice).
 */
export function ModuleNoticeBanner() {
  const { t } = useTranslation();
  const theme = useTheme();
  const notice = useApp((s) => s.moduleNotice);
  const moduleName = useModuleName();
  if (!notice?.keys.length) return null;
  const names = notice.keys.map(moduleName).join(', ');
  const text = t('modules.disabledNotice', { modules: names, count: notice.keys.length });
  return (
    <View testID="module-disabled-notice" accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: theme.infoBg, borderRadius: radius.md, paddingLeft: spacing.md }}>
      <Icon name="info" size={18} color={theme.info} />
      <Text style={{ flex: 1, color: theme.info, fontSize: font.sm, fontWeight: '600', lineHeight: 20, paddingVertical: spacing.md }}>{text}</Text>
      <Pressable
        testID="module-disabled-notice-dismiss"
        accessibilityRole="button"
        accessibilityLabel={t('modules.dismiss')}
        onPress={() => actions.dismissModuleNotice()}
        style={{ minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon name="close" size={16} color={theme.info} />
      </Pressable>
    </View>
  );
}

/** Neutral info box (info tone, never red): used for held work and the subscription state. */
export function InfoNotice({ testID, title, body }: { testID: string; title: string; body?: string }) {
  const theme = useTheme();
  return (
    <View testID={testID} accessible accessibilityLabel={body ? `${title} ${body}` : title} style={{ flexDirection: 'row', gap: spacing.sm, backgroundColor: theme.infoBg, borderRadius: radius.md, padding: spacing.md }}>
      <Icon name="info" size={18} color={theme.info} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: theme.info, fontSize: font.sm, fontWeight: '700', lineHeight: 20 }}>{title}</Text>
        {body ? <Text style={{ color: theme.info, fontSize: font.sm, lineHeight: 20 }}>{body}</Text> : null}
      </View>
    </View>
  );
}

/**
 * Sync centre, next to the items on hold (M-M2): why they wait. Subscription not active → that message; else the
 * "turned off" message for the modules whose work is held and which are still off.
 */
export function HeldNotice({ heldModules }: { heldModules: readonly string[] }) {
  const { t } = useTranslation();
  const moduleName = useModuleName();
  const boot = useApp((s) => s.bootstrap);
  const reason = heldReason(boot, heldModules);
  if (!reason) return null;
  if (reason.kind === 'subscription') return <InfoNotice testID="held-notice-subscription" title={t('subscription.inactiveTitle')} body={t('subscription.contactAdmin')} />;
  return <InfoNotice testID="held-notice-modules" title={t('modules.disabledNotice', { modules: reason.keys.map(moduleName).join(', '), count: reason.keys.length })} />;
}

/** Home when the organization's subscription is not active (M-M3): calm state, saved work is safe. */
export function SubscriptionInactiveCard() {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View
      testID="home-subscription-inactive"
      accessible
      accessibilityRole="summary"
      accessibilityLabel={`${t('subscription.inactiveTitle')} ${t('subscription.contactAdmin')}`}
      style={{ alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl, paddingHorizontal: spacing.lg, backgroundColor: theme.surface, borderRadius: radius.xl }}
    >
      <View style={{ width: 76, height: 76, borderRadius: 26, backgroundColor: theme.infoBg, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="info" size={32} color={theme.info} />
      </View>
      <Text style={{ color: theme.text, fontSize: font.lg, lineHeight: font.lg * 1.35, fontWeight: '800', textAlign: 'center' }}>{t('subscription.inactiveTitle')}</Text>
      <Text style={{ color: theme.textMuted, fontSize: font.md, lineHeight: 22, textAlign: 'center' }}>{t('subscription.contactAdmin')}</Text>
    </View>
  );
}
