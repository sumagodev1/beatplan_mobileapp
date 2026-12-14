import { Tabs } from 'expo-router';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useApp } from '../../../core/app';
import { useTheme } from '../../../ui/theme';

import type { ColorValue } from 'react-native';
function icon(glyph: string) {
  function TabIcon({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 20 }}>{glyph}</Text>;
  }
  return TabIcon;
}

export default function TabsLayout() {
  const { t } = useTranslation();
  const theme = useTheme();
  const attention = useApp((s) => s.counts.pending + s.counts.failed + s.counts.conflicts);
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: theme.primary, headerShown: false, tabBarLabelStyle: { fontSize: 12 } }}>
      <Tabs.Screen name="index" options={{ title: t('tabs.home'), tabBarIcon: icon('⌂'), tabBarButtonTestID: 'tab-home' }} />
      <Tabs.Screen name="beat" options={{ title: t('tabs.beat'), tabBarIcon: icon('☰'), tabBarButtonTestID: 'tab-beat' }} />
      <Tabs.Screen name="customers" options={{ title: t('tabs.customers'), tabBarIcon: icon('⚑'), tabBarButtonTestID: 'tab-customers' }} />
      <Tabs.Screen
        name="sync"
        options={{ title: t('tabs.sync'), tabBarIcon: icon('⇅'), tabBarBadge: attention > 0 ? attention : undefined, tabBarButtonTestID: 'tab-sync' }}
      />
      <Tabs.Screen name="profile" options={{ title: t('tabs.profile'), tabBarIcon: icon('☺'), tabBarButtonTestID: 'tab-profile' }} />
    </Tabs>
  );
}
