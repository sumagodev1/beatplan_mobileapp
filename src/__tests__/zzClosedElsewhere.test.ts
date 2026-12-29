/**
 * Phase 11 (owner's phone, 2026-12-29: MIUI ended the app for 8.55 % CPU with the screen off): what the app does behind
 * the screen. Real migrations and engine (node:sqlite), mock server; every server call and every statement is counted.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, repos, useApp } from '../core/app';
import { getDb } from '../core/db/database';
import { demoBootstrap } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { deliverSamples, onBackgroundError, onBackgroundSamples, resetBackgroundHub } from '../core/native/backgroundHub';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { trackingStore } from '../core/tracking/sink';
import { stopApp } from '../testing/stopApp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
const mockNet: { cb: ((s: unknown) => void) | null } = { cb: null };
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn((cb: (s: unknown) => void) => { mockNet.cb = cb; return () => undefined; }) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.setTimeout(30_000);

const CONFIG: TrackingConfig = {
  mode: 'LIVE', periodicMinutes: 20, liveSeconds: 60, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const point = (): BackgroundSample => ({ t: new Date().toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: null, heading: null, isMock: false, battery: 80, provider: 'expo' });
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const os = { registered: false };
const calls: string[] = [];
let restoreApi: (() => void)[] = [];
let statements = 0;
let renders = 0;
/** The answer of the next calls of a method (else the mock server's). */
const answers = new Map<string, () => Promise<unknown>>();

beforeAll(async () => {
  resetBackgroundHub();
  setNativeAdapters({
    ...createMockAdapters(),
    background: {
      provider: 'expo', start: async () => { os.registered = true; }, stop: async () => { os.registered = false; }, status: async () => ({ running: os.registered, provider: 'expo' }),
      onSamples: onBackgroundSamples, onError: onBackgroundError,
    } as never,
  });
  const bag = api as unknown as Record<string, unknown>;
  for (const k of Object.keys(bag).filter((n) => typeof bag[n] === 'function')) {
    const fn = bag[k] as (...a: unknown[]) => unknown;
    bag[k] = (...a: unknown[]) => { calls.push(k); return answers.get(k)?.() ?? fn(...a); };
    restoreApi.push(() => { bag[k] = fn; });
  }
  await AsyncStorage.clear();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  jest.spyOn(repos.attendance, 'forDate').mockImplementation(async () => ({ id: 'd1', date: '2026-12-22', checkInAt: new Date(Date.now() - 3_600_000).toISOString(), checkInLat: 1, checkInLng: 1, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' }) as never);
  jest.spyOn(repos.attendance, 'extras').mockResolvedValue({} as never);
  const db = (await getDb()) as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const k of ['runAsync', 'getFirstAsync', 'getAllAsync', 'execAsync']) {
    const fn = db[k]!.bind(db);
    db[k] = (...a: unknown[]) => { statements += 1; return fn(...a); };
  }
  useApp.subscribe(() => { renders += 1; });
});
afterAll(async () => {
  restoreApi.forEach((f) => f());
  restoreApi = [];
  await stopApp();
  setNativeAdapters(null);
});
const reset = () => { calls.length = 0; statements = 0; renders = 0; };
beforeEach(async () => {
  answers.clear();
  answers.set('trackingConfig', async () => CONFIG);
  answers.set('trackingBatch', async () => ({ received: 1, stored: 1, active: true, inactiveReason: null }));
  actions.onAppState('active');
  useApp.setState({ online: true, gate: null, trackingConfig: CONFIG, bootstrap: { ...useApp.getState().bootstrap!, policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), startFieldWorkStep: false } } } as never });
  await actions.syncTracking();
  await actions.uploadGps(true);
  await settle();
  reset();
});


it.each([['control: the day stays open', false], ['the server closed the day (automatic check-out, web)', true]])('behind the screen; %s', async (_n, closed) => {
  const open = { id: 'd1', date: '2026-12-22', checkInAt: new Date(Date.now() - 3_600_000).toISOString(), checkInLat: 1, checkInLng: 1, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' };
  // the pull is what brings the closed day to the phone
  jest.spyOn(repos.attendance, 'forDate').mockImplementation(async () => ({ ...open, checkOutAt: closed && calls.includes('syncPull') ? new Date().toISOString() : null }) as never);
  answers.set('trackingBatch', async () => (closed ? { received: 1, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' } : { received: 1, stored: 1, active: true, inactiveReason: null }));
  actions.onAppState('background');
  await settle();
  reset();
  expect(os.registered).toBe(true);
  const real = Date.now;
  let on = 0;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => real() + on);
  for (let i = 0; i < 4; i++) {
    on += 16 * 60_000;
    await actions.foregroundTick(); // Android runs the minute timer with each position
    await deliverSamples([{ ...point(), t: new Date(real() + on).toISOString() }]);
    await settle();
  }
  clock.mockRestore();
  console.log(calls.join(','));
  expect(os.registered).toBe(!closed);
});
