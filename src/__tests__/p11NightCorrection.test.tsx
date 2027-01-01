/**
 * P11-M130 (review of 5dd2a7b): corrections of a night shift (22:00 to 06:00) that was begun after midnight, and a refused
 * check-in of a night another phone has. Tuesday 29 December into Wednesday. Real form, stores and engine, mock server.
 */
import { shiftClockTo } from '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import CorrectionNew from '../app/(app)/attendance/correction/new';
import { actions, api, engine, repos, useApp } from '../core/app';
import type { Bootstrap } from '../core/api/contracts';
import type { CorrectionInput } from '../core/fieldwork/ops';
import { demoBootstrap, demoCalendar } from '../core/api/mockData';
import { getDb } from '../core/db/database';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import { zonedParts } from '../core/orgTime';
import { correctionPrefill } from '../core/sync/refusals';
import i18n from '../i18n';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('../testing/fixedClock', () => {
  const clock = jest.requireActual<typeof import('../testing/fixedClock')>('../testing/fixedClock');
  clock.shiftClockTo('2026-12-30T00:20:00+05:30');
  return clock;
});
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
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

const LOC = { lat: 19.99, lng: 73.78, accuracyM: 10, isMock: false };
const TUE = '2026-12-29';
const WED = '2026-12-30';
const NIGHT = ['22:00', '06:00'] as const;
type Shift = readonly [string, string] | null;
/** The organization: weekly off on Sunday, one shift; a server with the capability or an older one. */
const org = (shift: Shift = NIGHT, able = true) => {
  const cal = demoCalendar(WED);
  const bootstrap = {
    ...useApp.getState().bootstrap!,
    calendar: { ...cal, shifts: shift ? [{ ...cal.shifts[0]!, startTime: shift[0], endTime: shift[1] }] : [] },
    capabilities: [...(demoBootstrap.capabilities ?? []), ...(able ? ['LATE_SHIFT_CHECK_IN'] : [])],
  } as Bootstrap;
  useApp.setState({ bootstrap, online: false });
};
const me = () => useApp.getState().bootstrap!.user.id;
const row = async (date: string, extras: Record<string, unknown>, checkInAt: string | null = null) => {
  const id = `row-${date}`;
  await repos.attendance.upsert({ id, userId: me(), date, checkInAt, checkInLat: null, checkInLng: null, checkOutAt: checkInAt, checkOutLat: null, checkOutLng: null, version: 1 });
  await repos.attendance.setExtras(id, extras);
};
const clean = async () => {
  await (await getDb()).runAsync('DELETE FROM outbox');
  for (const d of ['2026-12-26', '2026-12-27', '2026-12-28', TUE, WED]) for (let r = await repos.attendance.forDate(d, me()); r; r = await repos.attendance.forDate(d, me())) await repos.attendance.remove(r.id);
};

beforeAll(async () => {
  await warmUpReactNative();
  setNativeAdapters(createMockAdapters());
  await AsyncStorage.clear();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
}, 60_000);
beforeEach(async () => {
  shiftClockTo('2026-12-30T00:20:00+05:30');
  org();
  await clean();
});
afterAll(async () => {
  await i18n.changeLanguage('en');
  await stopApp();
  setNativeAdapters(null);
});

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const DAY = ['09:30', '18:30'] as const;
const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();
/** What the form sends when it is opened with `params`; the notes "next day" it shows. */
async function send(params: Record<string, string>, reason: string): Promise<{ input: CorrectionInput | undefined; notes: [boolean, boolean] }> {
  useLocalSearchParams.mockReturnValue(params);
  const sent = jest.spyOn(actions, 'requestCorrection').mockResolvedValue('k' as never);
  render(<CorrectionNew />);
  fireEvent.press(await screen.findByTestId(`correction-reason-${reason}`));
  const notes: [boolean, boolean] = [!!screen.queryByTestId('correction-in-note'), !!screen.queryByTestId('correction-out-note')];
  await act(async () => fireEvent.press(screen.getByTestId('correction-submit')));
  const input = sent.mock.calls[0]?.[0];
  sent.mockRestore();
  return { input, notes };
}
const refuse = (code: string, details: object) =>
  jest.spyOn(api, 'syncPush').mockImplementation(async (ops) => ({ results: ops.map((o) => ({ operationId: o.operationId, status: 'REJECTED', error: { code, message: 'x', details } })) }) as never);
const sync = async (time: string) => {
  shiftClockTo(time);
  useApp.setState({ online: true });
  await actions.syncNow(true);
  useApp.setState({ online: false });
};
afterEach(() => {
  useLocalSearchParams.mockReturnValue({});
  jest.restoreAllMocks();
});

