/**
 * Review of e9cbf7b (race R1, privacy): tracking decisions run one after the other — a check-out, sign-out, device
 * revocation, session end, a policy that went away or a lost permission is never followed by an older decision that
 * starts the tracker again; a native call that hangs holds none of them up for good. R1–R3 and T1–T4 from the reviewer.
 */
import { act, waitFor } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, api, engine, repos, setGpsStoreForTests, setTrackingTurnWaitForTests, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { MemorySampleStore } from '../core/tracking/buffer';
import { ApiError } from '../core/api/types';
import * as sink from '../core/tracking/sink';

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => ({
    execAsync: jest.fn(), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
    runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  })),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
}));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));



const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const boot = (step: boolean): Bootstrap => ({ ...demoBootstrap, policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), startFieldWorkStep: step } } }) as Bootstrap;
const CONFIG: TrackingConfig = {
  mode: 'PERIODIC', periodicMinutes: 10, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'ALL_DAYS', trackingStart: null, trackingEnd: null,
  workWindowOnly: false, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const DAY = { id: 'd1', date: '2026-12-22', checkInAt: new Date(Date.now() - 3600_000).toISOString(), checkInLat: 19.9, checkInLng: 73.7, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1 };
let mocks: MockAdapters;
let store: MemorySampleStore;
let extras: Record<string, unknown> = {};

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  useLocalSearchParams.mockReturnValue({});
  mocks = createMockAdapters();
  setNativeAdapters(mocks);
  store = new MemorySampleStore();
  setGpsStoreForTests(store);
  extras = {};
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(true), trackingConfig: CONFIG });
  jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ ...DAY, syncStatus: 'SYNCED' } as never);
  jest.spyOn(repos.attendance, 'extras').mockImplementation(async () => extras as never);
});
afterEach(() => jest.useRealTimers());
afterAll(() => {
  setNativeAdapters(null);
  setGpsStoreForTests(null);
  return i18n.changeLanguage('en');
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const state = async (real: () => Promise<{ running: boolean }>) => ({ running: (await real()).running, active: (await sink.loadTrackingWindow()).active });
describe('tracking decisions one after the other (review of e9cbf7b)', () => {
  const closed = () => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ ...DAY, checkOutAt: new Date().toISOString(), syncStatus: 'SYNCED' } as never);
  };
  it('R1 check-out while a changed policy is being applied: nothing runs afterwards', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    expect((await mocks.background.status()).running).toBe(true);
    // the policy changes (sync); its re-decision is under way when the check-out runs
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
    const real = mocks.background.status.bind(mocks.background);
    let n = 0;
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => { go = r; });
    jest.spyOn(mocks.background, 'status').mockImplementation(async () => { n += 1; const s = await real(); if (n === 1) await gate; return s; });
    await act(async () => {
      const a = actions.syncTracking();
      while (n === 0) await tick();
      closed();
      const b = actions.syncTracking(); // what attendanceCheckOut calls at its end
      await Promise.race([b, tick(300)]);
      go();
      await Promise.all([a, b]);
    });
    const w = await sink.loadTrackingWindow();
    expect({ running: (await real()).running, windowActive: w.active, reason: useApp.getState().tracker.reason }).toEqual({ running: false, windowActive: false, reason: 'CHECKED_OUT' });
  });
  it('R2 in background the new options are refused: the tracker goes on, and the next foreground run gives them', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    const start = jest.spyOn(mocks.background, 'start').mockRejectedValueOnce(new Error('Foreground service cannot be started when the application is in the background'));
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
    await act(async () => { await actions.syncTracking(); });
    expect(useApp.getState().tracker).toMatchObject({ running: true, reason: null });
    expect((await sink.loadTrackingWindow()).active).toBe(true);
    await act(async () => { await actions.syncTracking(); });
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]![0]).toMatchObject({ accuracy: 'HIGH' });
    expect(useApp.getState().tracker).toMatchObject({ running: true, error: null });
  });
  it('R3 a missing limit starts nothing by itself; mode DISABLED stops; DISABLED -> PERIODIC and GEOFENCE -> PERIODIC start', async () => {
    useApp.setState({ bootstrap: boot(false) });
    const start = jest.spyOn(mocks.background, 'start');
    const run = async (c: unknown) => { useApp.setState({ trackingConfig: c as never }); await act(async () => { await actions.syncTracking(); }); return (await mocks.background.status()).running; };
    expect(await run(null)).toBe(false);
    expect(await run({ ...CONFIG, mode: 'DISABLED', accuracyThresholdM: null })).toBe(false);
    expect(await run({ ...CONFIG, consent: { ...CONFIG.consent, accepted: false }, accuracyThresholdM: null })).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(await run({ ...CONFIG, mode: 'GEOFENCE' })).toBe(true);
    expect(await run({ ...CONFIG, accuracyThresholdM: null })).toBe(true);
    expect(start.mock.calls.map((c) => [c[0].mode, c[0].accuracy])).toEqual([['GEOFENCE', 'BALANCED'], ['PERIODIC', 'HIGH']]);
    expect(await run({ ...CONFIG, mode: 'DISABLED' })).toBe(false);
    closed();
    expect(await run({ ...CONFIG, accuracyThresholdM: null })).toBe(false);
  });

  /** a decision under way: its first status read waits for `go()` */
  const underWay = () => {
    const real = mocks.background.status.bind(mocks.background);
    let n = 0;
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => { go = r; });
    jest.spyOn(mocks.background, 'status').mockImplementation(async () => { n += 1; const s = await real(); if (n === 1) await gate; return s; });
    return { real, go: () => go(), started: async () => { while (n === 0) await tick(); } };
  };
  const running = async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => { await actions.syncTracking(); });
    expect((await mocks.background.status()).running).toBe(true);
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } }); // a changed policy: a restart is decided
  };
  it.each([
    ['sign-out', () => actions.logout(false)],
    ['device revoked', () => actions.handleDeviceRevoked(false)],
  ])('R4 %s while a decision is under way: nothing runs afterwards, the window is closed for nobody', async (_, end) => {
    await running();
    const w = underWay();
    await act(async () => {
      const a = actions.syncTracking();
      await w.started();
      const b = end();
      await Promise.race([b, tick(300)]);
      w.go();
      await Promise.all([a, b]);
    });
    expect((await w.real()).running).toBe(false);
    expect(await sink.loadTrackingWindow()).toMatchObject({ active: false, userId: null });
    expect(useApp.getState().tracker.running).toBe(false);
  });
  it('R5 the session ends (endSession: organization suspended, session ended, lock fallback) while a decision is under way: nothing runs afterwards', async () => {
    await running();
    const w = underWay();
    await act(async () => {
      const a = actions.syncTracking();
      await w.started();
      // endSession — the path of a suspended organization, a session the server ended, the lock fallback
      const b = actions.lockFallbackToLogin();
      await Promise.race([b, tick(300)]);
      w.go();
      await Promise.all([a, b]);
      for (let i = 0; i < 50 && useApp.getState().session === 'signedIn'; i++) await tick(20);
      await tick(50);
    });
    expect(useApp.getState().session).not.toBe('signedIn');
    expect((await w.real()).running).toBe(false);
    expect(await sink.loadTrackingWindow()).toMatchObject({ active: false, userId: null });
  });
  it('R6 the policy goes away while a decision is under way: nothing runs afterwards', async () => {
    await running();
    const w = underWay();
    await act(async () => {
      const a = actions.syncTracking();
      await w.started();
      jest.spyOn(api, 'trackingConfig').mockRejectedValue(new ApiError('MODULE_NOT_ENABLED', 'x', false, undefined, 403));
      const b = actions.refreshTrackingConfig().catch(() => undefined);
      await Promise.race([b, tick(300)]);
      w.go();
      await Promise.all([a, b]);
    });
    expect((await w.real()).running).toBe(false);
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'NO_CONFIG' });
  });
  it('R6 the permission is lost while a decision is under way: nothing runs afterwards', async () => {
    await running();
    const w = underWay();
    await act(async () => {
      const a = actions.syncTracking();
      await w.started();
      mocks.permissions.set('location', { state: 'denied', canAskAgain: false, scope: 'none' } as never);
      mocks.background.fail('PERMISSION_DENIED');
      await tick(300);
      w.go();
      await a;
      for (let i = 0; i < 50 && (await w.real()).running; i++) await tick(20);
    });
    expect((await w.real()).running).toBe(false);
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'PERMISSION' });
  });

  describe('a native call that hangs', () => {
    beforeEach(() => setTrackingTurnWaitForTests(50));
    afterEach(() => setTrackingTurnWaitForTests(null));
    const hangAll = () => {
      const real = mocks.background.status.bind(mocks.background);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      jest.spyOn(mocks.background, 'status').mockImplementation(async () => { await gate; return real(); });
      return { real, release: () => release() };
    };
    it('R7 check-out goes on after the bound; recording ends (window closed); the hung decision starts nothing later', async () => {
      await running();
      const h = hangAll();
      const start = jest.spyOn(mocks.background, 'start');
      let first!: Promise<void>;
      await act(async () => {
        first = actions.syncTracking();
        await tick(10);
        closed();
        await actions.syncTracking(); // what attendanceCheckOut awaits: returns
      });
      expect((await sink.loadTrackingWindow()).active).toBe(false);
      expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'CHECKED_OUT' });
      await act(async () => { h.release(); await first; await tick(100); });
      expect(start).not.toHaveBeenCalled();
      expect((await h.real()).running).toBe(false);
      expect((await sink.loadTrackingWindow()).active).toBe(false);
    });
    it('R8 sign-out goes on after the bound; the window is closed for nobody; nothing starts later', async () => {
      await running();
      const h = hangAll();
      const start = jest.spyOn(mocks.background, 'start');
      let first!: Promise<void>;
      await act(async () => {
        first = actions.syncTracking();
        await tick(10);
        await actions.logout(false);
      });
      expect(useApp.getState().session).not.toBe('signedIn');
      expect(await sink.loadTrackingWindow()).toMatchObject({ active: false, userId: null });
      await act(async () => { h.release(); await first; await tick(100); });
      expect(start).not.toHaveBeenCalled();
      expect((await h.real()).running).toBe(false);
    });
    it('R9 a restart that hangs in the OS and finishes after the check-out: decided again, it stops', async () => {
      await running();
      const realStart = mocks.background.start.bind(mocks.background);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      jest.spyOn(mocks.background, 'start').mockImplementation(async (c) => { await gate; return realStart(c); });
      let first!: Promise<void>;
      await act(async () => {
        first = actions.syncTracking(); // restart with the new options: hangs
        await tick(10);
        closed();
        await actions.syncTracking(); // check-out
      });
      expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'CHECKED_OUT' });
      await act(async () => { release(); await first; await tick(200); });
      await waitFor(async () => expect((await mocks.background.status()).running).toBe(false));
      expect((await sink.loadTrackingWindow()).active).toBe(false);
    });
  });

  describe('review of 502eebe', () => {
    afterEach(() => { setTrackingTurnWaitForTests(null); actions.dispose(); });
    it('T1 checked in before the tracking hours: the re-check at their start is planned', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-22T03:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
      useApp.setState({ bootstrap: boot(false), trackingConfig: { ...CONFIG, workWindowOnly: true, trackingStart: '09:00', trackingEnd: '18:00' } });
      const timers = jest.spyOn(globalThis, 'setTimeout');
      await act(async () => { await actions.syncTracking(); });
      expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'OUTSIDE_HOURS' });
      expect(timers.mock.calls.map((c) => c[1] ?? 0).filter((ms) => ms > 1_700_000 && ms < 1_900_000)).toHaveLength(1);
    });
    it('T2 sign-out waits for a sync; the app is opened again meanwhile: tracking stays off', async () => {
      useApp.setState({ bootstrap: boot(false) });
      await act(async () => { await actions.syncTracking(); });
      let idle: () => void = () => undefined;
          const wi = jest.spyOn(engine, 'whenIdle').mockImplementation(() => new Promise((r) => { idle = () => r(true); }));
      await act(async () => {
        const out = actions.logout(false);
        while (!wi.mock.calls.length) await tick(5);
        expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
        await actions.syncTracking(); // AppState active
        idle();
        await out;
      });
      expect(useApp.getState().session).not.toBe('signedIn');
      expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
    });
    it('T3 a stop that hangs past the bound finishes after a later start: the open day is still recorded', async () => {
      setTrackingTurnWaitForTests(50);
      useApp.setState({ bootstrap: boot(false) });
      await act(async () => { await actions.syncTracking(); });
      const real = mocks.background.stop.bind(mocks.background);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      jest.spyOn(mocks.background, 'stop').mockImplementationOnce(async () => { await gate; return real(); });
      let off!: Promise<void>;
      await act(async () => {
        useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
        off = actions.syncTracking();
        await tick(10);
        useApp.setState({ trackingConfig: CONFIG }); // switched on again
        await actions.syncTracking();
        release();
        await off;
        await tick(200);
      });
      expect(useApp.getState().tracker).toMatchObject({ running: true });
      expect(await state(() => mocks.background.status())).toEqual({ running: true, active: true });
    });
    it('T4 sign-out while a restart hangs in the OS, which ends while the sign-out still waits for a sync', async () => {
      setTrackingTurnWaitForTests(50);
      useApp.setState({ bootstrap: boot(false) });
      await act(async () => { await actions.syncTracking(); });
      useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
      const real = mocks.background.start.bind(mocks.background);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      jest.spyOn(mocks.background, 'start').mockImplementationOnce(async (c) => { await gate; return real(c); });
      let idle: () => void = () => undefined;
          const wi = jest.spyOn(engine, 'whenIdle').mockImplementation(() => new Promise((r) => { idle = () => r(true); }));
      await act(async () => {
        const a = actions.syncTracking();
        await tick(10);
        const out = actions.logout(false);
        while (!wi.mock.calls.length) await tick(5);
        release();
        await a;
        await tick(100);
        idle();
        await out;
        await tick(200);
      });
      expect(useApp.getState().session).not.toBe('signedIn');
      expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
    });
    it('T5 a sign-out whose wipe fails: tracking stays off meanwhile, and the next sign-in may start it again', async () => {
      useApp.setState({ bootstrap: boot(false) });
      await act(async () => { await actions.syncTracking(); });
      const db = jest.requireMock('../core/db/database') as { wipeDatabase: jest.Mock };
      db.wipeDatabase.mockRejectedValueOnce(new Error('disk full'));
      await act(async () => { await expect(actions.logout(true)).rejects.toThrow('disk full'); });
      expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
      useApp.setState({ session: 'signedIn', bootstrap: boot(false), trackingConfig: CONFIG });
      await act(async () => { await actions.syncTracking(); }); // still the ended session: off
      expect(await state(() => mocks.background.status())).toEqual({ running: false, active: false });
      await act(async () => { await actions.finishSignIn().catch(() => undefined); });
      useApp.setState({ session: 'signedIn', bootstrap: boot(false), trackingConfig: CONFIG });
      await act(async () => { await actions.syncTracking(); });
      expect(await state(() => mocks.background.status())).toEqual({ running: true, active: true });
    });
    it('T6 the stop fired without waiting (a native call hung) returns after a later start: the later state is decided again', async () => {
      setTrackingTurnWaitForTests(50);
      useApp.setState({ bootstrap: boot(false) });
      await act(async () => { await actions.syncTracking(); });
      const realStatus = mocks.background.status.bind(mocks.background);
      const realStop = mocks.background.stop.bind(mocks.background);
      let releaseStatus: () => void = () => undefined;
      const statusGate = new Promise<void>((r) => { releaseStatus = r; });
      let releaseStop: () => void = () => undefined;
      const stopGate = new Promise<void>((r) => { releaseStop = r; });
      const status = jest.spyOn(mocks.background, 'status').mockImplementationOnce(async () => { await statusGate; return realStatus(); });
      jest.spyOn(mocks.background, 'stop').mockImplementationOnce(async () => { await stopGate; return realStop(); });
      let first!: Promise<void>;
      await act(async () => {
        useApp.setState({ trackingConfig: { ...CONFIG, mode: 'DISABLED' } });
        first = actions.syncTracking(); // its status read hangs: past the bound, recording goes off without the module
        await tick(200);
      });
      expect(useApp.getState().tracker).toMatchObject({ running: false });
      await act(async () => {
        status.mockImplementation(realStatus);
        useApp.setState({ trackingConfig: CONFIG }); // switched on again
        await actions.syncTracking();
        releaseStop(); // the fired stop ends the newer start…
        releaseStatus();
        await first;
        await tick(300);
      });
      // …and is decided again: the open day is recorded
      expect(await state(() => mocks.background.status())).toEqual({ running: true, active: true });
    });
  });
});
