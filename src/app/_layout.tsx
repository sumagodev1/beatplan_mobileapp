import { useEffect, useState } from 'react';
import { Stack, router, usePathname, useSegments, useUnstableGlobalHref } from 'expo-router';
import { applyStatusBar } from '../ui/statusBar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { getLocales } from 'expo-localization';
import i18n, { initI18n, pickInitialLanguage } from '../i18n';
import { actions, LIVE_API_BLOCKED_ON_WEB, useApp } from '../core/app';
import { Text, View } from 'react-native';
import { Body, Title } from '../ui/components';
import { spacing, useTheme } from '../ui/theme';
import { KEYS, kv } from '../core/storage';
import * as SplashScreen from 'expo-splash-screen';
import { BootScreen } from '../ui/BootScreen';
import { PushToast } from '../ui/pushToast';
import { usePushLanding } from '../ui/pushLanding';
import { coverContent, forgetLockedScreen, gateRedirect, pushClear, rememberLockedScreen } from '../ui/gateRoute';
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
        // Review of 5f6e767 (3): a start that threw would leave "checking" for ever: while the session is not known,
        // the splash says the storage could not be read and offers to try again.
        if (useApp.getState().session === 'unknown') useApp.setState({ storageUnavailable: true });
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
  const storageUnavailable = useApp((s) => s.storageUnavailable);
  const covered = useApp((s) => s.covered);
  const orgKnown = useApp((s) => !!s.orgCode);
  const segments = useSegments();
  const top = segments[0] as string | undefined;
  const pathname = usePathname();
  // Review of da06dd6 (1): the whole href (query parameters too: /customer-new?id=c7 is that record's edit screen)
  const href = useUnstableGlobalHref();

  // PHASE10 §5: a push link waits for the session, lock and gates, then for the app proper (sim run 2 H4); opens once.
  const needsProfileConfirm = useApp((s) => s.needsProfileConfirm);
  const clear = pushClear({ gate, session, locked, notice, storageUnavailable, needsProfileConfirm });
  usePushLanding(clear);

  useEffect(() => {
    const to = gateRedirect({ gate, session, locked, notice, storageUnavailable, orgKnown }, top);
    // F8: the screen inside the app the lock replaces opens again after the unlock
    if (to === '/unlock' && top === '(app)') rememberLockedScreen(pathname === '/' ? null : href);
    if (session !== 'signedIn') forgetLockedScreen();
    if (to) router.replace(to as never);
  }, [gate, session, top, locked, notice, storageUnavailable, orgKnown, pathname, href]);

  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      {clear ? <PushToast /> : null}
      {coverContent({ gate, session, locked, notice, storageUnavailable, covered }, top) ? <ContentCover /> : null}
    </>
  );
}

/** F5: an opaque cover over everything (the app's name only) while the content must not be seen. */
function ContentCover() {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View testID="content-cover" accessibilityElementsHidden={false} accessibilityLabel={t('common.appName')} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.bg }}>
      <Text style={{ fontSize: 30, fontWeight: '800', color: theme.primaryText }}>{t('common.appName')}</Text>
    </View>
  );
}
