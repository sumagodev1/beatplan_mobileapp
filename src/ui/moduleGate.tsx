import { useEffect, useRef, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { isModuleEnabled, type ModuleKey } from '../core/modules';
import { Button, Screen, ScreenHeader } from './components';
import { Icon } from './icons';
import { font, radius, spacing, TOUCH_MIN, useTheme } from './theme';

/** How long the "turned off by your organization" notice stays on Home. */
const NOTICE_MS = 8_000;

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

/** Short notice on Home after the organization switched modules off; dismissible and auto-hides. */
export function ModuleNoticeBanner() {
  const { t } = useTranslation();
  const theme = useTheme();
  const notice = useApp((s) => s.moduleNotice);
  const moduleName = useModuleName();
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => actions.dismissModuleNotice(), NOTICE_MS);
    return () => clearTimeout(id);
  }, [notice]);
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
