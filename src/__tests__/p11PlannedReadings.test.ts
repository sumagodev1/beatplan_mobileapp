/** P11-M106: Android is asked every 5 minutes for a 15-minute setting; only the reading that is due is stored and sent. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { MemorySampleStore } from '../core/tracking/buffer';
import { configureHeadless, deliverHeadless } from '../core/tracking/headless';
import { configureTrackingSink, loadTrackingWindow, openTrackingWindow, persistSamples, saveTrackingWindow } from '../core/tracking/sink';

const MIN = 60_000;
const EVERY = 15 * MIN;
const START = Date.parse('2026-12-30T04:00:00.000Z');
let now = START;
let store: MemorySampleStore;
let mocks: MockAdapters;
let sends: number;
const point = (t = now): BackgroundSample => ({ t: new Date(t).toISOString(), lat: 19.99, lng: 73.78, acc: 12, speed: 0, heading: null, isMock: false, battery: 70, provider: 'expo' });
const open = (everyMs: number | null, until = START + 600 * MIN) => openTrackingWindow({ until, userId: 'u-1', from: null, everyMs });
/** The system hands over one reading taken now; minutes since the start. */
const reading = async (minute: number) => {
  now = START + minute * MIN;
  return deliverHeadless([point()]);
};
const minutes = () => store.rows.map((r) => (Date.parse(r.t) - START) / MIN);

beforeEach(async () => {
  await AsyncStorage.clear();
  now = START;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  store = new MemorySampleStore();
  configureTrackingSink({ store });
  mocks = createMockAdapters();
  setNativeAdapters(mocks);
  sends = 0;
  configureHeadless({
    now: () => now, isOnline: async () => true, signedInUser: async () => 'u-1', updateRequired: async () => false, provider: 'expo', attendanceWaiting: async () => false, consentWaiting: async () => false, noteSwitchedOff: async () => undefined,
    send: async (b) => { sends += 1; return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }; },
  });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  setNativeAdapters(null);
  configureHeadless(null);
});

it('a reading every 5 minutes gives a position every 15 minutes', async () => {
  await open(EVERY);
  for (let m = 0; m <= 60; m += 5) await reading(m);
  expect(minutes()).toEqual([0, 15, 30, 45, 60]);
});

it('a reading that is not due writes nothing and sends nothing, also when an upload would be due', async () => {
  await open(EVERY);
  await reading(0);
  await store.setState({ ...(await store.getState()), flush: true });
  const [rows, sent] = [store.rows.length, sends];
  (AsyncStorage.setItem as jest.Mock).mockClear();
  (AsyncStorage.removeItem as jest.Mock).mockClear();
  expect(await reading(5)).toBeNull();
  expect([store.rows.length, sends]).toEqual([rows, sent]);
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
});

it('the position asked for at the check-in is the first of the plan', async () => {
  await open(EVERY);
  await persistSamples([point()], now, true);
  for (const m of [4, 9, 14, 19]) await reading(m);
  expect(minutes()).toEqual([0, 14]);
});

it('a point of the app itself (check-out, break) is always kept and does not move the plan', async () => {
  await open(EVERY);
  await reading(0);
  now = START + 7 * MIN;
  await persistSamples([point()]);
  await reading(10);
  await reading(15);
  expect(minutes()).toEqual([0, 7, 15]);
});

it('the end of the tracking hours is noticed with a reading that is not due', async () => {
  await open(EVERY, START + 8 * MIN);
  await reading(0);
  await reading(10);
  expect(minutes()).toEqual([0]);
  expect((await loadTrackingWindow()).active).toBe(false);
});

it('the next check-in starts its own plan', async () => {
  await open(EVERY);
  await reading(0);
  await saveTrackingWindow({ active: false, until: null, userId: 'u-1' });
  now = START + 4 * MIN;
  await open(EVERY);
  await reading(5);
  expect(minutes()).toEqual([0, 5]);
});

it('without a plan (LIVE, iOS, places, a window of an older build) every reading counts', async () => {
  await open(null);
  for (const m of [0, 1, 2, 3]) await reading(m);
  expect(minutes()).toEqual([0, 1, 2, 3]);
});

it('storing fails: the plan does not move on, the next reading is kept', async () => {
  await open(EVERY);
  await reading(0);
  const append = jest.spyOn(store, 'append').mockRejectedValueOnce(new Error('locked'));
  await expect(reading(15)).rejects.toThrow('locked');
  append.mockRestore();
  await reading(20);
  expect(minutes()).toEqual([0, 20]);
});
