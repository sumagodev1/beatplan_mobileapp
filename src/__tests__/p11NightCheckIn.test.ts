/**
 * P11-M127 (review of ce2f714): a night shift whose check-in was made without a network, sent after midnight. The
 * settings are read before the check-in arrives: they know no shift and name the day off. Real stores, outbox and engine
 * (node:sqlite), mock server.
 */
import { shiftClockTo } from '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, useApp } from '../core/app';
import type { Bootstrap } from '../core/api/contracts';
import { demoBootstrap, demoCalendar } from '../core/api/mockData';
import type { TrackingConfig } from '../core/fieldwork/contract';
import { getDb } from '../core/db/database';
import { onBackgroundError, onBackgroundSamples, resetBackgroundHub } from '../core/native/backgroundHub';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { loadTrackingWindow } from '../core/tracking/sink';
import { stopApp } from '../testing/stopApp';

// A Saturday evening in the organization's time zone; Sunday is the day off.
jest.mock('../testing/fixedClock', () => {
  const clock = jest.requireActual<typeof import('../testing/fixedClock')>('../testing/fixedClock');
  clock.shiftClockTo('2026-12-26T22:05:00+05:30');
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

const NIGHT: TrackingConfig = {
  mode: 'LIVE', periodicMinutes: 20, liveSeconds: 60, accuracyThresholdM: 100, trackingDays: 'WORK_DAYS', trackingStart: '22:00', trackingEnd: '06:00',
  workWindowOnly: true, mockLocationAction: 'FLAG', active: true, inactiveReason: null,
  consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: true, acceptedAt: '2026-12-01T00:00:00Z' },
  uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
};
const LOC = { lat: 19.99, lng: 73.78, accuracyM: 10, isMock: false };
const END = Date.parse('2026-12-27T06:00:00+05:30');
const order: string[] = [];
/** The server has Saturday's check-in. */
let known = false;

beforeAll(async () => {
  let registered = false;
  resetBackgroundHub();
  setNativeAdapters({
    ...createMockAdapters(),
    background: {
      provider: 'expo', start: async () => { registered = true; }, stop: async () => { registered = false; }, status: async () => ({ running: registered, provider: 'expo' }),
      onSamples: onBackgroundSamples, onError: onBackgroundError,
    } as never,
  });
  await AsyncStorage.clear();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  const push = api.syncPush.bind(api);
  jest.spyOn(api, 'syncPush').mockImplementation(async (...a) => {
    const r = await push(...a);
    for (const x of a[0]) {
      const status = r.results.find((y) => y.operationId === x.operationId)?.status;
      order.push(`${x.entity} ${x.op} ${status}`);
      if (x.entity === 'attendance' && x.op === 'CREATE' && status === 'ACCEPTED') known = true;
    }
    return r;
  });
  jest.spyOn(api, 'trackingConfig').mockImplementation(async () => {
    order.push('settings');
    const late = Date.now() > Date.parse('2026-12-27T00:00:00+05:30');
    if (!late) return { ...NIGHT, serverTime: new Date().toISOString(), decidedBy: { date: '2026-12-26', trackingDay: true, until: null } };
    return known
      ? { ...NIGHT, serverTime: new Date().toISOString(), decidedBy: { date: '2026-12-26', trackingDay: true, until: new Date(END).toISOString() } }
      : { ...NIGHT, serverTime: new Date().toISOString(), active: false, inactiveReason: 'NOT_TRACKING_DAY', decidedBy: { date: '2026-12-27', trackingDay: false, until: null } };
  });
});
afterAll(async () => {
  jest.restoreAllMocks();
  await stopApp();
  setNativeAdapters(null);
});

it('checked in without a network, sent at 00:30 into the day off: the settings are read again once the check-in is there', async () => {
  await actions.refreshTrackingConfig();
  useApp.setState({ online: false });
  await actions.attendanceCheckIn(LOC);
  expect(await loadTrackingWindow()).toMatchObject({ active: true, until: END });
  shiftClockTo('2026-12-27T00:30:00+05:30');
  useApp.setState({ online: true });
  order.length = 0;
  await actions.refreshTrackingConfig(); // the heartbeat, before the sync
  await actions.syncTracking();
  expect((await loadTrackingWindow()).active).toBe(false);
  await actions.syncNow(true);
  expect(order).toEqual(expect.arrayContaining(['settings', 'attendance CREATE ACCEPTED']));
  expect(order.slice(order.indexOf('attendance CREATE ACCEPTED'))).toContain('settings');
  await actions.syncTracking();
  expect(await loadTrackingWindow()).toMatchObject({ active: true, until: END });
  // only after a check-in: the next run asks for nothing more
  order.length = 0;
  await actions.syncNow(true);
  expect(order).toEqual([]);
});

/** The next readings wait until the test answers them, in the order they were asked. */
function heldReadings() {
  const answers: ((c: TrackingConfig) => void)[] = [];
  (api.trackingConfig as jest.Mock).mockImplementation(() => new Promise<TrackingConfig>((ok) => { order.push('settings'); answers.push(ok); }));
  return answers;
}
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i += 1) await new Promise((r) => setTimeout(r, 10)); };

