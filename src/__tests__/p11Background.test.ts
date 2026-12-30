/**
 * Phase 11 (owner's phone, 2026-12-29: MIUI ended the app for 8.55 % CPU with the screen off): what the app does behind
 * the screen. Real migrations and engine (node:sqlite), mock server; every server call and every statement is counted.
 */
import '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, repos, setTrackingTurnWaitForTests, todayStr, useApp } from '../core/app';
import i18n from '../i18n';
import { getDb } from '../core/db/database';
import { demoBootstrap } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { needsTrackingConsent } from '../core/fieldwork/tracking';
import { deliverError, deliverSamples, onBackgroundError, onBackgroundSamples, resetBackgroundHub } from '../core/native/backgroundHub';
import { createMockAdapters } from '../core/native/mocks';
import { native, setNativeAdapters } from '../core/native/registry';
import type { BackgroundSample } from '../core/native/types';
import { FileUploadQueue } from '../core/fieldwork/files';
import { SqliteFileRefStore } from '../core/db/sqliteStores';
import { deliverHeadless } from '../core/tracking/headless';
import { forgetServiceNotice, loadTrackingWindow, noticeServiceGone, trackingStore } from '../core/tracking/sink';
import { sessionVault } from '../core/db/sessionVault';
import { KEYS } from '../core/storage';
import { stopApp } from '../testing/stopApp';

// Today, but always from noon (IST): the recording window ends at the organization's midnight, and some cases go on for more
// than half an hour (they failed shortly before midnight). The case over midnight sets its own time.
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

it('for comparison: one turn of the minute timer in front', async () => {
  await actions.foregroundTick();
  await settle();
  expect(calls).toContain('syncPull');
  if (process.env.SHOW_COUNTS) console.log('TICK', { calls: calls.length, statements, renders });
});

it('behind the screen the minute timer does nothing', async () => {
  actions.onAppState('background');
  await settle();
  reset();
  for (let i = 0; i < 5; i++) await actions.foregroundTick();
  await settle();
  expect({ calls, statements, renders }).toEqual({ calls: [], statements: 0, renders: 0 });
});

it('a position behind the screen is stored; no server call, no screen work while no upload is due', async () => {
  await deliverSamples([point()]); // the first upload of the day
  await settle();
  actions.onAppState('background');
  await settle();
  const before = await trackingStore().count();
  reset();
  await deliverSamples([point()]);
  await settle();
  expect(await trackingStore().count()).toBe(before + 1);
  expect({ calls, renders }).toEqual({ calls: [], renders: 0 });
  if (process.env.SHOW_COUNTS) console.log('POSITION', { statements });
});

it.each([
  ['the policy was read a moment ago: the upload goes alone', 0, ['trackingBatch']],
  ['the policy was read 16 minutes ago: it is read with the upload, nothing else', 16, ['trackingBatch', 'trackingConfig']],
] as const)('an upload that is due behind the screen; %s', async (_n, minutes, expected) => {
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now - minutes * 60_000);
  await actions.refreshTrackingConfig();
  clock.mockRestore();
  await settle();
  actions.onAppState('background');
  await trackingStore().getState().then((st) => trackingStore().setState({ ...st, lastSentAt: Date.now() - 16 * 60_000 }));
  reset();
  await deliverSamples([point()]);
  await settle();
  expect(calls).toEqual(expected);
  expect(await trackingStore().count()).toBe(0);
});

it('the server still misses a consent the phone has (given offline, waiting): the policy is read once, not with every upload', async () => {
  answers.set('trackingBatch', async () => ({ received: 1, stored: 0, active: false, inactiveReason: 'CONSENT_REQUIRED' }));
  await actions.refreshTrackingConfig();
  await settle();
  actions.onAppState('background');
  reset();
  for (let i = 0; i < 3; i++) {
    await trackingStore().getState().then((st) => trackingStore().setState({ ...st, lastSentAt: Date.now() - 16 * 60_000 }));
    await deliverSamples([point()]);
    await settle();
  }
  expect(calls.filter((c) => c === 'trackingBatch')).toHaveLength(3);
  expect(calls.filter((c) => c === 'trackingConfig')).toHaveLength(1);
});

