import { Redirect, Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useApp } from '../../core/app';

export default function AppLayout() {
  const { t } = useTranslation();
  const session = useApp((s) => s.session);
  if (session === 'signedOut') return <Redirect href="/(auth)/org-code" />;
  return (
    <Stack screenOptions={{ headerBackTitle: t('common.back') }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="visit/[id]" options={{ title: t('visit.title') }} />
      <Stack.Screen name="attendance" options={{ title: t('attendance.title') }} />
      <Stack.Screen name="customer-new" options={{ title: t('customers.newTitle') }} />
    </Stack>
  );
}
