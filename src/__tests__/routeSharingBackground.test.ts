/**
 * The background upload with a waiting "do not send my route to Google" (from the phone review of 2026-12-29): a
 * blocked session still stops the recording, the no travels with the points only while it waits, and never blocks them.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { MemorySampleStore, RETRY_FIRST_MS, type BatchAnswer, type BatchWire } from '../core/tracking/buffer';
import { configureTrackingSink, loadTrackingWindow, saveTrackingWindow } from '../core/tracking/sink';
import { HEADLESS_BLOCKED_KEY, clearHeadlessBlock, configureHeadless, uploadInBackground, type HeadlessDeps } from '../core/tracking/headless';
import { ApiError } from '../core/api/types';
import { flushNo, queuedNo, queueNo, withNo } from '../core/tracking/routeSharing';
import { removeQueued } from '../core/queuedAcceptances';
import { KEYS } from '../core/storage';
jest.mock('../core/db/sessionVault', () => {
  const m = new Map<string, string>();
  const get = async (k: string) => (m.has(k) ? JSON.parse(m.get(k)!) : null);
  return { VAULT_KEYS: new Set(), sessionVault: { getJSON: get, getJSONStrict: get, setRaw: async (k: string, v: string) => void m.set(k, v), setJSON: async (k: string, v: unknown) => void m.set(k, JSON.stringify(v)), remove: async (k: string) => void m.delete(k), removeStrict: async (k: string) => void m.delete(k) } };
});
const mockVault = new Map<string, string>();
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: async (k: string) => mockVault.get(k) ?? null, setItemAsync: async (k: string, v: string) => void mockVault.set(k, v), deleteItemAsync: async (k: string) => void mockVault.delete(k) }));

const mockDeps: { current: HeadlessDeps | null } = { current: null };
// The task module is loaded as on the phone: its sink configures the live dependencies (here the fake ones).
jest.mock('expo', () => ({ ...jest.requireActual('expo'), requireOptionalNativeModule: () => null }));
jest.mock('../core/tracking/headlessLive', () => ({ liveHeadlessDeps: () => mockDeps.current }));

const T0 = Date.parse('2026-12-23T03:30:00.000Z'); // 09:00 in India
let clock = T0;
let store: MemorySampleStore;
let mocks: MockAdapters;
let server: { batches: Map<string, number>; calls: string[]; points: number; fail: unknown };
let online = true;
let user: string | null = 'u-1';
let updateRequired = false;

const deps = (): HeadlessDeps => ({
  now: () => clock,
  isOnline: async () => online,
  signedInUser: async () => user,
  updateRequired: async () => updateRequired,
  attendanceWaiting: async () => false, consentWaiting: async () => false, noteSwitchedOff: async () => undefined,
  provider: 'expo',
  send: async (b: BatchWire): Promise<BatchAnswer> => {
    server.calls.push(b.batchId);
    if (server.fail) throw server.fail;
    if (!server.batches.has(b.batchId)) {
      server.batches.set(b.batchId, b.samples.length);
      server.points += b.samples.length;
    }
    return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null };
  },
});
const point = (at = clock): BackgroundSample => ({ t: new Date(at).toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: 0, heading: null, isMock: false, battery: 70, provider: 'expo' });
beforeAll(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../core/tracking/task');
});
beforeEach(async () => {
  await AsyncStorage.clear();
  clock = T0;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  store = new MemorySampleStore();
  configureTrackingSink({ store, uuid: (() => { let i = 0; return () => `batch-${++i}`; })() });
  mocks = createMockAdapters();
  setNativeAdapters(mocks);
  server = { batches: new Map(), calls: [], points: 0, fail: null };
  online = true;
  user = 'u-1';
  updateRequired = false;
  mockDeps.current = deps();
  configureHeadless(mockDeps.current);
  await saveTrackingWindow({ active: true, until: T0 + 10 * 3_600_000, userId: 'u-1' });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  setNativeAdapters(null);
  configureHeadless(null);
});

let bodies: BatchWire[] = [];
const withAnswer = (): HeadlessDeps => ({ ...deps(), send: withNo(() => user, async (b) => { bodies.push(JSON.parse(JSON.stringify(b))); return deps().send(b); }) });
beforeEach(async () => { bodies = []; await removeQueued(KEYS.pendingRouteNo).catch(() => undefined); await clearHeadlessBlock(); await queueNo('u-1', 'v1', '2026-12-23T03:00:00.000Z', 'no-1'); });

it.each(['DEVICE_REVOKED', 'UNAUTHENTICATED', 'TENANT_SUSPENDED'])('%s with a waiting no: the recording stops, the no and the points stay', async (code) => {
  await store.append([point()]);
  const stop = jest.spyOn(mocks.background, 'stop');
  server.fail = new ApiError(code as never, 'x', false, undefined, 403);
  expect(await uploadInBackground(withAnswer())).toBe('BLOCKED');
  expect(stop).toHaveBeenCalled();
  expect(await AsyncStorage.getItem(HEADLESS_BLOCKED_KEY)).toBe(code);
  expect((await loadTrackingWindow()).active).toBe(false);
  expect(await queuedNo('u-1')).toMatchObject({ idempotencyKey: 'no-1' });
  expect(await store.count()).toBe(1);
  expect(await uploadInBackground(withAnswer())).toBe('BLOCKED');
  expect(bodies).toHaveLength(1);
});
it('the no was sent and taken back between two tries of a batch: the second try carries no no', async () => {
  await store.append([point()]);
  server.fail = new ApiError('NETWORK_ERROR', 'down', true);
  await uploadInBackground(withAnswer());
  expect(bodies[0]!.routeSharingNo).toEqual({ textVersion: 'v1', answeredAt: '2026-12-23T03:00:00.000Z' });
  await flushNo({ routeSharing: jest.fn(), answerRouteSharing: jest.fn(async () => ({ available: true, textVersion: 'v1', accepted: false, at: null })) } as never, 'u-1');
  server.fail = null;
  clock += RETRY_FIRST_MS + 1;
  expect(await uploadInBackground(withAnswer())).toBe('SENT');
  expect(bodies).toHaveLength(2);
  expect('routeSharingNo' in bodies[1]!).toBe(false);
});
it('two uploads at once: one batch, with the no', async () => {
  await store.append([point(), point(clock + 1)]);
  await Promise.all([uploadInBackground(withAnswer()), uploadInBackground(withAnswer())]);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]!.routeSharingNo).toBeTruthy();
  expect(server.points).toBe(2);
});
it('no points left: the background upload sends nothing, the no stays', async () => {
  expect(await uploadInBackground(withAnswer())).toBe('NOTHING_WAITING');
  expect(await queuedNo('u-1')).toMatchObject({ idempotencyKey: 'no-1' });
});
