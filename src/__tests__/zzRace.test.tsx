/**
 * PHASE10 N.12 — Start field work, own day positions (list mode) and the tracker wiring: check-in / start field
 * work start the background tracker (mock adapter) when the policy allows; samples land in the GPS buffer and go up
 * as batches; check-out stops it. en / hi / mr × light / dark for the new screens.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, api, repos, setGpsStoreForTests, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { MemorySampleStore } from '../core/tracking/buffer';
import { ApiError } from '../core/api/types';
import { saveTrackingWindow } from '../core/tracking/sink';
import FieldStart from '../app/(app)/field-start';
import MapScreen from '../app/(app)/map';
import PermissionCentre from '../app/(app)/permissions';
import { refusedBackgroundLocation, withoutCapabilities } from '../core/native/refused';
import { TrackingStatusCard } from '../ui/tracking';
import { useCapture } from '../ui/fieldwork';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockScheme }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));



const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const boot = (step: boolean): Bootstrap => ({ ...demoBootstrap, policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), startFieldWorkStep: step } } }) as Bootstrap;
const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 10, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const DAY = { id: 'd1', date: '2026-12-22', checkInAt: new Date(Date.now() - 3600_000).toISOString(), checkInLat: 19.9, checkInLng: 73.7, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1 };
let mocks: MockAdapters;
let store: MemorySampleStore;
let extras: Record<string, unknown> = {};

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  useLocalSearchParams.mockReturnValue({});
  mocks = createMockAdapters();
  setNativeAdapters(mocks);
  store = new MemorySampleStore();
  setGpsStoreForTests(store);
  extras = {};
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(true), trackingConfig: CONFIG });
  jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ ...DAY, syncStatus: 'SYNCED' } as never);
  jest.spyOn(repos.attendance, 'extras').mockImplementation(async () => extras as never);
});
afterEach(() => jest.useRealTimers());
afterAll(() => {
  setNativeAdapters(null);
  setGpsStoreForTests(null);
  return i18n.changeLanguage('en');
});

import * as sink from '../core/tracking/sink';
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
describe('zz races', () => {
  const closed = () => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ ...DAY, checkOutAt: new Date().toISOString(), syncStatus: 'SYNCED' } as never);
  };
  it('R1 check-out while a changed policy is being applied: nothing runs afterwards', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    expect((await mocks.background.status()).running).toBe(true);
    // the policy changes (sync); its re-decision is under way when the check-out runs
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
    const real = mocks.background.status.bind(mocks.background);
    let n = 0;
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => { go = r; });
    jest.spyOn(mocks.background, 'status').mockImplementation(async () => { n += 1; const s = await real(); if (n === 1) await gate; return s; });
    await act(async () => {
      const a = actions.syncTracking();
      while (n === 0) await tick();
      closed();
      const b = actions.syncTracking(); // what attendanceCheckOut calls at its end
      await Promise.race([b, tick(300)]);
      go();
      await Promise.all([a, b]);
    });
    const w = await sink.loadTrackingWindow();
    expect({ running: (await real()).running, windowActive: w.active, reason: useApp.getState().tracker.reason }).toEqual({ running: false, windowActive: false, reason: 'CHECKED_OUT' });
  });
  it('R2 in background the new options are refused: the tracker goes on, and the next foreground run gives them', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    const start = jest.spyOn(mocks.background, 'start').mockRejectedValueOnce(new Error('Foreground service cannot be started when the application is in the background'));
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
    await act(async () => { await actions.syncTracking(); });
    expect(useApp.getState().tracker).toMatchObject({ running: true, reason: null });
    expect((await sink.loadTrackingWindow()).active).toBe(true);
    await act(async () => { await actions.syncTracking(); });
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]![0]).toMatchObject({ accuracy: 'HIGH' });
    expect(useApp.getState().tracker).toMatchObject({ running: true, error: null });
  });
  it('R3 a missing limit starts nothing by itself; mode DISABLED stops; DISABLED -> PERIODIC and GEOFENCE -> PERIODIC start', async () => {
    useApp.setState({ bootstrap: boot(false) });
    const start = jest.spyOn(mocks.background, 'start');
    const run = async (c: unknown) => { useApp.setState({ trackingConfig: c as never }); await act(async () => { await actions.syncTracking(); }); return (await mocks.background.status()).running; };
    expect(await run(null)).toBe(false);
    expect(await run({ ...CONFIG, mode: 'DISABLED', accuracyThresholdM: null })).toBe(false);
    expect(await run({ ...CONFIG, consent: { ...CONFIG.consent, accepted: false }, accuracyThresholdM: null })).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(await run({ ...CONFIG, mode: 'GEOFENCE' })).toBe(true);
    expect(await run({ ...CONFIG, accuracyThresholdM: null })).toBe(true);
    expect(start.mock.calls.map((c) => [c[0].mode, c[0].accuracy])).toEqual([['GEOFENCE', 'BALANCED'], ['PERIODIC', 'HIGH']]);
    expect(await run({ ...CONFIG, mode: 'DISABLED' })).toBe(false);
    closed();
    expect(await run({ ...CONFIG, accuracyThresholdM: null })).toBe(false);
  });
});
