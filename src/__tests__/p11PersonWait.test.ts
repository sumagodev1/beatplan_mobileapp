/**
 * Emulator round of build 12, F1 (P11-M145): work the server refused as another person's (409 PERSON_MISMATCH) goes once more by
 * itself after 15 minutes, also with the app behind the screen or swiped away while its process lives; never in a loop;
 * the wait outlasts a restart of the process and never gets longer because somebody moved the phone's clock.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, repos, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { deliverSamples, resetBackgroundHub } from '../core/native/backgroundHub';
import type { BackgroundSample } from '../core/native/types';
import { trackingBuffer, trackingStore } from '../core/tracking/sink';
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
jest.setTimeout(30_000);

const MIN = 60_000;
const mismatch = () => new ApiError('PERSON_MISMATCH', 'x', false, undefined, 409);
const waiting = async () => (await engine.listOperations()).filter((o) => o.status !== 'SYNCED').map((o) => o.operationId);
/** In steps of 5 s: the storage is real and must keep up with the clock, as on a phone. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 5_000) {
    await jest.advanceTimersByTimeAsync(Math.min(left, 5_000));
    for (let i = 0; i < 3; i++) await new Promise((res) => setImmediate(() => res(null)));
  }
}
/** Lets the clock run until the work is really done (its storage is real and does not follow the clock). */
async function finish<T>(name: string, work: Promise<T>): Promise<T> {
  let over = false;
  const done = work.finally(() => { over = true; });
  done.catch(() => undefined);
  for (let i = 0; !over; i++) {
    if (i > 2_000) throw new Error(`not finished: ${name}`);
    await jest.advanceTimersByTimeAsync(20);
    await new Promise((res) => setImmediate(() => res(null)));
  }
  return done;
}
const point = (): BackgroundSample => ({ t: new Date().toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: null, heading: null, isMock: false, battery: 80, provider: 'expo' });
/** What Android leaves of a swiped-away app whose process lives: no screen, positions still come. */
const behind = () => actions.onAppState('background');