describe('the tracking policy changes while the app is behind the screen (Android test 1fd44bb)', () => {
  const local = () => (native().push as unknown as { local: { title: string; body: string; data?: Record<string, unknown> }[] }).local;
  const NEW_POLICY = { ...CONFIG, active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { ...CONFIG.consent, policyHash: 'h2', accepted: false, acceptedAt: null } } as TrackingConfig;
  const refused = async () => { throw new ApiError('CONSENT_REQUIRED', 'consent', false, { disclosureVersion: 'v1', policyHash: 'h2' } as never); };
  const deliverDue = async () => {
    await trackingStore().getState().then((st) => trackingStore().setState({ ...st, lastSentAt: Date.now() - 16 * 60_000, retryAt: null } as never));
    await deliverSamples([point()]);
    await settle();
  };
  beforeEach(() => { local().length = 0; });

  it('a new consent is needed: recording stops and the person is told once', async () => {
    actions.onAppState('background');
    answers.set('trackingBatch', refused);
    answers.set('trackingConfig', async () => NEW_POLICY);
    await deliverDue();
    expect(os.registered).toBe(false);
    expect(local().map((n) => [n.body, n.data?.eventCode, n.data?.route])).toEqual([[i18n.t('tracking.consentAgain'), 'TRACKING_OFF', 'location-disclosure']]);
    await actions.syncTracking();
    await deliverDue();
    expect(local()).toHaveLength(1);
  });
  it('the organization switched tracking off: told with that reason', async () => {
    actions.onAppState('background');
    const off = { ...CONFIG, mode: 'DISABLED', active: false, inactiveReason: 'MODE_DISABLED' } as TrackingConfig;
    answers.set('trackingBatch', async () => ({ received: 1, stored: 0, active: false, inactiveReason: 'MODE_DISABLED' }));
    answers.set('trackingConfig', async () => off);
    await deliverDue();
    expect(os.registered).toBe(false);
    expect(local().map((n) => n.body)).toEqual([i18n.t('tracking.reason.MODE_DISABLED')]);
  });
  it('in front nothing is announced: the screen says it', async () => {
    answers.set('trackingConfig', async () => NEW_POLICY);
    await actions.refreshTrackingConfig();
    await settle();
    expect(os.registered).toBe(false);
    expect(local()).toEqual([]);
  });
  describe('and the new policy cannot be read', () => {
    const unread = async () => { throw new ApiError('NETWORK_ERROR', 'no', true); };
    const stored = () => sessionVault.getJSON<TrackingConfig>(KEYS.trackingConfig);
    const me = () => useApp.getState().me!.user.id;
    beforeEach(() => { answers.set('trackingConfig', unread); });
    afterEach(() => sessionVault.setJSON(KEYS.pendingTrackingConsent, null));

    it('a consent is missing: nothing new is recorded from the first refusal on, told once; what was recorded waits and goes with the new consent', async () => {
      actions.onAppState('background');
      const sent: { batchId: string; samples: unknown[] }[] = [];
      const real = api.trackingBatch;
      const send = jest.spyOn(api, 'trackingBatch').mockImplementation((b) => { sent.push(b as never); return real(b); });
      answers.set('trackingBatch', refused);
      const before = await trackingStore().count();
      for (let i = 0; i < 4; i++) {
        await deliverDue();
        expect([os.registered, (await trackingStore().count()) - before]).toEqual([false, 1]); // no last position either
      }
      expect(local().map((n) => n.body)).toEqual([i18n.t('tracking.consentAgain')]);
      // the app may be opened without a network: what is stored says it too, with the pair the phone can show
      expect(await stored()).toMatchObject({ active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { policyHash: 'h', accepted: false, acceptedAt: null } });
      const refusedIds = sent.map((b) => b.batchId);
      expect(refusedIds.length).toBeGreaterThan(0);

      answers.set('trackingConfig', async () => ({ ...NEW_POLICY, active: true, inactiveReason: null, consent: { ...NEW_POLICY.consent, accepted: true, acceptedAt: '2026-12-30T10:00:00Z' } }));
      answers.set('trackingBatch', async () => ({ received: 1, stored: 1, active: true, inactiveReason: null }));
      actions.onAppState('active');
      await actions.refreshTrackingConfig();
      await actions.uploadGps(true);
      await settle();
      expect(os.registered).toBe(true);
      expect(await trackingStore().count()).toBe(0);
      // the refused batch itself goes, not a copy; what the restarted recording takes itself is a batch of its own
      expect(new Set(refusedIds).size).toBe(1);
      expect(sent.slice(refusedIds.length).map((b) => b.batchId)).toContain(refusedIds[0]);
      send.mockRestore();
    });
    it('tracking was switched off: the same, with that reason', async () => {
      actions.onAppState('background');
      answers.set('trackingBatch', async () => ({ received: 1, stored: 0, active: false, inactiveReason: 'MODE_DISABLED' }));
      await deliverDue();
      expect(os.registered).toBe(false);
      expect(local().map((n) => n.body)).toEqual([i18n.t('tracking.reason.MODE_DISABLED')]);
      expect(await stored()).toMatchObject({ mode: 'DISABLED', active: false, inactiveReason: 'MODE_DISABLED', consent: { accepted: true } });
    });
    it('in front it stops too; the screen says it, no notice', async () => {
      answers.set('trackingBatch', refused);
      await deliverDue();
      expect(os.registered).toBe(false);
      expect(useApp.getState().tracker.reason).toBe('CONSENT_REQUIRED');
      expect(local()).toEqual([]);
    });
    it.each([
      ['answers what the server asks for: recording goes on', 'h2', true],
      ['is for an older policy: it stops', 'h', false],
    ])('a consent given offline waits and %s', async (_n, policyHash, goesOn) => {
      await sessionVault.setJSON(KEYS.pendingTrackingConsent, { disclosureVersion: 'v1', policyHash, idempotencyKey: 'k', userId: me() });
      actions.onAppState('background');
      answers.set('trackingBatch', refused);
      await deliverDue();
      expect([os.registered, local().length]).toEqual(goesOn ? [true, 0] : [false, 1]);
    });
    it.each([
      ['no connection', new ApiError('NETWORK_ERROR', 'no', true)],
      ['a time-out', new ApiError('TIMEOUT', 'no', true)],
      ['an error of the server', new ApiError('INTERNAL_ERROR', 'no', true, undefined, 500)],
    ])('%s is no refusal: recording goes on, every position is kept, nobody is told', async (_n, error) => {
      actions.onAppState('background');
      answers.set('trackingBatch', async () => { throw error; });
      const before = await trackingStore().count();
      for (let i = 1; i <= 4; i++) {
        await deliverDue();
        expect([os.registered, (await trackingStore().count()) - before]).toEqual([true, i]);
      }
      // …also when only the policy cannot be read, on its own turn after 15 minutes
      answers.set('trackingBatch', async () => ({ received: 1, stored: 1, active: true, inactiveReason: null }));
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now - 16 * 60_000);
      await actions.refreshTrackingConfig(); // the last try was 16 minutes ago
      clock.mockRestore();
      await settle();
      calls.length = 0;
      await deliverDue();
      expect(calls).toContain('trackingConfig');
      expect(os.registered).toBe(true);
      expect(local()).toEqual([]);
    });
  });
  describe('a refusal that was already on its way when the consent was given (review of 791043d)', () => {
    const GOOD = { ...CONFIG, consent: { ...CONFIG.consent, policyHash: 'h2' } } as TrackingConfig;
    const unread = async () => { throw new ApiError('NETWORK_ERROR', 'no', true); };
    const me = () => useApp.getState().me!.user.id;
    const seen = () => ({ recording: os.registered, asksAgain: needsTrackingConsent(useApp.getState().trackingConfig), told: local().length });
    const due = () => trackingStore().getState().then((st) => trackingStore().setState({ ...st, lastSentAt: Date.now() - 16 * 60_000, retryAt: null } as never));
    /** The first upload's refusal comes when it is let go; from then on the server takes the points. */
    const refusedLater = () => {
      let go: () => void = () => undefined;
      const wait = new Promise<void>((r) => { go = r; });
      let n = 0;
      answers.set('trackingBatch', async () => {
        if (n++ === 0) { await wait; return refused(); }
        return { received: 1, stored: 1, active: true, inactiveReason: null };
      });
      return () => go();
    };
    beforeEach(() => { answers.set('trackingConsent', async () => GOOD.consent); });
    afterEach(async () => {
      await sessionVault.setJSON(KEYS.pendingTrackingConsent, null);
      await AsyncStorage.removeItem(KEYS.lastTrackingConsent);
    });

    it.each([['can', true], ['cannot', false]])('given on the screen; the policy %s be read: recording goes on', async (_n, readable) => {
      answers.set('trackingBatch', refused);
      await deliverSamples([point()]); // a point waits
      useApp.setState({ trackingConfig: NEW_POLICY });
      await actions.syncTracking();
      await settle();
      await due();
      expect(await trackingStore().count()).toBeGreaterThan(0);
      const go = refusedLater();
      answers.set('trackingConfig', readable ? async () => GOOD : unread);
      const up = actions.uploadGps(true);
      await settle(50);
      expect(await actions.acceptTrackingConsent()).toBe('ACCEPTED');
      go();
      await up;
      await settle(400);
      expect(seen()).toEqual({ recording: true, asksAgain: false, told: 0 });
    });
    it.each([['can', true], ['cannot', false]])('given offline and sent behind the screen; the policy %s be read: recording goes on', async (_n, readable) => {
      useApp.setState({ trackingConfig: GOOD, consentQueued: true });
      await sessionVault.setJSON(KEYS.pendingTrackingConsent, { disclosureVersion: 'v1', policyHash: 'h2', idempotencyKey: 'k', userId: me() });
      await actions.syncTracking();
      actions.onAppState('background');
      const go = refusedLater();
      answers.set('trackingConfig', readable ? async () => GOOD : unread);
      await due();
      await deliverSamples([point()]);
      await settle(50);
      const sent = actions.flushTrackingConsent();
      await settle(50);
      go();
      await sent;
      await settle(400);
      expect(calls).toContain('trackingConsent');
      expect(seen()).toEqual({ recording: true, asksAgain: false, told: 0 });
    });
    it.each([
      ['from before the upload', 'h2', -60_000],
      ['for an older policy', 'h', 60_000],
    ])('a consent %s does not answer it: recording stops', async (_n, policyHash, ms) => {
      actions.onAppState('background');
      await AsyncStorage.setItem(KEYS.lastTrackingConsent, JSON.stringify({ disclosureVersion: 'v1', policyHash, acceptedAt: Date.now() + ms }));
      answers.set('trackingBatch', refused);
      answers.set('trackingConfig', unread);
      await deliverDue();
      expect(os.registered).toBe(false);
      expect(local()).toHaveLength(1);
    });
  });
  it("the system's own stop hangs: the window is closed and the person is told, once, also when the stop ends late", async () => {
    setTrackingTurnWaitForTests(100);
    const bg = native().background as unknown as { stop: () => Promise<void> };
    const stop = bg.stop;
    const late: (() => void)[] = [];
    bg.stop = () => new Promise<void>((r) => void late.push(r));
    try {
      actions.onAppState('background');
      answers.set('trackingBatch', refused);
      answers.set('trackingConfig', async () => NEW_POLICY);
      await deliverDue();
      await settle(800);
      expect((await loadTrackingWindow()).active).toBe(false);
      expect(local()).toHaveLength(1);
      late.forEach((r) => r());
      await actions.syncTracking();
      await settle(400);
      expect(local()).toHaveLength(1);
    } finally {
      bg.stop = stop;
      late.forEach((r) => r());
      setTrackingTurnWaitForTests(null);
    }
  });
});

