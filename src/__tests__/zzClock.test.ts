/**
 * Phase 11 (owner's phone, 2026-12-29): signed in again at 17:30:14, and the server got a point of 17:29:06 — from the
 * time nobody was signed in. A tracking point counts only when it was taken after recording was switched on, and the
 * system's updates are really stopped at the sign-out. Real migrations and buffer (node:sqlite), mock server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { deliverSamples, onBackgroundError, onBackgroundSamples, resetBackgroundHub, setDefaultSampleSink } from '../core/native/backgroundHub';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundConfig, BackgroundLocationAdapter, BackgroundSample } from '../core/native/types';
import { deliverHeadless } from '../core/tracking/headless';
import { TRACKING_WINDOW_KEY, trackingStore } from '../core/tracking/sink';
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
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.setTimeout(30_000);

/** The system's side of background location: goes on until it is really stopped, whatever the app thinks. */
class SystemUpdates implements BackgroundLocationAdapter {
  readonly provider = 'expo' as const;
  registered = false;
  stops = 0;
  failStops = 0;
  statusBroken = false;
  async start(_c: BackgroundConfig) { this.registered = true; }
  async stop() {
    this.stops += 1;
    if (this.failStops > 0) { this.failStops -= 1; throw new Error('E_TASK'); }
    this.registered = false;
  }
  async status() {
    if (this.statusBroken) { this.statusBroken = false; return { running: false, provider: 'expo' as const }; }
    return { running: this.registered, provider: 'expo' as const };
  }
  onSamples = onBackgroundSamples;
  onError = onBackgroundError;
}
const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 20, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const MIN = 60_000;
const real = Date.now;
let shift = 0;
const pass = (ms: number) => { shift += ms; };
const at = (ms = 0) => new Date(Date.now() + ms).toISOString();
const point = (t: string): BackgroundSample => ({ t, lat: 19.99, lng: 73.78, acc: 12, speed: null, heading: null, isMock: false, battery: 80, provider: 'expo' });
let os: SystemUpdates;
let mocks: MockAdapters;
let sent: string[] = [];
const settle = () => new Promise((r) => setTimeout(r, 80));
const stored = async () => (await trackingStore().since('2000-01-01T00:00:00.000Z', 100)).map((s) => s.t);
const checkInAt = () => new Date(real() - 3 * 60 * MIN).toISOString();
let day: string;

async function signIn() {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await settle();
  useApp.setState({ trackingConfig: CONFIG, bootstrap: { ...useApp.getState().bootstrap!, policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), startFieldWorkStep: false } } } as never });
  await actions.syncTracking();
  await settle();
}

beforeEach(async () => {
  shift = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => real() + shift);
  day = checkInAt();
  sent = [];
  mockSecure.clear();
  await AsyncStorage.clear();
  resetBackgroundHub();
  setDefaultSampleSink(async (s) => void (await deliverHeadless(s)));
  os = new SystemUpdates();
  mocks = createMockAdapters();
  setNativeAdapters({ ...mocks, background: os as never });
  jest.spyOn(repos.attendance, 'forDate').mockImplementation(async () => ({ id: 'd1', date: '2026-12-22', checkInAt: day, checkInLat: 19.9, checkInLng: 73.7, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' }) as never);
  jest.spyOn(repos.attendance, 'extras').mockResolvedValue({} as never);
  jest.spyOn(api, 'trackingConfig').mockResolvedValue(CONFIG as never);
  jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
    sent.push(...b.samples.map((s: { recordedAt: string }) => s.recordedAt));
    return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null } as never;
  });
  await actions.start();
  await signIn();
  expect(os.registered).toBe(true);
});
afterEach(async () => {
  await stopApp();
  setNativeAdapters(null);
});


/** switch off, wait, switch on again: a fresh opening, like after a break */
async function reopen() {
  useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
  await actions.syncTracking();
  pass(5 * MIN);
  useApp.setState({ trackingConfig: CONFIG });
  await actions.syncTracking();
  await settle();
}
it('C1 phone clock 10 min ahead (offset known), satellite time on the points: kept after the opening', async () => {
  useApp.setState({ clockOffsetMs: 10 * MIN });
  await reopen();
  pass(5 * MIN);
  const satellite = at(-10 * MIN); // taken now, 5 real minutes after the opening
  await deliverSamples([point(satellite)]);
  expect([...(await stored()), ...sent]).toContain(satellite);
});
it('C2 the phone clock is corrected 10 min back while recording: points go on', async () => {
  await reopen();
  pass(MIN);
  shift -= 10 * MIN;
  const p = at();
  actions.dispose(); resetBackgroundHub(); setDefaultSampleSink(async (s) => void (await deliverHeadless(s)));
  await deliverSamples([point(p)]);
  expect([...(await stored()), ...sent]).toContain(p);
});
it('C3 app closed and started again: a point from while it was closed is kept', async () => {
  await reopen();
  pass(3 * MIN);
  const p = at();
  actions.dispose(); resetBackgroundHub(); setDefaultSampleSink(async (s) => void (await deliverHeadless(s)));
  pass(3 * MIN);
  await actions.start();
  useApp.setState({ trackingConfig: CONFIG });
  await settle();
  await deliverSamples([point(p)]);
  expect([...(await stored()), ...sent]).toContain(p);
});