beforeAll(async () => {
  await warmUpReactNative();
  jest.useFakeTimers({ now: new Date(`${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}T12:00:00+05:30`), doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  (engine as unknown as { now: () => number }).now = () => Date.now(); // it took the real clock when it was made
  resetBackgroundHub();
  await AsyncStorage.clear();
  await finish('start', actions.start());
  await finish('discover', actions.discover('DEMO'));
  await finish('login', actions.passwordLogin('9876543210', 'Demo@1234'));
  await finish('disclosure', actions.acceptLocationDisclosure());
  await finish('check-in', actions.attendanceCheckIn({ lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false }));
  await finish('sync', actions.syncNow(true));
});
afterEach(async () => {
  jest.restoreAllMocks();
  actions.onAppState('active');
  await finish('last sync', actions.syncNow(true));
  expect(await waiting()).toEqual([]);
});
afterAll(async () => {
  jest.useRealTimers();
  await stopApp();
});

/** One visit made offline and refused; the app then goes behind the screen. Gives the push spy. */
async function refusedVisit() {
  useApp.setState({ online: false });
  await actions.createUnplannedVisit((await repos.customers.list())[0]!.id, null);
  const ids = await waiting();
  expect(ids).toHaveLength(1);
  const push = jest.spyOn(api, 'syncPush').mockRejectedValue(mismatch());
  useApp.setState({ online: true });
  await finish('refused sync', actions.syncNow(true));
  expect(push).toHaveBeenCalledTimes(1);
  return { push, ids };
}

it.each([['behind the screen (swiped away, the process lives)', behind], ['in front', () => undefined]])('%s: once more every 15 minutes, never sooner, and accepted again everything goes', async (_n, go) => {
  const { push, ids } = await refusedVisit();
  go();
  await pass(14 * MIN);
  expect(push).toHaveBeenCalledTimes(1);
  await pass(2 * MIN);
  expect(push).toHaveBeenCalledTimes(2);
  await pass(13 * MIN);
  expect(push).toHaveBeenCalledTimes(2);
  await pass(33 * MIN); // 62 minutes: at 15, 30, 45 and 60
  expect(push).toHaveBeenCalledTimes(5);
  expect(await waiting()).toEqual(ids);
  push.mockRestore();
  await pass(16 * MIN);
  expect(await waiting()).toEqual([]);
  expect(useApp.getState().otherPersonAtServer).toBe(false);
});

it('positions and a visit together: one question after the wait, then both go', async () => {
  const { push, ids } = await refusedVisit();
  const batch = jest.spyOn(api, 'trackingBatch').mockRejectedValue(mismatch());
  behind();
  for (let i = 0; i < 28; i++) { // a position every 30 s
    await deliverSamples([point()]);
    await pass(MIN / 2);
  }
  expect(push.mock.calls.length + batch.mock.calls.length).toBe(1);
  for (let i = 0; i < 4; i++) {
    await deliverSamples([point()]);
    await pass(MIN / 2);
  }
  expect(push.mock.calls.length + batch.mock.calls.length).toBe(2);
  expect(await waiting()).toEqual(ids);
  push.mockRestore();
  batch.mockRestore();
  await pass(16 * MIN);
  expect(await waiting()).toEqual([]);
  expect(await trackingStore().count()).toBe(0);
});

async function restart() {
  actions.dispose();
  // a new process knows only what is stored
  useApp.setState({ session: 'unknown', otherPersonAtServer: false });
  await finish('start again', actions.start());
}

it('the wait holds across a restart of the process, and ends when it is over', async () => {
  const { push } = await refusedVisit();
  await pass(5 * MIN);
  await restart();
  expect(useApp.getState().session).toBe('signedIn');
  await pass(8 * MIN);
  expect(push).toHaveBeenCalledTimes(1);
  expect(useApp.getState().otherPersonAtServer).toBe(true);
  await pass(3 * MIN);
  expect(push).toHaveBeenCalledTimes(2);
});

it.each([['back by a day', -24 * 60 * MIN], ['back by five minutes', -5 * MIN], ['on by a day', 24 * 60 * MIN]])('the phone\'s clock is set %s: asked again after 20 minutes at the latest, and no loop', async (_n, by) => {
  const { push } = await refusedVisit();
  behind();
  await pass(2 * MIN);
  jest.setSystemTime(Date.now() + by);
  await pass(21 * MIN);
  const n = push.mock.calls.length;
  expect(n).toBeGreaterThanOrEqual(2);
  expect(n).toBeLessThanOrEqual(3);
  jest.setSystemTime(Date.now() - by);
  await pass(MIN);
});

it('a broken connection at the one question: no refusal, asked again without a new wait, one at a time', async () => {
  const { push } = await refusedVisit();
  behind();
  push.mockRejectedValue(new ApiError('NETWORK_ERROR', 'x', true));
  await pass(20 * MIN);
  const n = push.mock.calls.length;
  expect(n).toBeGreaterThan(1);
  await pass(30 * MIN);
  expect(push.mock.calls.length).toBeGreaterThan(n);
  expect(push.mock.calls.length).toBeLessThan(n + 10);
  push.mockRestore();
  await pass(16 * MIN);
  expect(await waiting()).toEqual([]);
});

it('a position after the clock was set back is due, and a pause after a failure does not get longer', async () => {
  const buffer = trackingBuffer();
  await trackingStore().append([point()]);
  const st = await trackingStore().getState();
  await trackingStore().setState({ ...st, lastSentAt: Date.now() + 60 * MIN, retryAt: Date.now() + 60 * MIN, failures: 3 });
  expect(await buffer.due()).toBe(true);
  await trackingStore().setState({ ...st, lastSentAt: Date.now() - MIN, retryAt: null, failures: 0 });
  await trackingStore().append([]);
  await trackingStore().setState({ ...st, lastSentAt: Date.now() + 60 * MIN, retryAt: Date.now() + MIN, failures: 1 });
  expect(await buffer.due()).toBe(false);
  await trackingStore().setState({ ...st, retryAt: null, failures: 0 });
});
