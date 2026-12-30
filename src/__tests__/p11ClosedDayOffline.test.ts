/**
 * Phase 11 (review of 44b442b, S1): behind the screen the server answers an upload NOT_CHECKED_IN. When the check-in was
 * made offline and the server does not know it yet, recording goes on and no point of that day is lost; once the server
 * has it, the points go. Real stores, outbox and engine (node:sqlite), mock server.
 */
import '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { deliverSamples, onBackgroundError, onBackgroundSamples, resetBackgroundHub } from '../core/native/backgroundHub';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { trackingBuffer, trackingStore } from '../core/tracking/sink';
import { stopApp } from '../testing/stopApp';

// Today, but always from noon (IST): the recording window ends at the organization's midnight, and these cases go on for
// up to an hour (they failed from 23:12 on). The way over midnight has its own case in p11Background.
// Set while the first import loads, so that the app, the engine and the mock server are made with this clock: they keep
// the one they find then, and a later jump would put them apart.
jest.mock('../testing/fixedClock', () => {
  const clock = jest.requireActual<typeof import('../testing/fixedClock')>('../testing/fixedClock');
  clock.shiftClockTo(`${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}T12:00:00+05:30`);
  return clock;
});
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
const settle = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const os = { registered: false };
const real = Date.now;
let on = 0;
let known = false; // the server has the check-in
const sent: string[] = [];
const row = (t: number) => ({ t: new Date(t).toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: null, heading: null, isMock: false, battery: 80, provider: 'expo' as const });

beforeAll(async () => {
  resetBackgroundHub();
  setNativeAdapters({
    ...createMockAdapters(),
    background: { provider: 'expo', start: async () => { os.registered = true; }, stop: async () => { os.registered = false; }, status: async () => ({ running: os.registered, provider: 'expo' }), onSamples: onBackgroundSamples, onError: onBackgroundError } as never,
  });
  await AsyncStorage.clear();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
});
afterAll(async () => {
  jest.restoreAllMocks();
  await stopApp();
  setNativeAdapters(null);
});

it('a check-in made offline that the server does not know yet: recording goes on, every point of the day stays and is sent later', async () => {
  jest.spyOn(Date, 'now').mockImplementation(() => real() + on);
  jest.spyOn(api, 'trackingConfig').mockResolvedValue(CONFIG);
  jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
    if (known) sent.push(...b.samples.map((x) => x.recordedAt));
    return (known ? { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null } : { received: b.samples.length, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' }) as never;
  });
  const push = api.syncPush.bind(api);
  const asked: string[] = [];
  jest.spyOn(api, 'syncPush').mockImplementation((async (ops: PushRequestItem[], meta?: unknown) => {
    asked.push(...ops.map((o) => `${o.entity} ${o.op}`));
    if (known) return push(ops as never, meta as never);
    return { results: ops.map((o): PushResult => ({ operationId: o.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL', message: 'x' } }) as never) };
  }) as never);
  const pull = jest.spyOn(api, 'syncPull');
  const b = useApp.getState().bootstrap!;
  useApp.setState({ online: false, trackingConfig: CONFIG, bootstrap: { ...b, policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), startFieldWorkStep: false } } } as never });
  await actions.attendanceCheckIn({ lat: 19.99, lng: 73.78, accuracyM: 10, isMock: false });
  await actions.syncTracking();
  await settle();
  expect(os.registered).toBe(true);
  // a point of an earlier day, not held: it is what makes the server answer NOT_CHECKED_IN
  await trackingBuffer().add([row(real() - 26 * 3_600_000)]);

  actions.onAppState('background');
  useApp.setState({ online: true });
  pull.mockClear();
  const day: string[] = [];
  for (let i = 0; i < 3; i++) {
    on += 16 * 60_000;
    const p = row(real() + on);
    day.push(p.t);
    if (i) await trackingBuffer().add([row(real() - 26 * 3_600_000 + i)]);
    await deliverSamples([p]);
    await settle(400);
    expect(os.registered).toBe(true);
    expect(useApp.getState().tracker).toMatchObject({ running: true });
  }
  expect(pull).toHaveBeenCalled(); // the server's day was looked up
  expect(asked).toContain('attendance CREATE'); // … and the check-in offered
  expect((await engine.listOperations()).some((o) => o.entity === 'attendance' && o.op === 'CREATE' && o.status !== 'SYNCED')).toBe(true);
  const kept = (await trackingStore().since('2000-01-01T00:00:00.000Z', 500)).map((s) => s.t);
  expect(kept).toEqual(expect.arrayContaining(day));

  known = true;
  actions.onAppState('active');
  await settle(600); // the run on the return to the front ends first (a forced one would only join it)
  await actions.syncNow(true);
  await settle(400);
  await actions.uploadGps(true);
  expect(sent).toEqual(expect.arrayContaining(day));
  expect(os.registered).toBe(true);
});
