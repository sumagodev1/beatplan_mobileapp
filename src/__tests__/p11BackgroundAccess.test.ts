/**
 * Phase 11: with the minute timer silent behind the screen, the upload of positions is what hears that the access
 * ended. LIVE HTTP client and interceptor against a fake fetch; the positions come as the system delivers them.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { KEYS } from '../core/storage';

type Reply = { status: number; body: unknown };
const ok = (data: unknown): Reply => ({ status: 200, body: { success: true, data, meta: { requestId: 'r' } } });
const err = (status: number, code: string, details?: unknown): Reply => ({ status, body: { success: false, error: { code, message: code, details, retryable: false }, meta: { requestId: 'r' } } });
const mockRoutes = new Map<string, Reply>();
const mockCalls: string[] = [];
(globalThis as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
  const p = url.replace('http://localhost/api/v1', '').split('?')[0]!;
  mockCalls.push(p);
  const r = mockRoutes.get(p) ?? ok({});
  return { status: r.status, json: async () => r.body } as unknown as Response;
});
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined), destroyDatabase: jest.fn(async () => undefined),
}));
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)), deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

/* eslint-disable @typescript-eslint/no-require-imports -- loaded after fetch is in place */
const { actions, repos, setGpsStoreForTests, useApp } = require('../core/app') as typeof import('../core/app');
const { deliverSamples, onBackgroundError, onBackgroundSamples } = require('../core/native/backgroundHub') as typeof import('../core/native/backgroundHub');
const { createMockAdapters } = require('../core/native/mocks') as typeof import('../core/native/mocks');
const { setNativeAdapters } = require('../core/native/registry') as typeof import('../core/native/registry');
const { MemorySampleStore } = require('../core/tracking/buffer') as typeof import('../core/tracking/buffer');
const { loadTrackingWindow } = require('../core/tracking/sink') as typeof import('../core/tracking/sink');
const { demoBootstrap } = require('../core/api/mockData') as typeof import('../core/api/mockData');
/* eslint-enable @typescript-eslint/no-require-imports */

const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 20, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const os = { registered: false };
let store: InstanceType<typeof MemorySampleStore>;

beforeEach(async () => {
  mockRoutes.clear();
  mockSecure.clear();
  await AsyncStorage.clear();
  mockSecure.set(KEYS.accessToken, 'a').set(KEYS.refreshToken, 'r');
  store = new MemorySampleStore();
  setGpsStoreForTests(store);
  setNativeAdapters({
    ...createMockAdapters(),
    background: { provider: 'expo', start: async () => { os.registered = true; }, stop: async () => { os.registered = false; }, status: async () => ({ running: os.registered, provider: 'expo' }), onSamples: onBackgroundSamples, onError: onBackgroundError } as never,
  });
  jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'd1', date: '2026-12-22', checkInAt: new Date(Date.now() - 3_600_000).toISOString(), checkInLat: 1, checkInLng: 1, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' } as never);
  jest.spyOn(repos.attendance, 'extras').mockResolvedValue({} as never);
  useApp.setState({
    session: 'signedIn', orgCode: 'DEMO', online: true, gate: null, authNotice: null, trackingConfig: CONFIG,
    bootstrap: { ...demoBootstrap, policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), startFieldWorkStep: false } } } as never,
  });
  await actions.syncTracking();
  expect(os.registered).toBe(true);
  actions.onAppState('background');
  await settle();
  mockCalls.length = 0;
});
afterAll(() => {
  actions.dispose();
  setGpsStoreForTests(null);
  setNativeAdapters(null);
});
const deliver = async () => {
  await deliverSamples([{ t: new Date().toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: null, heading: null, isMock: false, battery: 80, provider: 'expo' }]);
  await settle();
};

it.each([
  ['DEVICE_REVOKED', err(403, 'DEVICE_REVOKED', { wipe: false })],
  ['ACCOUNT_INACTIVE', err(401, 'ACCOUNT_INACTIVE', { status: 'INACTIVE' })],
  ['TENANT_SUSPENDED', err(403, 'TENANT_SUSPENDED', { status: 'SUSPENDED' })],
] as const)('%s on the upload: recording stops, signed out with that reason', async (code, answer) => {
  mockRoutes.set('/mobile/tracking/batches', answer);
  await deliver();
  expect(mockCalls[0]).toBe('/mobile/tracking/batches');
  expect(os.registered).toBe(false);
  expect((await loadTrackingWindow()).active).toBe(false);
  expect(useApp.getState()).toMatchObject({ session: 'signedOut', authNotice: { code } });
});

it('a forced update on the upload: the update screen waits, the points stay on the phone, recording goes on (as before)', async () => {
  mockRoutes.set('/mobile/tracking/batches', err(426, 'FORCE_UPDATE_REQUIRED', { reason: 'BELOW_MINIMUM', storeUrl: '' }));
  const before = await store.count(); // the first position, taken when recording was switched on
  await deliver();
  await deliver();
  expect(useApp.getState()).toMatchObject({ session: 'signedIn', gate: { kind: 'FORCE_UPDATE' } });
  expect(await store.count()).toBe(before + 2);
  expect(mockCalls).toEqual(['/mobile/tracking/batches']); // the pause after a refusal
  expect(os.registered).toBe(true);
});
