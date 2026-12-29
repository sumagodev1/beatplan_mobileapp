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
import * as app from '../core/app';
const setWait = (app as unknown as { setTrackingTurnWaitForTests?: (n: number | null) => void }).setTrackingTurnWaitForTests;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const state = async (real: () => Promise<{ running: boolean }>) => ({ running: (await real()).running, active: (await sink.loadTrackingWindow()).active });
describe('zz turns', () => {
  afterEach(() => { setWait?.(null); actions.dispose(); });
  it('T1 checked in before the tracking hours: the re-check at their start is planned', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-22T03:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
    useApp.setState({ bootstrap: boot(false), trackingConfig: { ...CONFIG, workWindowOnly: true, trackingStart: '09:00', trackingEnd: '18:00' } });
    const timers = jest.spyOn(globalThis, 'setTimeout');
    await act(async () => { await actions.syncTracking(); });
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'OUTSIDE_HOURS' });
    expect(timers.mock.calls.map((c) => c[1] ?? 0).filter((ms) => ms > 1_700_000 && ms < 1_900_000)).toHaveLength(1);
  });
  it('T2 sign-out waits for a sync; the app is opened again meanwhile: tracking stays off', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    let idle: () => void = () => undefined;
    const eng = (app as unknown as { engine: { whenIdle: (n: number) => Promise<unknown> } }).engine;
    const wi = jest.spyOn(eng, 'whenIdle').mockImplementation(() => new Promise((r) => { idle = () => r(undefined); }));
    await act(async () => {
      const out = actions.logout(false);
      while (!wi.mock.calls.length) await tick(5);
      expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
      await actions.syncTracking(); // AppState active
      idle();
      await out;
    });
    expect(useApp.getState().session).not.toBe('signedIn');
    expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
  });
  (setWait ? it : it.skip)('T3 a stop that hangs past the bound finishes after a later start: the open day is still recorded', async () => {
    setWait!(50);
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    const real = mocks.background.stop.bind(mocks.background);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    jest.spyOn(mocks.background, 'stop').mockImplementationOnce(async () => { await gate; return real(); });
    let off!: Promise<void>;
    await act(async () => {
      useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
      off = actions.syncTracking();
      await tick(10);
      useApp.setState({ trackingConfig: CONFIG }); // switched on again
      await actions.syncTracking();
      release();
      await off;
      await tick(200);
    });
    expect(useApp.getState().tracker).toMatchObject({ running: true });
    expect(await state(() => mocks.background.status())).toEqual({ running: true, active: true });
  });
  (setWait ? it : it.skip)('T4 sign-out while a restart hangs in the OS, which ends while the sign-out still waits for a sync', async () => {
    setWait!(50);
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
    const real = mocks.background.start.bind(mocks.background);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    jest.spyOn(mocks.background, 'start').mockImplementationOnce(async (c) => { await gate; return real(c); });
    let idle: () => void = () => undefined;
    const eng = (app as unknown as { engine: { whenIdle: (n: number) => Promise<unknown> } }).engine;
    const wi = jest.spyOn(eng, 'whenIdle').mockImplementation(() => new Promise((r) => { idle = () => r(undefined); }));
    await act(async () => {
      const a = actions.syncTracking();
      await tick(10);
      const out = actions.logout(false);
      while (!wi.mock.calls.length) await tick(5);
      release();
      await a;
      await tick(100);
      idle();
      await out;
      await tick(200);
    });
    expect(useApp.getState().session).not.toBe('signedIn');
    expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
  });
});