describe('the notice that recording stands still goes when it is not true any more (Android test of 791043d)', () => {
  const push = () => native().push as unknown as { local: unknown[]; shown: Map<string, string> };
  const seen = () => [...push().shown.values()];
  const bg = () => native().background as unknown as { serviceRunning?: (ms: number) => Promise<boolean> };
  const perms = () => native().permissions as unknown as { set(c: string, s: unknown): void };
  const OFF = { ...CONFIG, mode: 'DISABLED', active: false, inactiveReason: 'MODE_DISABLED' } as TrackingConfig;
  const MISSING = { ...CONFIG, active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { ...CONFIG.consent, accepted: false, acceptedAt: null } } as TrackingConfig;
  /** Each reason as the phone comes to it behind the screen, and what ends it. */
  const told = {
    consent: async () => { actions.onAppState('background'); answers.set('trackingConfig', async () => MISSING); await actions.refreshTrackingConfig(); },
    policy: async () => { actions.onAppState('background'); answers.set('trackingConfig', async () => OFF); await actions.refreshTrackingConfig(); },
    permission: async () => { actions.onAppState('background'); perms().set('location', { state: 'denied', canAskAgain: false }); deliverError('NO_PERMISSIONS'); },
    service: async () => {
      actions.onAppState('background');
      bg().serviceRunning = async () => false;
      await noticeServiceGone();
    },
  };
  const again = async (config: TrackingConfig = CONFIG) => {
    actions.onAppState('active');
    perms().set('location', { state: 'granted', canAskAgain: true });
    bg().serviceRunning = async () => true;
    answers.set('trackingConfig', async () => config);
    await actions.refreshTrackingConfig();
    await actions.syncTracking();
    await settle();
  };
  const shownFor = async (why: keyof typeof told) => {
    await told[why]();
    await settle();
    expect(seen()).toHaveLength(1);
  };
  const day = (more: Record<string, unknown>) => {
    const spy = repos.attendance.forDate as unknown as jest.SpyInstance;
    const before = spy.getMockImplementation()!;
    spy.mockImplementation(async (...a: unknown[]) => ({ ...((await before(...a)) as object), ...more }));
    return () => spy.mockImplementation(before);
  };
  beforeEach(async () => { push().local.length = 0; push().shown.clear(); await forgetServiceNotice(); });
  afterEach(async () => { await again(); delete bg().serviceRunning; });

  it.each(['consent', 'policy', 'permission', 'service'] as const)('%s: gone as soon as recording runs again, the app opened by its icon', async (why) => {
    await shownFor(why);
    await again();
    expect(os.registered).toBe(true);
    expect(seen()).toEqual([]);
  });
  it('opened, but not agreed: it stays, also with a late position', async () => {
    await shownFor('consent');
    actions.onAppState('active');
    await actions.syncTracking();
    await deliverHeadless([point()]);
    await settle();
    expect(seen()).toEqual([i18n.t('tracking.consentAgain')]);
  });
  it('recording is asked for, but the service does not come: it stays; the next decision takes it away', async () => {
    await shownFor('consent');
    actions.onAppState('active');
    bg().serviceRunning = async () => false;
    answers.set('trackingConfig', async () => CONFIG);
    await actions.refreshTrackingConfig();
    await settle();
    expect([os.registered, seen().length]).toEqual([true, 1]);
    await again();
    expect(seen()).toEqual([]);
  });
  it('another reason takes the place of the first: never two', async () => {
    await shownFor('consent');
    await again();
    await shownFor('policy');
    expect(seen()).toEqual([i18n.t('tracking.reason.MODE_DISABLED')]);
  });
  it.each(['consent', 'policy'] as const)('%s: checked out without agreeing: gone', async (why) => {
    await shownFor(why);
    const restore = day({ checkOutAt: new Date().toISOString() });
    try {
      await actions.syncTracking();
      await settle();
      expect(seen()).toEqual([]);
    } finally { restore(); }
  });
  it('agreed outside the tracking hours: gone, nothing is recorded now', async () => {
    await shownFor('consent');
    await again({ ...CONFIG, workWindowOnly: true, trackingStart: '01:00', trackingEnd: '01:05' });
    expect([os.registered, seen()]).toEqual([false, []]);
  });
  it('the tracking module is switched off: gone', async () => {
    await shownFor('consent');
    const bootstrap = useApp.getState().bootstrap!;
    useApp.setState({ bootstrap: { ...bootstrap, modules: (bootstrap.modules as string[]).filter((m) => m !== 'gps_tracking') } as never });
    try {
      await actions.syncTracking();
      await settle();
      expect(seen()).toEqual([]);
    } finally { useApp.setState({ bootstrap }); }
  });
  it('the server says the module is not booked (any more): gone', async () => {
    await shownFor('consent');
    answers.set('trackingConfig', async () => { throw new ApiError('MODULE_NOT_ENABLED', 'off', false); });
    await actions.refreshTrackingConfig();
    await settle();
    expect(seen()).toEqual([]);
  });
  it('location is allowed again, but the consent is missing meanwhile: "location is off" goes', async () => {
    await shownFor('permission');
    useApp.setState({ trackingConfig: MISSING }); // else this harness, unlike the phone, would record without the permission
    answers.set('trackingConfig', async () => MISSING);
    actions.onAppState('active');
    await actions.refreshTrackingConfig();
    await settle();
    expect(seen()).toHaveLength(1); // still not allowed
    perms().set('location', { state: 'granted', canAskAgain: true });
    await actions.syncTracking();
    await settle();
    expect(seen()).toEqual([]);
  });
  it('a day that cannot be read is not over', async () => {
    await shownFor('consent');
    const spy = jest.spyOn(actions, 'workingDay').mockRejectedValue(new Error('locked'));
    try {
      await actions.syncTracking();
      await settle();
      expect(seen()).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });
});

it('back in front everything is read at once, also when a push-only run is still on its way', async () => {
  actions.onAppState('background');
  await settle();
  reset();
  await actions.syncNow();
  expect(calls).not.toContain('syncPull');
  void actions.syncNow();
  useApp.setState({ lastSyncAt: null });
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000); // the heartbeat's own limit of 30 s
  actions.onAppState('active');
  (Date.now as unknown as jest.SpyInstance).mockRestore?.();
  await settle(400);
  expect(calls).toEqual(expect.arrayContaining(['heartbeat', 'syncPull', 'notificationCount']));
  expect(useApp.getState().lastSyncAt).not.toBeNull();
});

