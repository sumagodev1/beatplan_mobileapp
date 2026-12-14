import { Tabs } from 'expo-router/js-tabs';
import { useTranslation } from 'react-i18next';
import { DrawerProvider } from '../../../ui/drawer';
import { FloatingTabBar } from '../../../ui/FloatingTabBar';
import { useTheme } from '../../../ui/theme';

/**
 * Four bottom tabs (Home, Today, Customers/Outlets, Sync) in a floating custom tab bar; everything else
 * (Profile, Attendance, Language, security, updates, About, Dev tools, Log out) lives in the drawer.
 * `profile` stays a route of this navigator (deep links, existing flows) but has no tab button.
 */
export default function TabsLayout() {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <DrawerProvider>
      <Tabs tabBar={(props) => <FloatingTabBar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: theme.bg } }}>
        <Tabs.Screen name="index" options={{ title: t('tabs.home') }} />
        <Tabs.Screen name="beat" options={{ title: t('tabs.beat') }} />
        <Tabs.Screen name="customers" options={{ title: t('tabs.customers') }} />
        <Tabs.Screen name="sync" options={{ title: t('tabs.sync') }} />
        <Tabs.Screen name="profile" options={{ title: t('tabs.profile') }} />
      </Tabs>
    </DrawerProvider>
  );
}
