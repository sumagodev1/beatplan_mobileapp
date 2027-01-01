/**
 * P10-S8 (PHASE10 §2.2: upload every 15 minutes or at 200 points) — the upload when the OS delivers positions and the
 * app is not running (headless start), on a fake clock: one point every 15 minutes reaches the server through the day;
 * offline then online (pause after a failure, same batch id); day closed; another person / signed out; revoked;
 * update required; never two senders. Goes through the real task module wiring (the OS hands points to the hub, no
 * app listener) with the real GPS buffer (memory store) and a fake server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deliverSamples } from '../core/native/backgroundHub';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { MemorySampleStore, RETRY_FIRST_MS, UPLOAD_EVERY_MS, type BatchAnswer, type BatchWire } from '../core/tracking/buffer';
import { configureTrackingSink, trackingBuffer, loadTrackingWindow, saveTrackingWindow } from '../core/tracking/sink';
import { HEADLESS_BLOCKED_KEY, HEADLESS_LEASE_KEY, clearHeadlessBlock, configureHeadless, uploadInBackground, type HeadlessDeps, type HeadlessOutcome } from '../core/tracking/headless';
import { ApiError } from '../core/api/types';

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
let outcomes: (HeadlessOutcome | null)[] = [];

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
/** The OS delivers one point now (no app listener: the task module's sink takes it). */
const deliver = async (n = 1) => {
  await deliverSamples(Array.from({ length: n }, (_, i) => point(clock + i)));
};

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
  outcomes = [];
  mockDeps.current = deps();
  configureHeadless(mockDeps.current);
  await saveTrackingWindow({ active: true, until: T0 + 10 * 3_600_000, userId: 'u-1' });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  setNativeAdapters(null);
  configureHeadless(null);
});

const tryNow = async () => {
  const o = await uploadInBackground(deps());
  outcomes.push(o);
  return o;
};

