import { useEffect, useState } from 'react';
import { Stack, router, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { I18nextProvider } from 'react-i18next';
import { getLocales } from 'expo-localization';
import i18n, { initI18n, pickInitialLanguage } from '../i18n';
import { actions, useApp } from '../core/app';
import { KEYS, kv } from '../core/storage';
import { ActivityIndicator, View } from 'react-native';

export default function RootLayout() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const stored = await kv.getItem(KEYS.language);
        initI18n(pickInitialLanguage(stored, getLocales().map((l) => l.languageCode)));
        await actions.start();
      } catch (e) {
        console.error('[boot] startup failed', e);
      } finally {
        setReady(true);
      }
      void actions.checkGate();
    })();
  }, []);

  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider>
        <StatusBar style="auto" />
        {ready ? (
          <Gatekeeper />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator size="large" />
          </View>
        )}
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

/** Global redirects: force update / maintenance can arrive at ANY time (launch, foreground, API error). */
function Gatekeeper() {
  const gate = useApp((s) => s.gate);
  const session = useApp((s) => s.session);
  const segments = useSegments();
  const top = segments[0];

  useEffect(() => {
    if (gate?.kind === 'FORCE_UPDATE' && top !== 'update-required') router.replace('/update-required');
    else if (gate?.kind === 'MAINTENANCE' && top !== 'maintenance') router.replace('/maintenance');
    else if (session === 'signedOut' && top === '(app)') router.replace('/(auth)/org-code');
  }, [gate, session, top]);

  return <Stack screenOptions={{ headerShown: false }} />;
}
