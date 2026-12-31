import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { CoverInModal } from './contentCover';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { actions, useApp } from '../core/app';
import { env } from '../config/env';
import { Avatar, CountBadge, HEADING_MAX_FONT_SCALE, HeaderButton, IconChip, useDrawerSyncBadge } from './components';
import { DrawerContext, type DrawerApi } from './drawerContext';
import { Icon, type IconName } from './icons';
import { useConfirmLogout } from './logout';
import { useErrorText } from './hooks';
import { resolveNavigation } from './navItems';
import { overrideStatusBar } from './statusBar';
import { font, radius, shadow, spacing, TOUCH_MIN, useTheme } from './theme';

/** Largest Dynamic Type factor for drawer item labels (16 pt → max ~26 pt). */
const DRAWER_LABEL_MAX_FONT_SCALE = 1.6;

/**
 * App drawer built from React Native core only (Modal + Animated) — no gesture-handler / reanimated native
 * modules, so no development-build rebuild is needed. Slides in from the left; closes on backdrop tap,
 * the close button and the Android hardware back button (Modal onRequestClose). Respects Reduce Motion.
 */
export function DrawerProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  // While the panel slides out it must not take taps: a quick tap meant for the screen underneath would
  // otherwise hit a drawer row (e.g. Log out) during the closing animation.
  const [closing, setClosing] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [progress] = useState(() => new Animated.Value(0));
  const after = useRef<(() => void) | null>(null);
  const restoreStatusBar = useRef<(() => void) | null>(null);

  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((r) => alive && setReduceMotion(r));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);

  const open = useCallback(() => {
    setClosing(false);
    setVisible(true);
    restoreStatusBar.current = overrideStatusBar('light');
    Animated.timing(progress, { toValue: 1, duration: reduceMotion ? 0 : 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [progress, reduceMotion]);

  /** Closes, then runs `then` once the drawer is gone (navigation / alerts never race the closing modal). */
  const closeThen = useCallback(
    (then?: () => void) => {
      after.current = then ?? null;
      setClosing(true);
      Animated.timing(progress, { toValue: 0, duration: reduceMotion ? 0 : 200, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(() => {
        setVisible(false);
        restoreStatusBar.current?.();
        restoreStatusBar.current = null;
        const fn = after.current;
        after.current = null;
        if (fn) setTimeout(fn, 60);
      });
    },
    [progress, reduceMotion],
  );

  const api = useMemo<DrawerApi>(() => ({ open, close: () => closeThen(), isOpen: visible }), [open, closeThen, visible]);

  return (
    <DrawerContext.Provider value={api}>
      {children}
      <Modal visible={visible} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => closeThen()}>
        <View style={{ flex: 1, pointerEvents: closing ? 'none' : 'auto' }}>
          <DrawerPanel progress={progress} closing={closing} onClose={closeThen} />
        </View>
        <CoverInModal />
      </Modal>
    </DrawerContext.Provider>
  );
}

function DrawerPanel({ progress, closing, onClose }: { progress: Animated.Value; closing: boolean; onClose: (then?: () => void) => void }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const panelWidth = Math.min(width * 0.86, 360);
  const boot = useApp((s) => s.bootstrap);
  const orgCode = useApp((s) => s.orgCode);
  const biometric = useApp((s) => s.biometric);
  // Business rows: server navigation (PHASE4_CONTRACT §8) + tabs beyond the 4-tab maximum, filtered by permissions and
  // enabled modules (PHASE3_CONTRACT §4). System rows (language, security, updates, about, log out) always stay.
  const rows = resolveNavigation(boot).drawer;
  // Sync moved here by the tab limit (surface MOBILE_TAB maxItems): its attention badge comes along.
  const syncBadge = useDrawerSyncBadge();
  const unread = useApp((s) => s.notificationsUnread);
  const badgeOf = (k: string) => (k === 'sync' ? syncBadge : k === 'notifications' ? unread : 0);
  const open = useRef(!closing);
  useEffect(() => {
    open.current = !closing;
  }, [closing]);
  const { logout, busy: leaving } = useConfirmLogout(() => open.current);
  const errorText = useErrorText();
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);

  const go = (href: Href) => onClose(() => router.navigate(href));
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-panelWidth, 0] });

  async function checkUpdates() {
    setChecking(true);
    setCheckMsg(null);
    try {
      const d = await actions.checkGate();
      // Other outcomes (force update, maintenance, recommended) are handled by the global gate screens/banner.
      setCheckMsg(d.kind === 'OK' ? tr('profile.upToDate') : null);
    } catch (e) {
      setCheckMsg(errorText(e));
    } finally {
      setChecking(false);
    }
  }

  return (
    <View style={{ flex: 1 }}>
      <Animated.View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(4, 20, 19, 0.5)', opacity: progress }}>
        <Pressable testID="drawer-backdrop" accessibilityRole="button" accessibilityLabel={tr('drawer.close')} style={{ flex: 1 }} onPress={() => onClose()} />
      </Animated.View>
      <Animated.View
        testID="app-drawer"
        accessibilityViewIsModal
        style={{
          position: 'absolute', top: 0, bottom: 0, left: 0, width: panelWidth, backgroundColor: t.bg,
          borderTopRightRadius: radius.xl, borderBottomRightRadius: radius.xl, overflow: 'hidden', transform: [{ translateX }], ...shadow(t, 'float'),
        }}
      >
        <View style={{ backgroundColor: t.hero, paddingTop: insets.top + spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' }}>
            <Avatar name={boot?.user.name} size={64} tone="hero" />
            <HeaderButton testID="drawer-close" icon="close" label={tr('drawer.close')} onPress={() => onClose()} />
          </View>
          <View style={{ gap: 2 }}>
            <Text accessibilityRole="header" numberOfLines={2} maxFontSizeMultiplier={HEADING_MAX_FONT_SCALE} style={{ color: t.onHero, fontSize: font.lg, fontWeight: '800' }}>{boot?.user.name ?? ''}</Text>
            <Text numberOfLines={2} style={{ color: t.onHeroMuted, fontSize: font.sm }}>
              {[boot?.tenant.name, orgCode].filter(Boolean).join(' · ')}
            </Text>
            {boot?.user.employeeCode ? <Text style={{ color: t.onHeroMuted, fontSize: font.sm }}>{tr('profile.employeeCode')}: {boot.user.employeeCode}</Text> : null}
          </View>
        </View>

        <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.xs, paddingBottom: spacing.lg }}>
          {rows.map((r) => (
            <DrawerItem
              key={r.key}
              k={r.key}
              icon={r.icon}
              label={tr(r.labelKey)}
              badge={badgeOf(r.key)}
              value={r.key === 'sync' && syncBadge ? tr('tabs.badge', { count: syncBadge }) : r.key === 'notifications' && unread ? tr('notifications.unreadCount', { count: unread }) : null}
              onPress={() => go(r.href)}
            />
          ))}
          <DrawerItem k="language" icon="language" label={tr('profile.language')} value={tr(`language.${i18n.language}`)} onPress={() => go('/language')} />
          {biometric.available || biometric.enabled ? <DrawerItem k="security" icon="shield" label={tr('profile.security')} onPress={() => go('/(app)/(tabs)/profile')} /> : null}
          <DrawerItem k="updates" icon="update" label={tr('profile.checkUpdates')} value={checking ? tr('common.loading') : checkMsg} onPress={checkUpdates} busy={checking} />
          <DrawerItem
            k="about"
            icon="info"
            label={tr('drawer.about')}
            value={`${tr('profile.appVersion')} ${env.appVersion} · ${tr('profile.build')} ${env.buildNumber}${env.apiMode === 'mock' || env.appEnv !== 'production' ? ` · ${env.platform} · ${env.appEnv}` : ''}`}
          />
          {env.apiMode === 'mock' ? <DrawerItem k="devtools" icon="maintenance" label={tr('profile.devTools')} onPress={() => go('/dev-tools')} /> : null}
        </ScrollView>

        <View style={{ paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: Math.max(insets.bottom, spacing.md), borderTopWidth: 1, borderTopColor: t.border }}>
          <DrawerItem k="logout" icon="logout" label={tr('profile.logout')} tone="danger" value={leaving ? tr('profile.logoutSending') : null} busy={leaving} onPress={() => void logout(onClose)} />
        </View>
      </Animated.View>
    </View>
  );
}

