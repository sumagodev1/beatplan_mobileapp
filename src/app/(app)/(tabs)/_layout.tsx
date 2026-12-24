import { Tabs } from 'expo-router/js-tabs';
import { useTranslation } from 'react-i18next';
import { DrawerProvider } from '../../../ui/drawer';
import { FloatingTabBar } from '../../../ui/FloatingTabBar';
import { useTheme } from '../../../ui/theme';
import { useApp } from '../../../core/app';
import { isScreenEnabled } from '../../../core/modules';
import { isScreenAllowed } from '../../../core/authz';
import { isNavScreenAllowed } from '../../../ui/navItems';

/**
 * Up to four bottom tabs (server navigation, PHASE4_CONTRACT §8; default Home, Today, Customers/Outlets, Sync —
 * module- and permission-gated) in a floating custom tab bar; everything else
 * (Profile, Attendance, Language, security, updates, About, Dev tools, Log out) lives in the drawer.
 * `profile` stays a route of this navigator (deep links, existing flows) but has no tab button.
 * Tabs of modules the organization has not enabled are hidden (href: null); the route still exists so a deep
 * link shows the "module not enabled" state instead of a crash (ModuleGate).
 */
export default function TabsLayout() {
  const { t } = useTranslation();
  const theme = useTheme();
  const boot = useApp((s) => s.bootstrap);
  // Module off or no permission (PHASE4): no link to it; a deep link shows the module / permission state instead.
  const hidden = (name: string) => (isScreenEnabled(boot?.modules, name) && isScreenAllowed(boot, name) ? {} : { href: null });
  return (
    <DrawerProvider>
      <Tabs tabBar={(props) => <FloatingTabBar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: theme.bg } }}>
        <Tabs.Screen name="index" options={{ title: t('tabs.home') }} />
        <Tabs.Screen name="beat" options={{ title: t('tabs.beat'), ...hidden('beat') }} />
        <Tabs.Screen name="customers" options={{ title: t('tabs.customers'), ...hidden('customers') }} />
        {/* PHASE10 §11.1 manager tabs (Team, Approvals); hidden without the permission / a team. */}
        <Tabs.Screen name="team" options={{ title: t('tabs.team'), ...(isNavScreenAllowed('team', boot) ? {} : { href: null }) }} />
        <Tabs.Screen name="inbox" options={{ title: t('tabs.approvals'), ...(isNavScreenAllowed('approvals', boot) ? {} : { href: null }) }} />
        <Tabs.Screen name="sync" options={{ title: t('tabs.sync') }} />
        <Tabs.Screen name="profile" options={{ title: t('tabs.profile') }} />
      </Tabs>
    </DrawerProvider>
  );
}
