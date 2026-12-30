/**
 * PHASE10 N.12 — Start field work, own day positions (list mode) and the tracker wiring: check-in / start field
 * work start the background tracker (mock adapter) when the policy allows; samples land in the GPS buffer and go up
 * as batches; check-out stops it. en / hi / mr × light / dark for the new screens.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, api, repos, setGpsStoreForTests, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { createMockAdapters, type MockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { MemorySampleStore } from '../core/tracking/buffer';
import { ApiError } from '../core/api/types';
import { saveTrackingWindow } from '../core/tracking/sink';
import FieldStart from '../app/(app)/field-start';
import MapScreen from '../app/(app)/map';
import PermissionCentre from '../app/(app)/permissions';
import { refusedBackgroundLocation, withoutCapabilities } from '../core/native/refused';
import { TrackingStatusCard } from '../ui/tracking';
import { useCapture } from '../ui/fieldwork';

let mockScheme: 'light' | 'dark' = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockScheme }));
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
beforeEach(async () => {
  jest.restoreAllMocks();
  // each test sets its own clock: a window an earlier one left open would look like a clock that was set back
  await saveTrackingWindow({ active: false, until: null, userId: null });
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

const SCREENS: [string, () => React.ReactElement, string, null][] = [
  ['field start', () => <FieldStart />, 'field-start-ready', null],
  ['own day', () => <MapScreen />, 'map-tracking', null],
];
describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
  });
  it.each(SCREENS)('%s renders, no raw keys', async (_n, el, testID, _p) => {
    render(el());
    expect(await screen.findByTestId(testID)).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('field work + tracking', () => {
  beforeEach(async () => {
    mockScheme = 'light';
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('start field work: queues the action with the position; tracker then runs and its samples go up as a batch', async () => {
    const start = jest.spyOn(actions, 'startFieldWork').mockImplementation(async () => {
      extras = { fieldWorkStartedAt: new Date().toISOString() };
      await actions.syncTracking();
    });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'FIELD_WORK_NOT_STARTED' });
    render(<FieldStart />);
    expect(await screen.findByTestId('field-start-ready', {}, { timeout: 4000 })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('field-start-go')));
    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(start.mock.calls[0]![0]).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number) });
    expect(await screen.findByTestId('field-start-started')).toBeTruthy();
    expect(useApp.getState().tracker.running).toBe(true);
    expect(mocks.background.config).toMatchObject({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50 });
    // P10-S7: on iPhone (the Jest platform) the card says points follow movement, not the interval
    expect(await screen.findByTestId('field-start-tracking-ios-movement')).toHaveTextContent(i18n.t('tracking.iosMovement', { metres: 50 }));

    // P10-S8: the first points of the day go at once (no 200 to wait for)
    const batch = jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => ({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }));
    await act(async () => {
      await mocks.background.emitSamples(3);
    });
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
    expect(batch.mock.calls[0]![0]).toMatchObject({ meta: { provider: 'mock' } });
    expect(batch.mock.calls[0]![0].samples).toHaveLength(4); // one new position when recording is switched on (Phase 11), then these three
    expect(useApp.getState().tracker.waiting).toBe(0);
  });

  it('P10-T4: dispose() also stops the timer of the next working-hours edge', async () => {
    // only the clock and setTimeout: the store reads behind syncTracking settle as usual
    jest.useFakeTimers({ now: new Date('2026-12-22T06:00:00Z'), doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setInterval'] });
    try {
      useApp.setState({ bootstrap: boot(false), trackingConfig: { ...CONFIG, trackingStart: '09:00', trackingEnd: '18:00' } });
      const DAY_MS = 24 * 3600_000;
      const armed = async () => {
        await act(async () => {
          await actions.syncTracking();
        });
        return jest.spyOn(actions, 'syncTracking').mockResolvedValue(undefined);
      };
      const kept = await armed();
      jest.advanceTimersByTime(DAY_MS);
      expect(kept).toHaveBeenCalledTimes(1); // the timer is real: left alone it decides again at the edge
      kept.mockRestore();
      const gone = await armed();
      actions.dispose();
      jest.advanceTimersByTime(DAY_MS);
      expect(gone).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('P10-S8: app in the background (alive): one point every 5 minutes goes up every 15 minutes; offline waits, back online sends', async () => {
    let clock = Date.parse('2026-12-23T04:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    extras = { fieldWorkStartedAt: new Date(clock - 60_000).toISOString() };
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker.running).toBe(true);
    const batch = jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => ({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }));
    const emit = async () => {
      await act(async () => {
        await mocks.background.emitSamples(1, new Date(clock));
      });
      await act(async () => new Promise((r) => setTimeout(r, 0)));
    };
    await emit();
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 6; i++) {
      clock += 5 * 60_000;
      await emit();
    }
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(3)); // at 15 and 30 minutes
    expect(await store.count()).toBe(0);
    // offline: kept, nothing tried; back online: sent with the reconnect
    useApp.setState({ online: false });
    clock += 15 * 60_000;
    await emit();
    expect(batch).toHaveBeenCalledTimes(3);
    expect(await store.count()).toBe(1);
    useApp.setState({ online: true });
    await act(async () => {
      await actions.uploadGps();
    });
    expect(batch).toHaveBeenCalledTimes(4);
    expect(await store.count()).toBe(0);
  });

  it('simulator round 3 T1/T2: tracking ends (check-out): the last position is taken first and everything waiting goes at once', async () => {
    let clock = Date.parse('2026-12-23T04:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    extras = { fieldWorkStartedAt: new Date(clock - 60_000).toISOString() };
    await act(async () => {
      await actions.syncTracking();
    });
    const batch = jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => ({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }));
    const emit = async () => {
      await act(async () => {
        await mocks.background.emitSamples(1, new Date(clock));
      });
      await act(async () => new Promise((r) => setTimeout(r, 0)));
    };
    await emit();
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
    clock += 60_000;
    await emit();
    clock += 60_000;
    await emit();
    expect(await store.count()).toBe(2); // not due yet: the 15 minutes run
    mocks.location.fixes = [{ lat: 19.5, lng: 73.5, accuracyM: 8, isMock: false, capturedAt: new Date(clock).toISOString() }];
    const stop = jest.spyOn(mocks.background, 'stop');
    jest.mocked(repos.attendance.forDate).mockResolvedValue({ ...DAY, checkOutAt: new Date(clock).toISOString(), syncStatus: 'SYNCED' } as never);
    await act(async () => {
      await actions.syncTracking();
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(stop).toHaveBeenCalled();
    // the end of the route is where the day ended, and nothing waits for the next 15 minutes
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(2));
    const last = batch.mock.calls[1]![0].samples;
    expect(last).toHaveLength(3);
    expect(last.at(-1)).toMatchObject({ lat: 19.5, lng: 73.5, accuracyM: 8 });
    expect(await store.count()).toBe(0);
  });

  it('simulator round 3 T2: tracking ended offline: what waits goes as soon as the phone is online, not 15 minutes later', async () => {
    let clock = Date.parse('2026-12-23T04:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    extras = { fieldWorkStartedAt: new Date(clock - 60_000).toISOString() };
    await act(async () => {
      await actions.syncTracking();
    });
    const batch = jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => ({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }));
    await act(async () => {
      await mocks.background.emitSamples(1, new Date(clock));
    });
    await waitFor(() => expect(batch).toHaveBeenCalledTimes(1));
    clock += 60_000;
    useApp.setState({ online: false });
    await act(async () => {
      await mocks.background.emitSamples(4, new Date(clock));
    });
    jest.mocked(repos.attendance.forDate).mockResolvedValue({ ...DAY, checkOutAt: new Date(clock).toISOString(), syncStatus: 'SYNCED' } as never);
    await act(async () => {
      await actions.syncTracking();
    });
    expect(batch).toHaveBeenCalledTimes(1);
    clock += 60_000;
    useApp.setState({ online: true });
    await act(async () => {
      await actions.uploadGps(); // the reconnect sync: not forced, yet due
    });
    expect(batch).toHaveBeenCalledTimes(2);
    expect(await store.count()).toBe(0);
  });

  it.each([['dispose', () => actions.dispose()], ['sign-out', () => actions.logout()]])('P10-MS22: a syncTracking() still under way at %s does not set the timer again', async (_n, end) => {
    // only the date is fixed (the next edge is hours away); the timers are real
    jest.useFakeTimers({ now: new Date('2026-12-22T06:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
    useApp.setState({ bootstrap: boot(false), trackingConfig: { ...CONFIG, trackingStart: '09:00', trackingEnd: '18:00' } });
    let answer!: (d: never) => void;
    const read = jest.spyOn(repos.attendance, 'forDate').mockReturnValueOnce(new Promise((r) => { answer = r as never; }));
    const timers = jest.spyOn(globalThis, 'setTimeout');
    const edgeTimers = () => timers.mock.calls.filter(([, ms]) => (ms ?? 0) > 3600_000).length;
    await act(async () => {
      const late = actions.syncTracking();
      await waitFor(() => expect(read).toHaveBeenCalled());
      // review of e9cbf7b: the end waits for the decision under way (one queue), so the day is answered meanwhile
      const ended = end();
      answer({ ...DAY, syncStatus: 'SYNCED' } as never);
      await Promise.all([late, ended]);
    });
    expect(edgeTimers()).toBe(0);
    // later runs decide and set it as before
    useApp.setState({ session: 'signedIn', bootstrap: boot(false), trackingConfig: { ...CONFIG, trackingStart: '09:00', trackingEnd: '18:00' } });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(edgeTimers()).toBe(1);
    actions.dispose();
  });

  it.each(['en', 'hi', 'mr'])('P10-MS22 (%s): simulated positions refused (live API): tracking off with the reason, card and Permission centre say it', async (lang) => {
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
    setNativeAdapters({ ...mocks, background: refusedBackgroundLocation, permissions: withoutCapabilities(mocks.permissions, ['backgroundLocation']) });
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'SIMULATION_REFUSED', error: null });
    expect(mocks.background.config).toBeNull(); // the simulated provider was not started behind it
    const card = render(<TrackingStatusCard testID="tr" />);
    expect(screen.getByTestId('tr-reason')).toHaveTextContent(i18n.t('tracking.reason.SIMULATION_REFUSED'));
    expect(rawKeysOnScreen()).toEqual([]);
    card.unmount();
    render(<PermissionCentre />);
    expect(await screen.findByTestId('perm-refused-backgroundLocation')).toHaveTextContent(i18n.t('perm.simulationRefused'));
    expect(screen.getByTestId('perm-state-backgroundLocation')).toHaveTextContent(i18n.t('perm.state.unavailable'));
    expect(screen.queryByTestId('perm-allow-backgroundLocation')).toBeNull();
    expect(screen.queryByTestId('perm-refused-location')).toBeNull();
    expect(rawKeysOnScreen()).toEqual([]);
  });

  it('P10-MS22: no camera (simulator, live API): the capture button says so instead of doing nothing', async () => {
    setNativeAdapters({ ...mocks, permissions: withoutCapabilities(mocks.permissions, ['camera']) });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const media = jest.spyOn(actions, 'captureMedia');
    const { result } = renderHook(() => useCapture());
    await act(async () => {
      await expect(result.current.capture({ source: 'camera', purpose: 'ATTENDANCE_SELFIE' })).resolves.toBeNull();
    });
    expect(alert).toHaveBeenCalledWith(i18n.t('media.refusedTitle'), i18n.t('media.refused.NO_CAMERA'), expect.any(Array), { cancelable: false });
    expect(media).not.toHaveBeenCalled();
  });

  it('no step: tracker starts at check-in; check-out / consent withdrawn stop it; the off state explains', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker.running).toBe(true);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ ...DAY, checkOutAt: new Date().toISOString(), syncStatus: 'SYNCED' } as never);
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'CHECKED_OUT' });
    expect((await mocks.background.status()).running).toBe(false);
    render(<FieldStart />);
    expect(await screen.findByTestId('field-start-off')).toBeTruthy();
  });

  it('simulator low: a restart that fails while location is allowed (language switch) is not "Location is off"; the running tracker stays on', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker.running).toBe(true);
    const fail = jest.spyOn(mocks.background, 'start').mockRejectedValueOnce(new Error('TASK_BUSY'));
    await act(async () => {
      await i18n.changeLanguage('mr');
      await actions.syncTracking();
    });
    expect(fail).toHaveBeenCalled();
    expect(useApp.getState().tracker).toMatchObject({ running: true, reason: null, error: 'TASK_BUSY' });
    await act(async () => {
      await actions.syncTracking(); // the next decision restarts with the new texts
    });
    expect(useApp.getState().tracker).toMatchObject({ running: true, reason: null });
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });
  it('P11-C58: a changed accuracy limit reaches the running tracker (new options), points already kept stay; the same policy starts nothing', async () => {
    useApp.setState({ bootstrap: boot(false) });
    const start = jest.spyOn(mocks.background, 'start');
    await act(async () => {
      await actions.syncTracking();
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0]).toMatchObject({ mode: 'PERIODIC', accuracy: 'BALANCED' }); // limit 100 m
    await store.append([{ t: new Date().toISOString(), lat: 19.9, lng: 73.7, acc: 12, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as const }]);
    const kept = await store.count();
    await act(async () => {
      await actions.syncTracking();
    });
    expect(start).toHaveBeenCalledTimes(1);
    useApp.setState({ trackingConfig: { ...CONFIG, accuracyThresholdM: 50 } });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]![0]).toMatchObject({ mode: 'PERIODIC', accuracy: 'HIGH' });
    expect(await store.count()).toBe(kept);
    expect(useApp.getState().tracker).toMatchObject({ running: true, reason: null });
  });
  it('location not allowed → foreground only, status says why with a way to the permission centre', async () => {
    useApp.setState({ bootstrap: boot(false) });
    mocks.permissions.answer.location = { state: 'denied', canAskAgain: false };
    await mocks.permissions.request('location');
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'PERMISSION' });
    render(<MapScreen />);
    expect(await screen.findByTestId('map-tracking-permissions')).toBeTruthy();
  });

  it('own day lists today\'s positions from the buffer (newest first) with a send button', async () => {
    await store.append([0, 1].map((i) => ({ t: new Date(Date.now() - (2 - i) * 60_000).toISOString(), lat: 19.9, lng: 73.7, acc: 10, speed: null, heading: null, isMock: i === 1, battery: null, provider: 'mock' as const })));
    useApp.setState((s) => ({ tracker: { ...s.tracker, waiting: 2 } }));
    render(<MapScreen />);
    expect(await screen.findByTestId('map-sample-2')).toBeTruthy();
    expect(screen.getByTestId('map-sample-1')).toBeTruthy();
    expect(screen.getByText(/fake location/)).toBeTruthy();
    expect(screen.getByTestId('map-tracking-send')).toBeTruthy();
  });

  it('review H3: a 403 (consent changed) keeps every waiting position and says they will be sent later; own map still lists them', async () => {
    await store.append([0, 1, 2].map((i) => ({ t: new Date(Date.now() - (3 - i) * 60_000).toISOString(), lat: 19.9, lng: 73.7, acc: 10, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as const })));
    jest.spyOn(api, 'trackingBatch').mockRejectedValue(new ApiError('CONSENT_REQUIRED', 'Accept first', false, {}, 403));
    await act(async () => {
      await actions.uploadGps(true);
    });
    expect(await store.count()).toBe(3);
    expect(useApp.getState().tracker).toMatchObject({ waiting: 3, droppedTotal: 0, uploadError: 'CONSENT_REQUIRED' });
    render(<MapScreen />);
    expect(await screen.findByTestId('map-tracking-upload-paused')).toHaveTextContent(/Please agree to the use of your location first/);
    expect(screen.queryByTestId('map-tracking-dropped')).toBeNull();
    jest.spyOn(api, 'trackingBatch').mockImplementation(async (b) => ({ received: b.samples.length, stored: b.samples.length, active: true, inactiveReason: null }));
    await act(async () => {
      await actions.uploadGps(true);
    });
    expect(useApp.getState().tracker).toMatchObject({ waiting: 0, uploadError: null });
    // Review M15: sent positions stay on the own day map.
    expect(await actions.todaysSamples()).toHaveLength(3);
  });

  it('review 2 no. 18: the own map starts at the check-in of the working day, also after midnight', async () => {
    const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    await store.append([30, 26, 20, 1].map((h) => ({ t: at(h), lat: 19.9, lng: 73.7, acc: 10, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' as const })));
    const day = jest.spyOn(actions, 'workingDay').mockResolvedValue({ day: { id: 'd', checkInAt: at(27) }, today: '', carried: true } as never);
    expect(await actions.todaysSamples()).toHaveLength(3);
    // The phone is 4 h behind: the server's check-in time is later than the phone's own times of the same moments.
    useApp.setState({ clockOffsetMs: -4 * 3_600_000 });
    expect(await actions.todaysSamples()).toHaveLength(4);
    useApp.setState({ clockOffsetMs: null });
    day.mockRestore();
  });

  it('review M6: a delivery after the saved window end (JS timers were paused) is not stored; the app re-decides and stops', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => {
      await actions.syncTracking();
    });
    expect(useApp.getState().tracker.running).toBe(true);
    // The day was closed meanwhile and the window ended (e.g. the phone slept through 19:00).
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ ...DAY, checkOutAt: new Date().toISOString(), syncStatus: 'SYNCED' } as never);
    await saveTrackingWindow({ active: true, until: Date.now() - 60_000 });
    const before = await store.count(); // the position of the start
    await act(async () => {
      await mocks.background.emitSamples(2);
    });
    await waitFor(() => expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'CHECKED_OUT' }));
    expect(await store.count()).toBeLessThanOrEqual(before);
    expect((await mocks.background.status()).running).toBe(false);
  });

  it('review M13: a temporary location error keeps tracking; a revoked permission stops it and notifies (M14)', async () => {
    useApp.setState({ bootstrap: boot(false) });
    await act(async () => {
      await actions.syncTracking();
    });
    await act(async () => {
      mocks.background.fail('kCLErrorLocationUnknown');
    });
    await waitFor(() => expect(useApp.getState().tracker.error).toBe('kCLErrorLocationUnknown'));
    expect(useApp.getState().tracker.running).toBe(true);
    expect((await mocks.background.status()).running).toBe(true);
    mocks.permissions.answer.location = { state: 'denied', canAskAgain: false };
    await mocks.permissions.request('location');
    await act(async () => {
      mocks.background.fail('kCLErrorDenied');
    });
    await waitFor(() => expect(useApp.getState().tracker).toMatchObject({ running: false, reason: 'PERMISSION' }));
    expect(mocks.push.local.at(-1)).toMatchObject({ body: i18n.t('tracking.reason.PERMISSION'), data: { eventCode: 'TRACKING_PAUSED' } });
  });

  it('start blocked before check-in: explains and links to attendance', async () => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
    render(<FieldStart />);
    expect(await screen.findByTestId('field-start-check-in-first')).toBeTruthy();
    expect(screen.queryByTestId('field-start-go')).toBeNull();
  });
});
