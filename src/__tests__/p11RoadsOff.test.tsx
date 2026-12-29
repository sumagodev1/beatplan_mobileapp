/**
 * P11-MAP7 (owner, 2026-12-29): Google Roads is skipped for now — the code ships switched off (the server answers
 * `available: false`, as the sample data does). Then nobody is ever asked: no Home card, no profile/settings entry, no
 * waiting no at sign-out, no answer sent and no points carrying one. Only the state itself is read (that is how the
 * phone learns it is off).
 */
import { act, render, screen } from '@testing-library/react-native';
import { actions, api, useApp } from '../core/app';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n from '../i18n';
import { pendingWorkList } from '../ui/logout';
import { asksRouteSharing, ROUTE_TEXT_VERSION, routeNoWaiting, showsRouteSharing, type RouteSharing } from '../core/tracking/routeSharing';
import Settings from '../app/(app)/settings';
import Home from '../app/(app)/(tabs)/index';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- a jest.mock factory runs before imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.setTimeout(30_000);
const OFF: RouteSharing = { available: false, textVersion: ROUTE_TEXT_VERSION, accepted: null, at: null };

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
}, 60_000);
afterAll(stopApp);

describe('Roads switched off', () => {
  it('the sample server says it is off; after start, sync and points nobody is asked and nothing is answered', async () => {
    const answer = jest.spyOn(api, 'answerRouteSharing');
    const batches = jest.spyOn(api, 'trackingBatch');
    useApp.setState({ online: true, trackingConfig: useApp.getState().trackingConfig ?? (await api.trackingConfig()) });
    await actions.refreshRouteSharing();
    expect(useApp.getState().routeSharing).toEqual(OFF);
    expect(asksRouteSharing(useApp.getState().routeSharing)).toBe(false);
    expect(showsRouteSharing(useApp.getState().routeSharing)).toBe(false);
    await actions.syncNow(true);
    await actions.uploadGps(true);
    expect(answer).not.toHaveBeenCalled();
    for (const [b] of batches.mock.calls) expect(b).not.toHaveProperty('routeSharingNo');
    expect(await routeNoWaiting()).toBe(false);
    expect((await actions.pendingWork()).routeNo).toBeUndefined();
    expect(pendingWorkList(i18n.t, await actions.pendingWork())).not.toContain(i18n.t('pendingWork.routeNo'));
  });

  it.each(['en', 'hi', 'mr'])('%s: no card on Home, no entry in the settings', async (lng) => {
    await act(async () => void (await i18n.changeLanguage(lng)));
    useApp.setState({ routeSharing: OFF });
    const home = render(<Home />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(screen.queryByTestId('home-route-sharing')).toBeNull();
    home.unmount();
    render(<Settings />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(screen.queryByTestId('settings-route-sharing')).toBeNull();
    expect(screen.queryByText(i18n.t('routeSharing.title'))).toBeNull();
    await act(async () => void (await i18n.changeLanguage('en')));
  });
});
