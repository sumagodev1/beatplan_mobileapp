import { useEffect, useState } from 'react';
import { Stack, router, useSegments, type Href } from 'expo-router';
import { applyStatusBar } from '../ui/statusBar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { getLocales } from 'expo-localization';
import i18n, { initI18n, pickInitialLanguage } from '../i18n';
import { actions, LIVE_API_BLOCKED_ON_WEB, useApp } from '../core/app';
import { View } from 'react-native';
import { Body, Title } from '../ui/components';
import { spacing, useTheme } from '../ui/theme';
import { KEYS, kv } from '../core/storage';
import * as SplashScreen from 'expo-splash-screen';
import { BootScreen } from '../ui/BootScreen';
import { PushToast } from '../ui/pushToast';
import { gateBlocks } from '../core/version/versionPolicy';
// PHASE10 §2.2: the background location task must be defined at module top level (headless start after a kill).
import '../core/tracking/task';
import { setMockFileResolver } from '../core/native/registry';
import { assetMockFiles } from '../core/native/mockAssets';

// Simulated camera / signature (Developer tools, simulator) use the bundled test files.
setMockFileResolver(assetMockFiles);

// Keep the native splash until the JS boot screen (identical artwork) is on screen — no white flash.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);
SplashScreen.setOptions({ duration: 250, fade: true });

export default function RootLayout() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Simulator M6: one imperative owner of the status bar (a declarative <StatusBar> here would reset every
    // screen's choice whenever the root re-renders); screens set theirs on focus.
    applyStatusBar('auto');
    SplashScreen.hide();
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
        {ready && LIVE_API_BLOCKED_ON_WEB ? (
          <WebLiveBlocked />
        ) : ready ? (
          <Gatekeeper />
        ) : (
          <BootScreen />
        )}
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

/** Live server + web browser: tokens would sit in plain browser storage, so the web build only runs in mock mode. */
function WebLiveBlocked() {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    // Rendered outside any navigator, so it cannot use <Screen> (focus-driven status bar).
    <View testID="web-live-blocked" style={{ flex: 1, padding: spacing.lg, gap: spacing.md, backgroundColor: theme.bg }}>
      <Title>{t('gate.webLiveTitle')}</Title>
      <Body>{t('gate.webLiveBody')}</Body>
    </View>
  );
}

/**
 * Global redirects — these can arrive at ANY time (launch, foreground, API error, sync):
 * force update / maintenance → account / device state screens → biometric lock → signed out.
 */
function Gatekeeper() {
  const gate = useApp((s) => s.gate);
  const session = useApp((s) => s.session);
  const locked = useApp((s) => s.locked);
  const notice = useApp((s) => s.authNotice);
  const segments = useSegments();
  const top = segments[0] as string | undefined;

  // PHASE10 §5: a push link waits for the session, lock and gates; then it opens (once).
  const pushNav = useApp((s) => s.pushNav);
  const needsProfileConfirm = useApp((s) => s.needsProfileConfirm);
  const clear = session === 'signedIn' && !locked && !gateBlocks(gate) && !notice && !needsProfileConfirm;
  useEffect(() => {
    if (clear) void actions.resumePushOpen().catch(() => null);
  }, [clear]);
  useEffect(() => {
    if (!pushNav || !clear) return;
    actions.clearPushNav();
    router.push((pushNav.params ? { pathname: pushNav.pathname, params: pushNav.params } : pushNav.pathname) as Href);
  }, [pushNav, clear]);

  useEffect(() => {
    if (gate?.kind === 'FORCE_UPDATE' && top !== 'update-required') router.replace('/update-required');
    else if (gate?.kind === 'MAINTENANCE' && top !== 'maintenance') router.replace('/maintenance');
    else if (notice && top !== 'account-state' && top !== undefined) router.replace('/account-state');
    else if (session === 'signedIn' && locked && top !== 'unlock' && top !== undefined) router.replace('/unlock');
    else if (session === 'signedOut' && (top === '(app)' || top === 'unlock')) router.replace('/(auth)/org-code');
    // Simulator M2: the block was lifted (foreground re-check, retry): leave the gate screen.
    else if (!gateBlocks(gate) && (top === 'update-required' || top === 'maintenance')) router.replace('/');
  }, [gate, session, top, locked, notice]);

  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      {clear ? <PushToast /> : null}
    </>
  );
}
