/** Phase 10 merge gate: what of the first person's location work the next person on the same phone meets. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions } from '../core/app';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { MemorySampleStore, type BatchWire } from '../core/tracking/buffer';
import { uploadInBackground, type HeadlessDeps } from '../core/tracking/headless';
import { configureTrackingSink, decideWindowStart, loadTrackingWindow, saveTrackingWindow, trackingBuffer } from '../core/tracking/sink';
import { trackingHolds } from '../core/tracking/holds';
import { KEYS } from '../core/storage';
import { stopApp } from '../testing/stopApp';

const mockDb = {
  execAsync: jest.fn(async () => undefined), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()), closeAsync: jest.fn(async () => undefined),
};
jest.mock('../core/db/database', () => ({ getDb: jest.fn(async () => mockDb), wipeDatabase: jest.fn(async () => undefined), destroyDatabase: jest.fn(async () => undefined), lockDatabaseUntilSignIn: jest.fn(), unlockDatabase: jest.fn() }));
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)), deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

const T = Date.parse('2026-12-23T03:30:00.000Z');
const DAY = '2026-12-23';
const sample = { t: new Date(T).toISOString(), lat: 1, lng: 2, acc: 5, speed: 0, heading: null, isMock: false, battery: 50, provider: 'expo' as const };
beforeEach(async () => { await AsyncStorage.clear(); mockSecure.clear(); setNativeAdapters(createMockAdapters()); configureTrackingSink({ store: new MemorySampleStore() }); });
afterAll(stopApp);

test('safe: the next person’s work window starts at their own check-in, not at the first person’s', async () => {
  await decideWindowStart('a', DAY, T, 0);
  expect(await decideWindowStart('b', DAY, T + 3_600_000, 0)).toBe(T + 3_600_000);
});
test('safe: points left for one person are never sent by the background task for another', async () => {
  await saveTrackingWindow({ active: true, until: null, userId: 'a' });
  await trackingBuffer().add([sample]);
  const sent: BatchWire[] = [];
  const deps: HeadlessDeps = {
    now: () => T, isOnline: async () => true, signedInUser: async () => 'b', updateRequired: async () => false, attendanceWaiting: async () => false, consentWaiting: async () => false, noteSwitchedOff: async () => undefined,
 provider: 'expo',
    send: async (b) => { sent.push(b); return { received: 1, stored: 1, active: true, inactiveReason: null }; },
  };
  expect(await uploadInBackground(deps)).toBe('OTHER_PERSON');
  await saveTrackingWindow({ active: false, until: null, userId: null }); // what a sign-out writes
  expect(await uploadInBackground(deps)).toBe('OTHER_PERSON');
  expect(sent).toEqual([]);
});
test('safe: held points count as unsent work (the next sign-in asks) and a hold ends with the server’s retention', async () => {
  const op = { operationId: 'o', seq: 1, entity: 'attendance', entityId: 'd', op: 'CREATE', status: 'QUEUED', payload: { date: DAY, checkInAt: new Date(T).toISOString() } } as never;
  const holds = trackingHolds([op], [], new Set(), 7, T + 1);
  await trackingBuffer().add([sample]);
  await trackingBuffer().setHolds(holds);
  expect((await trackingBuffer().counts()).waiting).toBe(1);
  expect(holds[0]!.expiresAt).toBe(T + 7 * 86_400_000);
  expect(trackingHolds([op], [], new Set(), 7, T + 8 * 86_400_000)).toEqual([]);
});
test('safe: after a sign-out the window names nobody', async () => {
  await saveTrackingWindow({ active: true, until: null, userId: 'a', from: T });
  await actions.logout(true);
  const w = await loadTrackingWindow();
  expect(w).toMatchObject({ active: false, until: null, userId: null });
  expect(w.from ?? null).toBeNull();
});
// P2 (low) — fixed in H5 (sign-out and wipe remove tracking.window and tracking.windowStart)
test('SEC10-4 P2: a revoked phone (wipe) keeps nothing that names the person', async () => {
  await AsyncStorage.setItem(KEYS.lastUserId, 'a');
  await decideWindowStart('a', DAY, T, 0);
  await actions.handleDeviceRevoked(true);
  expect(await AsyncStorage.getItem(KEYS.lastUserId)).toBeNull();
  const left: string[] = [];
  for (const k of await AsyncStorage.getAllKeys()) if ((await AsyncStorage.getItem(k))?.includes('"a"')) left.push(k);
  expect(left).toEqual([]);
});
test('SEC10-4 P2: a sign-out also leaves no work window start that names the person', async () => {
  await decideWindowStart('a', DAY, T, 0);
  await saveTrackingWindow({ active: true, until: null, userId: 'a', from: T });
  await actions.logout(true);
  expect(await AsyncStorage.getItem('tracking.windowStart')).toBeNull();
  expect((await AsyncStorage.getItem('tracking.window')) ?? '').not.toContain('"a"');
});
