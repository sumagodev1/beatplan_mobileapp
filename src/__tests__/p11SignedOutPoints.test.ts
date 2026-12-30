/**
 * Phase 11 (owner's phone, 2026-12-29): signed in again at 17:30:14, and the server got a point of 17:29:06 — from the
 * time nobody was signed in. A tracking point counts only when it was taken after recording was switched on, and the
 * system's updates are really stopped at the sign-out. Real migrations and buffer (node:sqlite), mock server.
 */
import '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, orgToday, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { deliverSamples, onBackgroundError, onBackgroundSamples, resetBackgroundHub, setDefaultSampleSink } from '../core/native/backgroundHub';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import type { BackgroundConfig, BackgroundLocationAdapter, BackgroundSample, GeoFix } from '../core/native/types';
import { env } from '../config/env';
import { sessionVault } from '../core/db/sessionVault';
import { needsTrackingConsent } from '../core/fieldwork/tracking';
import { configureHeadless, deliverHeadless, type HeadlessOutcome } from '../core/tracking/headless';
import { liveHeadlessDeps } from '../core/tracking/headlessLive';
import { KEYS } from '../core/storage';
import { loadTrackingWindow, noteClockAhead, saveTrackingWindow, TRACKING_WINDOW_KEY, trackingStore } from '../core/tracking/sink';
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
const checkOut = () =>
  jest.spyOn(repos.attendance, 'forDate').mockImplementation(async () => ({ id: 'd1', date: '2026-12-22', checkInAt: day, checkInLat: 19.9, checkInLng: 73.7, checkOutAt: at(), checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' }) as never);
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

it('sign out while checked in, longer than one interval, sign in again: no point from in between', async () => {
  pass(MIN);
  const before = at();
  await deliverSamples([point(before)]);
  await settle();
  os.failStops = 9; // the owner's phone: the updates went on
  await actions.lockFallbackToLogin();
  expect(useApp.getState().session).toBe('signedOut');
  pass(27 * MIN);
  const between = at(-MIN);
  await signIn();
  await deliverSamples([point(between)]); // the system hands over its last known position first
  pass(20 * MIN);
  const after = at();
  await deliverSamples([point(after)]);
  await actions.uploadGps(true);
  const all = [...(await stored()), ...sent];
  expect(all).not.toContain(between);
  expect(all).toContain(after);
  expect(all).toContain(before); // what was recorded while signed in still goes
});

it('the same with the app closed meanwhile (points come to the background task)', async () => {
  os.failStops = 9;
  await actions.lockFallbackToLogin();
  actions.dispose();
  resetBackgroundHub();
  setDefaultSampleSink(async (s) => void (await deliverHeadless(s)));
  pass(20 * MIN);
  const one = at();
  await deliverSamples([point(one)]);
  pass(20 * MIN);
  const two = at();
  await actions.start();
  await settle();
  await signIn();
  await deliverSamples([point(two)]);
  await actions.uploadGps(true);
  const all = [...(await stored()), ...sent];
  expect(all).not.toContain(one);
  expect(all).not.toContain(two);
});

it('a sign-out cut off before recording was switched off: the next sign-in does not take over its open window', async () => {
  const open = await AsyncStorage.getItem(TRACKING_WINDOW_KEY);
  await actions.lockFallbackToLogin();
  await AsyncStorage.setItem(TRACKING_WINDOW_KEY, open!);
  pass(20 * MIN);
  const between = at(-MIN);
  await signIn();
  await deliverSamples([point(between)]);
  expect(await stored()).not.toContain(between);
});

it.each([
  ['the first stop fails', () => { os.failStops = 1; }],
  ['the system first says nothing is running', () => { os.statusBroken = true; }],
] as const)('sign-out: %s → the updates are off afterwards', async (_n, breakIt) => {
  breakIt();
  await actions.logout();
  expect(os.registered).toBe(false);
});

it('the stop never worked at the sign-out: stopped when the signed-out app comes to the front', async () => {
  os.failStops = 3;
  await actions.logout();
  expect(os.registered).toBe(true);
  await actions.onResume();
  await settle();
  expect(os.registered).toBe(false);
});

it('after a stop (break, tracking hours) a position from before the new start does not count; an open window keeps its start', async () => {
  pass(MIN);
  useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
  await actions.syncTracking();
  pass(10 * MIN);
  const paused = at(-MIN);
  useApp.setState({ trackingConfig: CONFIG });
  await actions.syncTracking();
  pass(5 * MIN);
  const mine = at(-MIN);
  await actions.syncTracking(); // decided again (a sync, a restart): the window stays open since its start
  await deliverSamples([point(paused), point(mine)]);
  const all = [...(await stored()), ...sent];
  expect(all).not.toContain(paused);
  expect(all).toContain(mine);
});

it('a check-out with the last known position: the point has the time it was taken, not now', async () => {
  pass(2 * MIN);
  const taken = at(-90_000);
  jest.spyOn(mocks.location, 'current').mockResolvedValue({ lat: 19.9, lng: 73.7, accuracyM: 10, capturedAt: taken });
  checkOut();
  await actions.syncTracking();
  await settle();
  expect(os.registered).toBe(false);
  expect([...(await stored()), ...sent]).toContain(taken);
});

it.each([
  ['tracking was switched off', { mode: 'DISABLED' }],
  ['a new consent is needed', { active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { ...CONFIG.consent, accepted: false, acceptedAt: null } }],
] as const)('%s: recording ends without a last position', async (_n, change) => {
  pass(2 * MIN);
  const taken = at(-90_000);
  jest.spyOn(mocks.location, 'current').mockResolvedValue({ lat: 19.9, lng: 73.7, accuracyM: 10, capturedAt: taken });
  useApp.setState({ trackingConfig: { ...CONFIG, ...change } as TrackingConfig });
  await actions.syncTracking();
  await settle();
  expect(os.registered).toBe(false);
  expect([...(await stored()), ...sent]).not.toContain(taken);
});

describe('the open day after a sign-out (said on the sign-in screens)', () => {
  const restart = async () => {
    actions.dispose();
    useApp.setState({ dayLeftOpen: null });
    await actions.start();
    await settle();
  };
  it.each([['lock screen', () => actions.lockFallbackToLogin()], ['log out', () => actions.logout(true)]] as const)('%s: kept over a restart, gone with the next sign-in', async (_n, leave) => {
    await leave();
    expect(useApp.getState().dayLeftOpen).toBe(orgToday());
    await restart();
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', dayLeftOpen: orgToday() });
    await signIn();
    expect(useApp.getState().dayLeftOpen).toBeNull();
    await restart();
    expect(useApp.getState().dayLeftOpen).toBeNull();
  });
  // the clock of this file is noon, where the organization's day and the UTC date are always the same (review of 716011d, D1)
  it('just after midnight of the organization (UTC still the day before): the day is the organization\'s', async () => {
    const night = Date.parse(`${orgToday()}T00:30:00+05:30`) + 86_400_000;
    jest.useFakeTimers({ now: night, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      expect(orgToday()).not.toBe(new Date().toISOString().slice(0, 10));
      await actions.logout(true);
      expect(useApp.getState().dayLeftOpen).toBe(orgToday());
    } finally {
      jest.useRealTimers();
    }
  });
  it('no open day → nothing is said; a storage that does not answer never holds the sign-out up', async () => {
    const open = jest.spyOn(actions, 'dayOpen').mockResolvedValue(false);
    await actions.logout(true);
    expect(useApp.getState().dayLeftOpen).toBeNull();
    await signIn();
    open.mockReturnValue(new Promise(() => undefined));
    const t = real();
    await actions.logout(true);
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', dayLeftOpen: null });
    expect(real() - t).toBeLessThan(5000);
    open.mockRestore();
  });
});

/** Switched off, five minutes, on again: a new opening, like after a break. */
async function reopen() {
  useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
  await actions.syncTracking();
  pass(5 * MIN);
  useApp.setState({ trackingConfig: CONFIG });
  await actions.syncTracking();
  await settle();
}
const kept = async () => [...(await stored()), ...sent];
/** The app is gone; the system runs only the task. */
const closeApp = () => {
  actions.dispose();
  resetBackgroundHub();
  setDefaultSampleSink(async (s) => void (await deliverHeadless(s)));
};

describe('the phone\'s clock (review of f8c2b8c)', () => {
  it.each([['app open', false], ['app closed', true]] as const)('10 minutes ahead, positions with satellite time, %s: at most the first delivery is lost; nothing from before the opening', async (_n, closed) => {
    jest.spyOn(mocks.location, 'current').mockResolvedValue(null); // no new position at the start: the worst case
    useApp.setState({ clockOffsetMs: 10 * MIN });
    const before = at(-10 * MIN); // satellite time, taken before the break
    await reopen();
    if (closed) closeApp();
    const cached = at(-10 * MIN - 1000); // the last known one, taken just before the opening — in either clock
    await deliverSamples([point(cached)]);
    pass(MIN);
    const second = at(-10 * MIN);
    const phoneTime = at(-7 * MIN); // the phone's clock: taken 6 minutes before the opening
    await deliverSamples([point(before), point(phoneTime), point(second)]);
    pass(MIN);
    const third = at(-10 * MIN);
    await deliverSamples([point(third)]);
    const all = await kept();
    expect(all).toEqual(expect.arrayContaining([second, third]));
    for (const t of [before, cached, phoneTime]) expect(all).not.toContain(t);
  });

  it('the server\'s time is heard only after the opening: the window learns it; a closed window stays closed', async () => {
    jest.spyOn(mocks.location, 'current').mockResolvedValue(null);
    await reopen();
    await noteClockAhead(10 * MIN);
    await deliverSamples([point(at(-10 * MIN - 1000))]);
    pass(MIN);
    const p = at(-10 * MIN);
    await deliverSamples([point(p)]);
    expect(await kept()).toContain(p);
    const closing = saveTrackingWindow({ active: false, until: null });
    await Promise.all([closing, noteClockAhead(0), noteClockAhead(5 * MIN)]);
    expect((await loadTrackingWindow()).active).toBe(false);
  });

  it.each([['app open', false], ['app closed', true]] as const)('set back 10 minutes while recording, %s: points go on with this delivery; one from before the opening is not kept', async (_n, closed) => {
    await reopen();
    shift -= 10 * MIN;
    if (closed) closeApp();
    const old = at(-3000); // real time: three seconds old, but the window was opened a moment ago
    const now = at();
    await deliverSamples([point(old), point(now)]);
    pass(MIN);
    const next = at();
    await deliverSamples([point(next)]);
    const all = await kept();
    expect(all).toEqual(expect.arrayContaining([now, next]));
    expect(all).not.toContain(old);
  });
});

describe('recording switched on', () => {
  it('asks once for a new position, so periodic mode has a first point at once', async () => {
    const current = jest.spyOn(mocks.location, 'current');
    await reopen();
    const asked = () => current.mock.calls.filter(([o]) => (o as { fresh?: boolean }).fresh).length;
    expect(asked()).toBe(1);
    expect((await kept()).length).toBeGreaterThan(0);
    await actions.syncTracking(); // decided again: still open
    await settle();
    expect(asked()).toBe(1);
  });
  it('signed out before that position arrives: not kept', async () => {
    let answer!: (f: GeoFix) => void;
    useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
    await actions.syncTracking();
    jest.spyOn(mocks.location, 'current').mockReturnValue(new Promise((r) => { answer = r; }));
    useApp.setState({ trackingConfig: CONFIG });
    await actions.syncTracking();
    await actions.lockFallbackToLogin();
    pass(1000);
    const late = at();
    answer({ lat: 1, lng: 1, accuracyM: 5, capturedAt: late });
    await settle();
    expect(await kept()).not.toContain(late);
  });
});

it('a stop (check-out, break) while the system does not say whether it is running: stopped all the same', async () => {
  jest.spyOn(os, 'status').mockResolvedValueOnce({ running: false, unknown: true, provider: 'expo' } as never);
  useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
  await actions.syncTracking();
  expect(os.registered).toBe(false);
});

describe('P11-C85: the policy changes while the app is closed', () => {
  const needed = { ...CONFIG, active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { ...CONFIG.consent, policyHash: 'h2', accepted: false, acceptedAt: null } } as TrackingConfig;
  const refused = () => new ApiError('CONSENT_REQUIRED', 'x', false, { disclosureVersion: 'v1', policyHash: 'h2' }, 403);
  let refuse: () => ApiError | null;
  let outcomes: (HeadlessOutcome | null)[];
  /** Only the system's task is left; it uses the phone's real storage. */
  const closeApp = async () => {
    await sessionVault.setJSON(KEYS.trackingConfig, useApp.getState().trackingConfig);
    actions.dispose();
    resetBackgroundHub();
    outcomes = [];
    (env as { apiMode: string }).apiMode = 'live';
    const live = liveHeadlessDeps()!;
    (env as { apiMode: string }).apiMode = 'mock';
    configureHeadless({ ...live, isOnline: async () => true, send: async (b) => { const e = refuse(); if (e) throw e; return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }; } });
    setDefaultSampleSink(async (x) => void outcomes.push(await deliverHeadless(x)));
  };
  const position = async () => {
    pass(21 * MIN);
    const t = at();
    await deliverSamples([point(t)]);
    await settle();
    return t;
  };
  beforeEach(() => { refuse = refused; });
  afterEach(() => {
    configureHeadless(null);
    (env as { apiMode: string }).apiMode = 'mock';
  });

  it('stopped; opened without a network it stays off; after agreeing it records again and what waited goes', async () => {
    await closeApp();
    const waiting = await position();
    expect(outcomes).toEqual(['SWITCHED_OFF']);
    expect(os.registered).toBe(false);
    expect(await stored()).toContain(waiting);
    jest.spyOn(api, 'trackingConfig').mockRejectedValue(new ApiError('NETWORK_ERROR', 'x', true));
    jest.spyOn(api, 'trackingBatch').mockRejectedValue(refused());
    await actions.start();
    await settle();
    await actions.syncTracking();
    expect(needsTrackingConsent(useApp.getState().trackingConfig)).toBe(true);
    expect(os.registered).toBe(false);
    // a tap on the notice starts the app: the consent is asked first, also without a network
    useApp.setState({ needsProfileConfirm: false }); // the demo person's first sign-in
    expect(mocks.push.local.map((n) => n.data?.eventCode)).toEqual(['TRACKING_OFF']);
    expect(needsTrackingConsent(useApp.getState().trackingConfig) && actions.nextRoute()).toBe('/(app)/location-disclosure');
    jest.spyOn(api, 'trackingConfig').mockResolvedValue(needed as never);
    await actions.refreshTrackingConfig();
    await settle();
    expect(os.registered).toBe(false);
    jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => {
      sent.push(...b.samples.map((x: { recordedAt: string }) => x.recordedAt));
      return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null } as never;
    });
    jest.spyOn(api, 'trackingConsent').mockResolvedValue({ ...needed.consent, accepted: true } as never);
    expect(await actions.acceptTrackingConsent()).toBe('ACCEPTED');
    await settle();
    expect(os.registered).toBe(true);
    expect(sent).toContain(waiting);
  });

  it('a consent given offline for exactly this policy waits: goes on; for an older one: stops', async () => {
    useApp.setState({ online: false, trackingConfig: needed });
    expect(await actions.acceptTrackingConsent()).toBe('QUEUED');
    await settle();
    expect(os.registered).toBe(true);
    await closeApp();
    await position();
    expect(outcomes.at(-1)).toBe('FAILED');
    expect(os.registered).toBe(true);
    refuse = () => new ApiError('CONSENT_REQUIRED', 'x', false, { disclosureVersion: 'v1', policyHash: 'h3' }, 403);
    await position();
    expect(outcomes.at(-1)).toBe('SWITCHED_OFF');
    expect(os.registered).toBe(false);
  });
});

/** Emulator round on 55e70a9: consent accepted 70 s before the sign-out, 6 points deleted that waited for the pause. */
describe('points refused for a missing consent', () => {
  const needed = { ...CONFIG, consent: { ...CONFIG.consent, accepted: false, acceptedAt: null } } as TrackingConfig;
  const noConsent = () => new ApiError('CONSENT_REQUIRED', 'consent', false, undefined, 403);
  const take = async (b: { samples: { recordedAt: string }[] }) => {
    sent.push(...b.samples.map((s) => s.recordedAt));
    return { received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null } as never;
  };
  let waiting: string;
  beforeEach(async () => {
    jest.spyOn(api, 'trackingBatch').mockRejectedValue(noConsent());
    jest.spyOn(api, 'trackingConfig').mockResolvedValue(needed as never);
    pass(MIN);
    waiting = at();
    await deliverSamples([point(waiting)]);
    await actions.uploadGps(true);
    await settle();
    jest.spyOn(api, 'trackingBatch').mockImplementation(take as never);
    await actions.uploadGps(); // the pause: nothing goes by itself
    expect(sent).not.toContain(waiting);
    useApp.setState({ trackingConfig: needed });
    jest.spyOn(api, 'trackingConsent').mockResolvedValue(CONFIG.consent as never);
  });

  it('accepted → they go at once', async () => {
    expect(await actions.acceptTrackingConsent()).toBe('ACCEPTED');
    await settle();
    expect(sent).toContain(waiting);
  });

  it('accepted while an upload is still being refused → its pause does not hold them', async () => {
    let answer!: () => void;
    jest.spyOn(api, 'trackingBatch').mockReturnValueOnce(new Promise((_r, no) => { answer = () => no(noConsent()); }));
    void actions.uploadGps(true);
    await settle();
    await actions.acceptTrackingConsent();
    await settle();
    expect(sent).not.toContain(waiting);
    answer();
    await settle();
    expect(sent).toContain(waiting);
  });

  it('accepted offline → they go once the consent is on the server', async () => {
    useApp.setState({ online: false });
    expect(await actions.acceptTrackingConsent()).toBe('QUEUED');
    await settle();
    expect(sent).not.toContain(waiting);
    useApp.setState({ online: true });
    jest.spyOn(api, 'trackingConfig').mockResolvedValue(CONFIG as never);
    await actions.flushTrackingConsent();
    await settle();
    expect(sent).toContain(waiting);
  });

  it('before the sign-out question: sent although the pause runs, so nothing is left to lose', async () => {
    expect((await actions.pendingWork()).samples).toBeGreaterThan(0);
    await actions.lastTryForPoints();
    expect(sent).toContain(waiting);
    expect((await actions.pendingWork()).samples).toBe(0);
  });

  it('a server that does not answer holds the question up about 3 s; without network not at all', async () => {
    const send = jest.spyOn(api, 'trackingBatch').mockReturnValue(new Promise(() => undefined));
    send.mockClear();
    let t = real();
    await actions.lastTryForPoints();
    expect(send).toHaveBeenCalledTimes(1);
    expect(real() - t).toBeGreaterThan(2500);
    expect(real() - t).toBeLessThan(4500);
    expect((await actions.pendingWork()).samples).toBeGreaterThan(0); // still named in the question
    useApp.setState({ online: false });
    t = real();
    await actions.lastTryForPoints();
    expect(send).toHaveBeenCalledTimes(1);
    expect(real() - t).toBeLessThan(500);
  });
});