function DrawerItem({ k, icon, label, value, onPress, tone = 'default', busy, badge }: {
  k: string; icon: IconName; label: string; value?: string | null; onPress?: () => void; tone?: 'default' | 'danger'; busy?: boolean; badge?: number;
}) {
  const t = useTheme();
  const danger = tone === 'danger';
  const body = (
    <>
      <IconChip name={icon} size={40} tone={danger ? 'danger' : 'primary'} />
      <View style={{ flex: 1, gap: 2 }}>
        {/* Navigation chrome (like the tab bar): capped so long words ("Attendance") never break mid-word at the largest sizes. */}
        <Text maxFontSizeMultiplier={DRAWER_LABEL_MAX_FONT_SCALE} style={{ color: danger ? t.danger : t.text, fontSize: font.md, fontWeight: '700' }}>{label}</Text>
        {value ? <Text style={{ color: t.textMuted, fontSize: font.xs, lineHeight: 16 }}>{value}</Text> : null}
      </View>
      {badge ? <CountBadge testID={`drawer-item-${k}-badge`} count={badge} border={t.bg} inline /> : null}
      {onPress && !danger ? <Icon name="chevronRight" size={14} color={t.textMuted} /> : null}
    </>
  );
  const style = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: spacing.md, minHeight: TOUCH_MIN + 8, paddingHorizontal: spacing.sm, borderRadius: radius.md };
  if (!onPress) {
    return (
      <View testID={`drawer-item-${k}`} accessible accessibilityLabel={value ? `${label}, ${value}` : label} style={style}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      testID={`drawer-item-${k}`}
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityState={{ busy: !!busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [style, { backgroundColor: pressed ? (danger ? t.dangerBg : t.primaryBg) : 'transparent' }]}
    >
      {body}
    </Pressable>
  );
}