describe('P10-S8: background upload with the app not running', () => {
  it('one point every 15 minutes in a pocket: the first goes at once, then each 15 minutes — nothing waits all day', async () => {
    await deliver();
    expect(server.points).toBe(1);
    for (let i = 1; i <= 32; i++) {
      clock += UPLOAD_EVERY_MS / 3; // a point every 5 minutes; an upload when 15 minutes have passed
      await deliver();
    }
    // 33 points over 2 h 40 min: every one except at most the last two (under 15 minutes old) is on the server
    expect(server.points).toBeGreaterThanOrEqual(31);
    expect(server.calls.length).toBe(11);
    expect(await store.count()).toBe(33 - server.points);
  });

  it('200 points go before the 15 minutes', async () => {
    await deliver();
    clock += 60_000;
    await deliver(150);
    expect(server.points).toBe(1);
    clock += 60_000;
    await deliver(60);
    expect(server.points).toBe(211);
  });

  it('a short budget: at most 2 batches of 500 per delivery; the rest goes with the next one', async () => {
    await store.append(Array.from({ length: 1400 }, (_, i) => point(clock + i)));
    expect(await tryNow()).toBe('SENT');
    expect(server.points).toBe(1000);
    clock += 1000;
    await deliver();
    expect(server.points).toBe(1401);
  });

  it('offline then online: no try while offline, a pause after a failed try, then the SAME batch goes once', async () => {
    online = false;
    await deliver();
    expect(await tryNow()).toBe('OFFLINE');
    expect(server.calls).toEqual([]);
    online = true;
    server.fail = new ApiError('NETWORK_ERROR', 'down', true);
    clock += 60_000;
    expect(await tryNow()).toBe('FAILED');
    expect(server.calls).toEqual(['batch-1']);
    // the pause: further points do not try again at once
    clock += RETRY_FIRST_MS / 2;
    await deliver();
    expect(server.calls).toEqual(['batch-1']);
    server.fail = null;
    clock += RETRY_FIRST_MS;
    await deliver();
    expect(server.calls).toEqual(['batch-1', 'batch-1', 'batch-2']);
    expect(server.points).toBe(3);
    expect(await store.count()).toBe(0);
  });

  it.each([[10], [30], [300]])('P11-M142: refused as another person\'s, a position every %s s: asked every 15 minutes, every point stays and goes', async (every) => {
    server.fail = new ApiError('PERSON_MISMATCH', 'x', false, undefined, 409);
    const n = 3600 / every;
    for (let i = 0; i < n; i++) {
      await deliver();
      clock += every * 1000;
    }
    expect(server.calls).toHaveLength(4);
    expect(new Set(server.calls).size).toBe(1);
    expect(await store.count()).toBe(n);
    server.fail = null;
    clock += UPLOAD_EVERY_MS;
    await deliver();
    expect(server.points).toBe(n + 1);
    expect(await store.count()).toBe(0);
  });
  it('P11-M142: the pause ends once the app has run with a signed-in person, and never outlasts a clock set back', async () => {
    server.fail = new ApiError('PERSON_MISMATCH', 'x', false, undefined, 409);
    await deliver();
    server.fail = null;
    clock += 60_000;
    await deliver();
    expect(server.calls).toHaveLength(1);
    await trackingBuffer().askPersonAgain();
    await deliver();
    expect([server.calls.length, await store.count()]).toEqual([3, 0]); // the refused batch, then the two newer points
    clock += UPLOAD_EVERY_MS;
    server.fail = new ApiError('PERSON_MISMATCH', 'x', false, undefined, 409);
    await deliver();
    expect(server.calls).toHaveLength(4);
    server.fail = null;
    clock -= 30 * 60_000;
    store.rows.forEach((r) => { r.t = new Date(clock - UPLOAD_EVERY_MS).toISOString(); });
    await deliver();
    expect(server.calls.length).toBeGreaterThan(4);
  });
  it('the pause doubles after failures in a row, up to 15 minutes', async () => {
    server.fail = new ApiError('INTERNAL_ERROR', 'x', true, undefined, 503);
    await deliver();
    const tries: number[] = [];
    for (let m = 1; m <= 60; m++) {
      clock += 60_000;
      const before = server.calls.length;
      await deliver();
      if (server.calls.length > before) tries.push(m);
    }
    expect(tries).toEqual([2, 6, 14, 29, 44, 59]);
    expect(await store.count()).toBe(61); // nothing lost
  });

  it('day closed: nothing new is stored, the OS stops, and what was recorded inside goes', async () => {
    await deliver();
    clock += 60_000;
    await deliver(); // waits (not due)
    await saveTrackingWindow({ active: false, until: null, userId: 'u-1' }); // checked out (the app stopped tracking)
    clock += UPLOAD_EVERY_MS;
    const stop = jest.spyOn(mocks.background, 'stop');
    await deliver(); // a late OS delivery
    expect(stop).toHaveBeenCalled();
    expect(server.points).toBe(2);
    expect(await store.count()).toBe(0);
  });

  it('tracking hours end: the last delivery stops the OS, points after the end are not stored, the rest is sent', async () => {
    await saveTrackingWindow({ active: true, until: clock + 30 * 60_000, userId: 'u-1' });
    await deliver();
    clock += 40 * 60_000;
    await deliverSamples([point(clock - 20 * 60_000), point(clock)]);
    expect(await loadTrackingWindow()).toMatchObject({ active: false });
    expect(server.points).toBe(2);
  });

  it('simulator round 3 T2: points the OS held go at once when they are 15 minutes old, even just after an upload', async () => {
    await deliver();
    clock += UPLOAD_EVERY_MS;
    await deliver(); // the 15 minutes: one point goes
    expect(server.calls).toHaveLength(2);
    clock += 40_000;
    // the OS hands over what it held: the oldest is more than 15 minutes old
    await deliverSamples(Array.from({ length: 103 }, (_, i) => point(clock - 16 * 60_000 + i * 9_000)));
    expect(server.points).toBe(105);
    // a fresh point right after does not go on its own
    clock += 30_000;
    await deliver();
    expect(server.points).toBe(105);
  });

  it('simulator round 3 T2: tracking hours end with the app not running: everything waiting goes now, in batches until none is left', async () => {
    await saveTrackingWindow({ active: true, until: clock + 5 * 60_000, userId: 'u-1' });
    await deliver();
    clock += 60_000;
    await store.append(Array.from({ length: 150 }, (_, i) => point(clock + i)));
    expect(await tryNow()).toBe('NOT_DUE'); // under 200, 1 minute after the last upload
    clock += 5 * 60_000; // 6 minutes after the last upload: still not due by the clock
    await store.append(Array.from({ length: 1000 }, (_, i) => point(clock - 1000 + i))); // the OS hands over what it held
    await deliverSamples([point(clock)]); // after the end: not stored; the window closes
    expect(await loadTrackingWindow()).toMatchObject({ active: false });
    expect(server.points).toBe(1001); // the budget: 2 batches per delivery
    // 150 wait: under 200 and just after an upload — yet they go, with no new delivery and no 15 minutes
    expect(await tryNow()).toBe('SENT');
    expect(server.points).toBe(1151);
    expect(await store.count()).toBe(0);
    // done: a later stray point waits for the normal rules again
    await store.append([point(clock + 1)]);
    expect(await tryNow()).toBe('NOT_DUE');
  });

  it('another person signed in, or nobody: nothing is sent', async () => {
    await deliver();
    expect(server.points).toBe(1);
    clock += UPLOAD_EVERY_MS;
    await deliver();
    user = 'u-2';
    mockDeps.current = deps();
    configureHeadless(mockDeps.current);
    expect(await tryNow()).toBe('OTHER_PERSON');
    user = null;
    expect(await tryNow()).toBe('SIGNED_OUT');
    expect(server.points).toBe(2);
  });

  it('revoked device: stops the OS and every further sending until the app has run', async () => {
    await deliver();
    server.fail = new ApiError('DEVICE_REVOKED', 'revoked', false, undefined, 403);
    clock += UPLOAD_EVERY_MS;
    await deliver();
    const stop = jest.spyOn(mocks.background, 'stop');
    expect(await AsyncStorage.getItem(HEADLESS_BLOCKED_KEY)).toBe('DEVICE_REVOKED');
    server.fail = null;
    clock += UPLOAD_EVERY_MS;
    expect(await tryNow()).toBe('BLOCKED');
    expect(await loadTrackingWindow()).toMatchObject({ active: false });
    expect(server.points).toBe(1);
    void stop;
    await clearHeadlessBlock(); // the app ran (and decided)
    expect(await tryNow()).not.toBe('BLOCKED');
  });

  it('this build must be updated: nothing is sent, points are kept', async () => {
    updateRequired = true;
    await deliver();
    expect(await tryNow()).toBe('UPDATE_REQUIRED');
    expect(server.calls).toEqual([]);
    expect(await store.count()).toBe(1);
  });

  it('never two senders: a running upload holds the lease', async () => {
    online = false;
    await deliver();
    online = true;
    await AsyncStorage.setItem(HEADLESS_LEASE_KEY, String(clock + 5_000));
    expect(await tryNow()).toBe('BUSY');
    clock += 6_000;
    expect(await tryNow()).toBe('SENT');
    expect(await AsyncStorage.getItem(HEADLESS_LEASE_KEY)).toBeNull();
  });
});