it('a network that comes and goes behind the screen: nothing read; what waits is sent', async () => {
  actions.onAppState('background');
  await settle();
  reset();
  mockNet.cb!({ isConnected: false, isInternetReachable: false });
  mockNet.cb!({ isConnected: true, isInternetReachable: true });
  await settle();
  expect(calls).toEqual([]);
  mockNet.cb!({ isConnected: false, isInternetReachable: false });
  await actions.addTaskComment('00000000-0000-4000-9000-000000000001', 'Closed');
  mockNet.cb!({ isConnected: true, isInternetReachable: true });
  await settle(300);
  expect(calls).toContain('taskComment');
  expect(calls).not.toContain('syncPull');
  expect(calls).not.toContain('heartbeat');
});

it('unsent work behind the screen: tried again after 1, 2, 4 minutes … without reading; no timer once it is sent', async () => {
  answers.set('taskComment', async () => { throw new ApiError('NETWORK_ERROR', 'x', true); });
  await actions.addTaskComment('00000000-0000-4000-9000-000000000001', 'Later');
  await settle();
  const waits: number[] = [];
  let due: (() => void) | null = null;
  const realSet = globalThis.setTimeout;
  const timer = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...a: unknown[]) => {
    if ((ms ?? 0) >= 60_000 && [1, 2, 4, 8, 15].includes((ms ?? 0) / 60_000)) { waits.push(ms! / 60_000); due = fn; return realSet(() => undefined, 0); }
    return realSet(fn, ms, ...a);
  }) as never);
  try {
    actions.onAppState('background');
    await settle();
    reset();
    for (let i = 0; i < 2; i++) { due!(); await settle(); }
    expect(waits).toEqual([1, 2, 4]);
    expect(calls).toContain('taskComment');
    expect(calls).not.toContain('syncPull');
    answers.delete('taskComment');
    due!();
    await settle();
    expect(waits).toEqual([1, 2, 4]);
    expect((await engine.counts()).pending).toBe(0);
  } finally {
    timer.mockRestore();
  }
});