it('the night without a network was refused DAY_CLOSED: the request from the Sync card has the times of the phone', async () => {
  await row(TUE, { source: 'JOB', statusCode: 'ABSENT' });
  await actions.attendanceCheckIn(LOC);
  shiftClockTo('2026-12-30T05:50:00+05:30');
  await actions.attendanceCheckOut(LOC);
  refuse('INVALID_TRANSITION', { reason: 'DAY_CLOSED', date: TUE });
  await sync('2026-12-31T07:00:00+05:30');
  const ci = (await engine.listOperations()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
  const out = at(WED, '05:50');
  const p = correctionPrefill(ci, out, (x) => zonedParts(x, 'Asia/Kolkata')?.time ?? null)!;
  const { input, notes } = await send({ date: p.date!, kind: p.kind, in: p.in!, out: p.out!, inAt: String(ci.payload.checkInAt), outAt: out }, 'FORGOT_CHECK_IN');
  expect(input).toMatchObject({ date: TUE, requestedCheckInAt: ci.payload.checkInAt, requestedCheckOutAt: out });
  expect(notes).toEqual([true, true]);
});

it.each<[string, Shift, [string, string | null], Record<string, string>, [string | null, string | null]]>([
  ['the late check-in is on the server, 05:50 is the morning after', NIGHT, [TUE, at(WED, '00:20')], { kind: 'MISSED_CHECK_OUT', out: '05:50' }, [null, at(WED, '05:50')]],
  ['… also when the calendar has another shift now', DAY, [TUE, at(WED, '00:20')], { kind: 'MISSED_CHECK_OUT', out: '05:50' }, [null, at(WED, '05:50')]],
  ['22:00 to 06:00 as before', NIGHT, [TUE, null], { kind: 'WRONG_TIME', in: '22:00', out: '06:00' }, [at(TUE, '22:00'), at(WED, '06:00')]],
  ['a forgotten check-in at 00:20, asked for from the history', NIGHT, [TUE, null], { kind: 'MISSED_CHECK_IN', in: '00:20' }, [at(WED, '00:20'), null]],
  ['00:20 to 05:50 typed in', NIGHT, [TUE, null], { kind: 'WRONG_TIME', in: '00:20', out: '05:50' }, [at(WED, '00:20'), at(WED, '05:50')]],
  ['the end of the shift itself is no beginning of it', NIGHT, [TUE, null], { kind: 'MISSED_CHECK_IN', in: '06:00' }, [at(TUE, '06:00'), null]],
  ['the work of that day began in its own morning', NIGHT, [TUE, at(TUE, '05:30')], { kind: 'WRONG_TIME', in: '05:00', out: '14:00' }, [at(TUE, '05:00'), at(TUE, '14:00')]],
  ['a shift inside one day', DAY, [TUE, null], { kind: 'WRONG_TIME', in: '05:00', out: '18:30' }, [at(TUE, '05:00'), at(TUE, '18:30')]],
  ['the check-out the phone recorded was on the day after', DAY, [TUE, at(TUE, '09:30')], { kind: 'MISSED_CHECK_OUT', out: '11:00', outAt: at(WED, '11:00') }, [null, at(WED, '11:00')]],
])('%s', async (_n, shift, [date, checkIn], params, [inAt, outAt]) => {
  org(shift);
  shiftClockTo('2026-12-30T12:00:00+05:30');
  await row(date, { source: checkIn ? 'SYNC' : 'JOB' }, checkIn);
  const { input, notes } = await send({ date, ...params }, 'FORGOT_CHECK_IN');
  expect([input?.requestedCheckInAt ?? null, input?.requestedCheckOutAt ?? null]).toEqual([inAt, outAt]);
  expect(notes).toEqual([!!inAt && inAt >= at(WED, '00:00'), !!outAt && outAt >= at(WED, '00:00')]);
});

it('a night already checked in on another phone: the refused check-in is no open day, the next night can begin', async () => {
  await actions.attendanceCheckIn(LOC);
  refuse('DUPLICATE', { reason: 'ALREADY_CHECKED_IN', date: WED });
  await sync('2026-12-30T00:30:00+05:30');
  await row(WED, { source: 'SYNC' }, at(WED, '00:15')); // the day of the other phone, checked out
  expect(await actions.workingDay()).toMatchObject({ carried: false, day: { date: WED } });
  expect((await engine.listOperations()).filter((o) => o.entity === 'attendance')).toMatchObject([{ op: 'CREATE', status: 'FAILED' }]);
});
it('… refused for its own date, it stays the open day', async () => {
  await actions.attendanceCheckIn(LOC);
  refuse('INVALID_TRANSITION', { reason: 'DAY_CLOSED', date: TUE });
  await sync('2026-12-30T00:30:00+05:30');
  expect(await actions.workingDay()).toMatchObject({ carried: true, day: { date: TUE } });
});
it('… refused because an earlier day is open on the server (its date is named): it stays the open day after midnight', async () => {
  shiftClockTo('2026-12-29T22:05:00+05:30');
  await actions.attendanceCheckIn(LOC);
  refuse('CONFLICT', { reason: 'OPEN_DAY_EXISTS', date: '2026-12-28', dayId: 'd' });
  await sync('2026-12-29T22:06:00+05:30');
  expect((await actions.workingDay()).day?.date).toBe(TUE);
  shiftClockTo('2026-12-30T00:10:00+05:30');
  expect(await actions.workingDay()).toMatchObject({ carried: true, day: { date: TUE } });
});
it('a day off on which no shift began: work in its morning stays on it', async () => {
  shiftClockTo('2026-12-29T10:00:00+05:30');
  const { input, notes } = await send({ date: '2026-12-27', kind: 'WRONG_TIME', in: '05:00', out: '09:00' }, 'FORGOT_CHECK_IN');
  expect(input).toMatchObject({ date: '2026-12-27', requestedCheckInAt: at('2026-12-27', '05:00'), requestedCheckOutAt: at('2026-12-27', '09:00') });
  expect(notes).toEqual([false, false]);
});