it('P11-M129: a reading that does not answer does not keep "Saved on this phone" on the screen', async () => {
  await actions.attendanceCheckOut(LOC); // Saturday's shift, else it is still open
  await actions.syncNow(true);
  shiftClockTo('2026-12-28T10:00:00+05:30');
  useApp.setState({ online: false });
  await actions.attendanceCheckIn(LOC);
  useApp.setState({ online: true, lastReport: null });
  const answers = heldReadings();
  const before = useApp.getState().dataVersion;
  const sync = actions.syncNow(true);
  await until(() => answers.length > 0);
  expect(answers).toHaveLength(1);
  expect(useApp.getState().lastReport?.pushed).toBeGreaterThan(0);
  expect(useApp.getState().dataVersion).toBeGreaterThan(before);
  answers[0]?.({ ...NIGHT });
  await sync;
});

it('P11-M129: an answer asked for before the one in force is dropped, a later one is taken', async () => {
  const answers = heldReadings();
  const old = actions.refreshTrackingConfig();
  const fresh = actions.refreshTrackingConfig();
  await until(() => answers.length === 2);
  answers[1]?.({ ...NIGHT, trackingStart: '21:00' });
  await fresh;
  answers[0]?.({ ...NIGHT, trackingStart: '20:00' });
  expect((await old)?.trackingStart).toBe('21:00');
  expect(useApp.getState().trackingConfig?.trackingStart).toBe('21:00');
  const next = actions.refreshTrackingConfig();
  await until(() => answers.length === 3);
  answers[2]?.({ ...NIGHT, trackingStart: '19:00' });
  await next;
  expect(useApp.getState().trackingConfig?.trackingStart).toBe('19:00');
});

it('P11-M129: the settings in the start data follow the same order', async () => {
  const real = await api.bootstrap();
  let give: (() => void) | null = null;
  const boot = jest.spyOn(api, 'bootstrap').mockImplementation(() => new Promise((ok) => { give = () => ok({ ...real, tracking: { ...NIGHT, trackingStart: '20:00' } } as never); }));
  const beat = api.heartbeat.bind(api);
  let version = 9000;
  const hb = jest.spyOn(api, 'heartbeat').mockImplementation(async (...a) => ({ ...(await beat(...a)), tenantConfigVersion: ++version }));
  const seen: (string | null | undefined)[] = [];
  const stop = useApp.subscribe((x) => void seen.push(x.trackingConfig?.trackingStart));
  (api.trackingConfig as jest.Mock).mockImplementation(async () => ({ ...NIGHT, trackingStart: '21:00' }));
  const first = actions.heartbeat(true);
  await until(() => !!give);
  await actions.refreshTrackingConfig(); // asked for after the start data, answered before them
  give!();
  await first;
  expect(seen).toContain('21:00');
  expect(seen).not.toContain('20:00');
  // nothing newer: taken, with the phone's time of the question
  give = null;
  (api.trackingConfig as jest.Mock).mockImplementation(async () => { throw new Error('network'); });
  const from = Date.now();
  const second = actions.heartbeat(true);
  await until(() => !!give);
  give!();
  await second;
  expect(useApp.getState().trackingConfig).toMatchObject({ trackingStart: '20:00', askedAt: expect.any(Number) });
  expect(useApp.getState().trackingConfig!.askedAt!).toBeGreaterThanOrEqual(from);
  stop();
  boot.mockRestore();
  hb.mockRestore();
});

it.each([
  ['on Saturday evening', 0, '2027-01-02T23:50:00+05:30', { date: '2027-01-02', trackingDay: true, until: null }],
  ['on Sunday, a day off, before the check-in', 0, '2027-01-03T00:10:00+05:30', { date: '2027-01-03', trackingDay: false, until: null }],
  ['… and the clock of the phone is behind', 15, '2027-01-03T00:10:00+05:30', { date: '2027-01-03', trackingDay: false, until: null }],
])('P11-M130: checked in on Sunday 00:20 without a network for the shift of Saturday, the settings read %s: records at once', async (_n, behindMin, read, decidedBy) => {
  const open = (await actions.workingDay()).day;
  if (open?.checkInAt && !open.checkOutAt) await actions.attendanceCheckOut(LOC);
  shiftClockTo(read);
  const cal = demoCalendar('2027-01-03');
  useApp.setState({
    online: true,
    bootstrap: { ...useApp.getState().bootstrap!, capabilities: [...(demoBootstrap.capabilities ?? []), 'LATE_SHIFT_CHECK_IN'], calendar: { ...cal, shifts: [{ ...cal.shifts[0]!, startTime: '22:00', endTime: '06:00' }] } } as Bootstrap,
  });
  (api.trackingConfig as jest.Mock).mockImplementation(async () => ({ ...NIGHT, serverTime: new Date(Date.now() + behindMin * 60_000).toISOString(), active: decidedBy.trackingDay, inactiveReason: decidedBy.trackingDay ? null : 'NOT_TRACKING_DAY', decidedBy }));
  await actions.refreshTrackingConfig();
  useApp.setState({ online: false });
  shiftClockTo('2027-01-03T00:20:00+05:30');
  await actions.attendanceCheckIn(LOC);
  await actions.syncTracking();
  expect((await actions.workingDay()).day?.date).toBe('2027-01-02');
  expect(await loadTrackingWindow()).toMatchObject({ active: true, until: Date.parse('2027-01-03T06:00:00+05:30') });
  await (await getDb()).runAsync('DELETE FROM outbox');
  await (await getDb()).runAsync('DELETE FROM attendance');
});
