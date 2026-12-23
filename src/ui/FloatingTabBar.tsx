import { Pressable, Text, View } from 'react-native';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { useTranslation } from 'react-i18next';
import { useApp } from '../core/app';
import { attentionTotal } from '../core/sync/types';
import { Icon } from './icons';
import { resolveNavigation } from './navItems';
import { font, radius, shadow, spacing, TOUCH_MIN, useTheme } from './theme';

/** Widest a single tab grows when only 2–3 tabs are left (modules switched off), so the bar stays balanced. */
const TAB_MAX_WIDTH = 140;

/**
 * Floating pill tab bar: detached from the screen edges (16 pt margin, bottom safe-area aware), white, large
 * radius, soft shadow. Active tab = filled brand rounded square with a white icon + label; inactive = grey.
 * Rendered in-flow (not absolutely positioned) so no screen content can ever hide behind it.
 */
export function FloatingTabBar({ state, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // Alert badge: work on hold (feature / subscription off) is not counted (M-M1); it is shown in the Sync centre.
  const attention = useApp((s) => attentionTotal(s.counts));
  const focusedName = state.routes[state.index]?.name;
  const boot = useApp((s) => s.bootstrap);
  // Server navigation (PHASE4_CONTRACT §8), filtered by permissions and enabled modules (PHASE3_CONTRACT §4); static
  // layout when the bootstrap has none. At most 4 tabs; the rest is in the drawer.
  const routes = resolveNavigation(boot).tabs.map((item) => ({ item, route: state.routes.find((r) => r.name === item.tab) })).filter((x) => x.route);

  return (
    <View style={{ backgroundColor: t.bg, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: Math.max(insets.bottom, spacing.md) }}>
      <View
        accessibilityRole="tablist"
        style={{ flexDirection: 'row', justifyContent: 'center', backgroundColor: t.surface, borderRadius: radius.xl + 4, padding: spacing.xs + 2, gap: spacing.xs, ...shadow(t, 'float') }}
      >
        {routes.map(({ item, route }, i) => {
          const focused = route!.name === focusedName;
          const label = tr(item.labelKey);
          const badge = item.key === 'sync' && attention > 0 ? attention : 0;
          const onPress = () => {
            const event = emitter.emit({ type: 'tabPress', target: route!.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) navigateToTab(route!.key);
          };
          const a11y = [label, badge ? tr('tabs.badge', { count: badge }) : null, tr('tabs.position', { n: i + 1, total: routes.length })].filter(Boolean).join(', ');
          return (
            <Pressable
              key={route!.key}
              testID={item.testID}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={a11y}
              onPress={onPress}
              onLongPress={() => emitter.emit({ type: 'tabLongPress', target: route!.key })}
              style={({ pressed }) => ({
                flex: 1, maxWidth: routes.length < 4 ? TAB_MAX_WIDTH : undefined, minHeight: TOUCH_MIN + 10, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center',
                paddingVertical: spacing.xs + 2, paddingHorizontal: 2, gap: 2,
                backgroundColor: focused ? t.hero : pressed ? t.primaryBg : 'transparent',
              })}
            >
              <View>
                <Icon name={item.icon} size={22} color={focused ? t.onHero : t.textMuted} />
                {badge ? (
                  // Simulator round 4 L2: the number keeps its size at any text size (it is in the tab's label) — never cut.
                  <View testID="tab-sync-badge" style={{ position: 'absolute', top: -6, right: -12, minWidth: 18, minHeight: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: t.danger, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: focused ? t.hero : t.surface }}>
                    <Text testID="tab-sync-badge-text" allowFontScaling={false} numberOfLines={1} style={{ color: t.onDanger, fontSize: 10, lineHeight: 12, fontWeight: '800' }}>{badge > 99 ? '99+' : badge}</Text>
                  </View>
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                maxFontSizeMultiplier={1.3}
                style={{ color: focused ? t.onHero : t.textMuted, fontSize: font.xs, lineHeight: 16, fontWeight: focused ? '700' : '600', maxWidth: '100%' }}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
