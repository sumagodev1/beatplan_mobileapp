/**
 * Phase 11 (emulator run on 230ef76, Android 13+): nobody was asked for the notification permission, so the notice of
 * the running recording stayed hidden; and a changed policy that needs a new consent stopped tracking without a word on
 * Home. Real screens and store (node:sqlite), mock server and device.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import Home from '../app/(app)/(tabs)/index';
import AttendanceScreen from '../app/(app)/attendance/index';
import { actions, api, engine, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { getDb } from '../core/db/database';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { createMockAdapters, type MockAdapters, type MockPermissions } from '../core/native/mocks';
import { refreshPermissions } from '../core/native/permissionStore';
import { setNativeAdapters } from '../core/native/registry';
import { KEYS } from '../core/storage';
import i18n from '../i18n';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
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
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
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
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 15, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h1', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const CHANGED: TrackingConfig = { ...CONFIG, active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { ...CONFIG.consent, policyHash: 'h2', accepted: false, acceptedAt: null } };
const LOC = { lat: 19.99, lng: 73.78, accuracyM: 10, isMock: false };
const realOS = Platform.OS;
let mocks: MockAdapters;
let config: TrackingConfig;
const perms = () => mocks.permissions as MockPermissions;
const settle = (ms = 100) => act(async () => new Promise((r) => setTimeout(r, ms)));
const recording = () => act(async () => {
  await actions.attendanceCheckIn(LOC);
  await actions.syncTracking();
});

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
}, 60_000);
afterAll(async () => {
  await stopApp();
  setNativeAdapters(null);
});
beforeEach(async () => {
  cleanup();
  Platform.OS = 'android';
  config = CONFIG;
  mocks = createMockAdapters();
  setNativeAdapters(mocks);
  // Android 13: "denied" although the app never asked
  perms().set('notifications', { state: 'denied', canAskAgain: true });
  jest.spyOn(api, 'trackingConfig').mockImplementation(async () => config);
  jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => ({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }) as never);
  // a sync the previous case started (afterLocalWrite, not awaited) ends first: else it brings that case's check-in back
  useApp.setState({ online: false });
  await engine.whenIdle(15_000);
  for (let i = 0; i < 150 && useApp.getState().syncing; i++) await new Promise((r) => setTimeout(r, 100));
  const d = await getDb();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
  await AsyncStorage.multiRemove([KEYS.trackingNoticeAsked, KEYS.permissionsRationaleSeen, KEYS.pushRationaleDone]);
  const b = useApp.getState().bootstrap!;
  useApp.setState({ online: true, consentStale: false, trackingConfig: CONFIG, bootstrap: { ...b, policy: { ...b.policy, attendance: { ...(b.policy?.attendance as object), startFieldWorkStep: false, selfieRequired: false } } } as never });
  await actions.syncTracking();
  await refreshPermissions();
  router.push.mockClear();
});
afterEach(() => {
  Platform.OS = realOS;
  jest.restoreAllMocks();
});
const pressCheckIn = async () => {
  render(<AttendanceScreen />);
  const button = await screen.findByTestId('attendance-check-in', {}, { timeout: 5000 });
  await act(async () => { fireEvent.press(button); });
};
const sheet = () => screen.queryByTestId('perm-sheet-primary-notifications');

it('check-in: explained and asked before recording starts; the check-in goes on after the answer', async () => {
  const start = jest.spyOn(mocks.background, 'start');
  await pressCheckIn();
  expect(await screen.findByTestId('perm-sheet-primary-notifications')).toBeTruthy();
  expect(screen.getByText(new RegExp(i18n.t('perm.why.trackingNotice').slice(0, 40)))).toBeTruthy();
  expect(start).not.toHaveBeenCalled(); // nothing recorded yet
  await act(async () => fireEvent.press(sheet()!));
  await waitFor(() => expect(useApp.getState().tracker.running).toBe(true));
  expect(perms().requests).toContain('notifications');
});

it('allowed while recording already runs: started again in place, so the notice shows without an app restart', async () => {
  await recording();
  expect(useApp.getState().tracker.running).toBe(true);
  const start = jest.spyOn(mocks.background, 'start');
  const stop = jest.spyOn(mocks.background, 'stop');
  perms().set('notifications', { state: 'granted', canAskAgain: true });
  await act(async () => void (await refreshPermissions())); // also after a visit to the phone's settings
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1), { timeout: 3000 });
  expect(stop).not.toHaveBeenCalled();
});

it.each(['Not now', 'refused'] as const)('%s: the check-in and the recording go on; not asked again', async (how) => {
  useApp.setState({ online: false }); // no sync brings the first check-in back in between
  jest.spyOn(perms(), 'request').mockResolvedValue({ state: 'denied', canAskAgain: true });
  await pressCheckIn();
  await screen.findByTestId('perm-sheet-primary-notifications');
  await act(async () => fireEvent.press(how === 'refused' ? sheet()! : screen.getByTestId('perm-sheet-cancel-notifications')));
  await waitFor(() => expect(useApp.getState().tracker.running).toBe(true));
  screen.unmount();
  const d = await getDb();
  await d.runAsync('DELETE FROM attendance', []);
  await pressCheckIn();
  await settle(300);
  expect(sheet()).toBeNull();
});

it('iPhone: no such question at the check-in', async () => {
  Platform.OS = 'ios';
  await pressCheckIn();
  await settle(300);
  expect(sheet()).toBeNull();
});

it('Home: "never asked" on Android 13 counts as not asked → the card with the reason; after the question it is gone', async () => {
  jest.spyOn(perms(), 'request').mockResolvedValue({ state: 'denied', canAskAgain: true });
  render(<Home />);
  expect(await screen.findByTestId('home-push-rationale')).toBeTruthy();
  expect(screen.getByTestId('home-push-tracking')).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByTestId('home-push-allow')));
  await settle();
  expect(screen.queryByTestId('home-push-rationale')).toBeNull();
});

describe('a changed policy that needs a new consent', () => {
  it('Home says at once that nothing is recorded and opens the notice; gone after the acceptance', async () => {
    await recording();
    render(<Home />);
    await settle();
    expect(screen.queryByTestId('home-tracking-consent')).toBeNull();
    config = CHANGED;
    await act(async () => void (await actions.refreshTrackingConfig()));
    expect(await screen.findByTestId('home-tracking-consent')).toHaveTextContent(i18n.t('tracking.consentAgain'));
    await waitFor(() => expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'CONSENT_REQUIRED' }));
    fireEvent.press(screen.getByTestId('home-tracking-consent'));
    expect(router.push).toHaveBeenCalledWith('/(app)/location-disclosure?from=action');
    config = CONFIG;
    await act(async () => void (await actions.refreshTrackingConfig()));
    expect(screen.queryByTestId('home-tracking-consent')).toBeNull();
  });
  it.each([
    ['the server refuses the points (403)', async () => { throw new ApiError('CONSENT_REQUIRED', 'x', false, undefined, 403); }],
    ['the server says tracking is off', async (b: { samples: unknown[] }) => ({ received: b.samples.length, stored: 0, active: false, inactiveReason: 'CONSENT_REQUIRED' })],
  ] as const)('learned from the upload, also behind the screen: %s → recording stops', async (_n, answer) => {
    await recording();
    await settle();
    await act(async () => actions.syncNow(true)); // the check-in is on the server, so the points may go
    config = CHANGED;
    const batch = jest.spyOn(api, 'trackingBatch').mockImplementation(answer as never);
    batch.mockClear(); // what was sent before the change does not count
    actions.onAppState('background');
    await act(async () => {
      await mocks.background.emitSamples(1, new Date(Date.now() + 15 * 60_000)); // the next one that is due (P11-M106)
      await actions.uploadGps(true);
    });
    expect(batch).toHaveBeenCalled();
    await waitFor(() => expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'CONSENT_REQUIRED' }), { timeout: 3000 });
    actions.onAppState('active');
    await settle();
  });
});