/** `Date.now()` and `new Date()` on one clock that goes on from `start` (only Date is faked, the timers are real). */
function clockFrom(start: number) {
  const began = performance.now();
  let on = 0;
  const show = () => jest.setSystemTime(start + on + Math.round(performance.now() - began));
  jest.useFakeTimers({
    now: start,
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  return { forward: (ms: number) => { on += ms; show(); }, end: () => void jest.useRealTimers() };
}
/** Today at that time on the organization's clock (IST). */
const orgAt = (hhmm: string) => Date.parse(`${todayStr()}T${hhmm}:00+05:30`);

// Review of 44b442b (S1): behind the screen nothing is read, so a day the server closed shows only in the upload's answer.
// The hour is fixed: the recording window ends at the organization's midnight (tracker.ts trackingUntil) and is decided
// again there. The last case crosses it: a day still open goes on being recorded (a night shift, P10-S1).
it.each([
  ['control: the day stays open', false, '12:00'],
  ['the server closed the day (automatic check-out, web)', true, '12:00'],
  ['the day stays open past midnight', false, '23:20'],
])('behind the screen; %s', async (_n, closed, from) => {
  const clock = clockFrom(orgAt(from));
  const openDay = jest.spyOn(repos.attendance, 'openDay');
  const forDateBefore = jest.mocked(repos.attendance.forDate).getMockImplementation()!; // the later cases go on with it
  try {
    const checkInAt = new Date(Date.now() - 3_600_000).toISOString();
    const open = { id: 'd1', date: '2026-12-22', checkInAt, checkInLat: 1, checkInLng: 1, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED', syncError: null };
    // the pull is what brings the closed day to the phone
    // both reads answer by date, as the real ones: after midnight only `openDay` finds the day that began yesterday
    const startDay = todayStr();
    const dayNow = () => ({ ...open, date: startDay, checkOutAt: closed && calls.includes('syncPull') ? new Date().toISOString() : null });
    jest.spyOn(repos.attendance, 'forDate').mockImplementation(async (d) => (d === startDay ? dayNow() : null) as never);
    openDay.mockImplementation(async (max) => (!dayNow().checkOutAt && startDay <= max ? dayNow() : null) as never);
    answers.set('trackingBatch', async () => (closed ? { received: 1, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' } : { received: 1, stored: 1, active: true, inactiveReason: null }));
    await actions.syncTracking();
    actions.onAppState('background');
    await settle();
    reset();
    expect(os.registered).toBe(true);
    for (let i = 0; i < 4; i++) {
      clock.forward(16 * 60_000);
      await actions.foregroundTick(); // Android runs the minute timer with each position
      await deliverSamples([point()]);
      await settle();
    }
    expect(os.registered).toBe(!closed);
    if (!closed) {
      // …and the next position is kept
      const before = await trackingStore().count();
      clock.forward(60_000);
      await deliverSamples([point()]);
      await settle();
      expect(await trackingStore().count()).toBe(before + 1);
    }
  } finally {
    openDay.mockRestore();
    jest.mocked(repos.attendance.forDate).mockImplementation(forDateBefore);
    clock.end();
  }
});

describe('night shift, app alive behind the screen: Android refuses a new start there (expo-location: ForegroundServiceStartNotAllowed)', () => {
  const push = () => native().push as unknown as { local: unknown[]; shown: Map<string, string> };
  const bg = () => native().background as unknown as { start: () => Promise<void>; stop: () => Promise<void> };
  const alarm: { set: ({ at: number; until: number | null } | null)[]; shown: boolean } = { set: [], shown: false };
  const night = async (from: string, config: TrackingConfig, run: (clock: ReturnType<typeof clockFrom>) => Promise<void>) => {
    alarm.set.length = 0;
    alarm.shown = false;
    Object.assign(bg(), { setHoursBegin: async (b: never) => void alarm.set.push(b), handledNoticeShown: async () => alarm.shown });
    const clock = clockFrom(orgAt(from));
    const { start, stop } = bg();
    let front = true;
    const stops = { n: 0 };
    bg().start = async () => { if (!front) throw new Error('ForegroundServiceStartNotAllowed'); await start(); };
    bg().stop = async () => { stops.n += 1; await stop(); };
    const startDay = todayStr();
    const open = { id: 'd1', date: startDay, checkInAt: new Date(Date.now() - 600_000).toISOString(), checkInLat: 1, checkInLng: 1, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED', syncError: null };
    const openDay = jest.spyOn(repos.attendance, 'openDay').mockImplementation(async (max) => (startDay <= max ? open : null) as never);
    push().shown.clear();
    push().local.length = 0;
    try {
      answers.set('trackingConfig', async () => config);
      await actions.refreshTrackingConfig();
      await actions.syncTracking();
      await settle();
      await trackingStore().getState().then((st) => trackingStore().setState({ ...st, lastSentAt: Date.now() - 16 * 60_000, retryAt: null } as never));
      stops.n = 0;
      front = false;
      actions.onAppState('background');
      await run(clock);
      return { stops: stops.n, shown: [...push().shown.values()], said: push().local.length };
    } finally {
      front = true;
      Object.assign(bg(), { start, stop, setHoursBegin: undefined, handledNoticeShown: undefined });
      openDay.mockRestore();
      clock.end();
      await actions.syncTracking();
      await settle();
    }
  };
  it.each([['no hours', CONFIG], ['hours 22:00-06:00', { ...CONFIG, workWindowOnly: true, trackingStart: '22:00', trackingEnd: '06:00' }]])('%s: over midnight nothing is stopped and every position is kept', async (_n, config) => {
    let sent = 0;
    answers.set('trackingBatch', async () => { sent += 1; return { received: 1, stored: 1, active: true, inactiveReason: null }; });
    const r = await night('23:20', config, async (clock) => {
      for (let i = 0; i < 5; i++) {
        clock.forward(16 * 60_000);
        await deliverSamples([point()]);
        await settle();
        expect([os.registered, await trackingStore().count()]).toEqual([true, 0]);
      }
    });
    expect(sent).toBeGreaterThanOrEqual(5);
    expect(r).toEqual({ stops: 0, shown: [], said: 0 });
  });
  it('after midnight the weekly off, the server says so: recording stops', async () => {
    const off = { ...CONFIG, trackingDays: 'WORK_DAYS' } as TrackingConfig;
    await night('23:20', off, async (clock) => {
      const orgDay = todayStr();
      clock.forward(16 * 60_000);
      await deliverSamples([point()]);
      await settle();
      expect(os.registered).toBe(true);
      for (let i = 0; i < 3; i++) {
        clock.forward(16 * 60_000);
        const serverTime = new Date().toISOString();
        if (todayStr() !== orgDay) {
          answers.set('trackingConfig', async () => ({ ...off, active: false, inactiveReason: 'NOT_TRACKING_DAY', serverTime }));
          answers.set('trackingBatch', async () => ({ received: 1, stored: 0, active: false, inactiveReason: 'NOT_TRACKING_DAY' }));
        }
        if (os.registered) await deliverSamples([point()]);
        await settle();
      }
      expect(os.registered).toBe(false);
    });
  });
  it('into the weekly off with a server that counts a shift as one day (P11-B182): recording goes on over midnight', async () => {
    const shift = todayStr();
    const work = { ...CONFIG, trackingDays: 'WORK_DAYS', workWindowOnly: true, trackingStart: '22:00', trackingEnd: '06:00', decidedBy: { date: shift, trackingDay: true, until: null } } as TrackingConfig;
    const r = await night('23:20', work, async (clock) => {
      for (let i = 0; i < 6; i++) {
        clock.forward(16 * 60_000);
        const serverTime = new Date().toISOString();
        answers.set('trackingConfig', async () => ({ ...work, active: true, inactiveReason: null, serverTime }));
        await deliverSamples([point()]);
        await settle();
        expect(os.registered).toBe(true);
      }
      expect(todayStr()).not.toBe(shift);
    });
    expect(r).toEqual({ stops: 0, shown: [], said: 0 });
  });
  it('checked in before the hours begin: they begin behind the screen, Android refuses, and the person is told at once, once', async () => {
    const r = await night('21:40', { ...CONFIG, workWindowOnly: true, trackingStart: '22:00', trackingEnd: '06:00' }, async (clock) => {
      expect(os.registered).toBe(false);
      clock.forward(21 * 60_000);
      await actions.syncTracking(); // the timer at the edge of the hours
      await actions.syncTracking();
      await settle();
      expect(os.registered).toBe(false);
    });
    expect([r.shown, r.said]).toEqual([[i18n.t('tracking.reopen')], 1]);
    expect(alarm.set.at(-1)).toBeNull(); // the phone's own alarm does not say it a second time
  });
  const HOURS = { ...CONFIG, workWindowOnly: true, trackingStart: '22:00', trackingEnd: '06:00' } as TrackingConfig;
  it('checked in before the hours begin: Android\'s own alarm knows when, and until when (the app may be ended until then)', async () => {
    await night('21:40', HOURS, async () => {
      expect(alarm.set.at(-1)).toEqual({ at: orgAt('22:00'), until: orgAt('22:00') + 8 * 3600_000, title: i18n.t('tracking.title'), body: i18n.t('tracking.reopen') });
    });
  });
  it('the alarm has told the person before the app woke up: not a second time', async () => {
    const r = await night('21:40', HOURS, async (clock) => {
      clock.forward(22 * 60_000);
      alarm.shown = true;
      await actions.syncTracking();
      await settle();
    });
    expect(r.said).toBe(0);
    expect(alarm.set.at(-1)).not.toBeNull(); // its notice stays until recording runs
  });
  it('checked out before the hours begin: the alarm is taken back', async () => {
    await night('21:40', HOURS, async () => {
      expect(alarm.set.at(-1)).not.toBeNull();
      jest.mocked(repos.attendance.openDay).mockResolvedValue({ id: 'd1', date: todayStr(), checkInAt: new Date(Date.now() - 600_000).toISOString(), checkOutAt: new Date().toISOString() } as never);
      await actions.syncTracking();
      await settle();
      expect(alarm.set.at(-1)).toBeNull();
    });
  });
  it('recording begins by itself: the alarm is taken back', async () => {
    await night('22:10', HOURS, async () => {
      expect(os.registered).toBe(true);
      expect(alarm.set.at(-1)).toBeNull();
    });
  });
});

it('the server closed the day while a send-only run is still going, or the read failed: asked again soon, not after 15 minutes', async () => {
  const real = Date.now;
  let on = 0;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => real() + on);
  const deliver = async () => {
    await trackingStore().getState().then((st) => trackingStore().setState({ ...st, lastSentAt: real() + on - 16 * 60_000 }));
    await deliverSamples([{ ...point(), t: new Date(real() + on).toISOString() }]);
    await settle();
  };
  on += 20 * 60_000; // well after whatever an earlier test read
  answers.set('trackingBatch', async () => ({ received: 1, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' }));
  const sync = jest.spyOn(actions, 'runSync').mockResolvedValue(null);
  actions.onAppState('background');
  await settle();
  const running = jest.spyOn(engine, 'isRunning').mockReturnValue(true);
  sync.mockClear();
  await deliver();
  const reads = () => sync.mock.calls.filter(([, sendOnly]) => !sendOnly).length;
  expect(reads()).toBe(0); // it would only join the run that reads nothing
  running.mockRestore();
  await deliver();
  expect(reads()).toBe(1); // no answer (null)
  on += 60_000;
  await deliver();
  expect(reads()).toBe(1);
  on += 90_000;
  await deliver();
  expect(reads()).toBe(2);
  sync.mockResolvedValue({ pushed: 0, accepted: 0, conflicts: 0, failed: 0, retrying: 0, pulled: 0, blocked: 0 });
  on += 3 * 60_000;
  await deliver();
  expect(reads()).toBe(3); // read
  on += 10 * 60_000;
  await deliver();
  expect(reads()).toBe(3);
  sync.mockRestore();
  clock.mockRestore();
});

it.each([['control: nothing waits', false], ['a photo waits', true]])('network back behind the screen; %s', async (_n, waits) => {
  jest.spyOn(SqliteFileRefStore.prototype, 'listAll').mockResolvedValue((waits ? [{ id: 'f', status: 'PENDING_UPLOAD', lastError: null }] : []) as never);
  const run = jest.spyOn(FileUploadQueue.prototype, 'run').mockResolvedValue({ uploaded: 0, failed: 0, retrying: 1, missing: 0, waiting: 0 });
  mockNet.cb!({ isConnected: false, isInternetReachable: false });
  actions.onAppState('background');
  await settle();
  run.mockClear(); reset();
  mockNet.cb!({ isConnected: true, isInternetReachable: true });
  await settle(400);
  expect(run.mock.calls.length > 0).toBe(waits);
  expect(calls).not.toContain('syncPull');
});

it('signed out: the notice that recording stands still goes too (last: nobody is signed in afterwards)', async () => {
  const shown = (native().push as unknown as { shown: Map<string, string> }).shown;
  actions.onAppState('background');
  answers.set('trackingConfig', async () => ({ ...CONFIG, active: false, inactiveReason: 'CONSENT_REQUIRED', consent: { ...CONFIG.consent, accepted: false, acceptedAt: null } }) as TrackingConfig);
  await actions.refreshTrackingConfig();
  await settle();
  expect(shown.size).toBe(1);
  actions.onAppState('active');
  await actions.logout();
  await settle();
  expect(shown.size).toBe(0);
});
