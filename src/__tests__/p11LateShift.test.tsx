/**
 * P11-M128 (review of ce2f714): the first check-in of a night shift (22:00 to 06:00) after midnight belongs to the day on
 * which the shift began. Tuesday 29 December into Wednesday. Real stores, outbox and engine (node:sqlite), mock server.
 */
import { shiftClockTo } from '../testing/fixedClock'; // first: see the clock below
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render, screen } from '@testing-library/react-native';
import AttendanceScreen from '../app/(app)/attendance/index';
import { actions, engine, repos, useApp } from '../core/app';
import type { Bootstrap } from '../core/api/contracts';
import { demoBootstrap, demoCalendar } from '../core/api/mockData';
import { parseCalendar, shiftFromYesterday } from '../core/calendar';
import { getDb } from '../core/db/database';
import { createMockAdapters } from '../core/native/mocks';
import { setNativeAdapters } from '../core/native/registry';
import i18n, { formatDay, formatTime } from '../i18n';
import { rawKeysOnScreen } from '../testing/screenMatrix';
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
const created = async () => (await engine.listOperations()).filter((o) => o.entity === 'attendance' && o.op === 'CREATE').sort((a, b) => a.seq - b.seq).map((o) => o.payload.date);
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

it('00:20: the check-in is dated the day of the shift, is checked out there, and the next night has its own day', async () => {
  expect(await actions.lateShift()).toMatchObject({ date: TUE, until: Date.parse('2026-12-30T06:00:00+05:30'), day: null });
  await actions.attendanceCheckIn(LOC);
  expect(await created()).toEqual([TUE]);
  expect(await actions.workingDay()).toMatchObject({ carried: true, today: WED, day: { date: TUE, checkOutAt: null } });
  expect(await actions.lateShift()).toBeNull();
  shiftClockTo('2026-12-30T05:50:00+05:30');
  await actions.attendanceCheckOut(LOC);
  expect(await actions.lateShift()).toBeNull(); // that shift had its check-in
  shiftClockTo('2026-12-30T22:00:00+05:30');
  await actions.attendanceCheckIn(LOC);
  expect(await created()).toEqual([TUE, WED]);
});

it('the ABSENT row of the server is replaced on the phone too', async () => {
  await row(TUE, { source: 'JOB', statusCode: 'ABSENT' });
  await actions.attendanceCheckIn(LOC);
  expect(await created()).toEqual([TUE]);
  expect((await repos.attendance.forDate(TUE, me()))?.checkInAt).toBeTruthy();
  expect(await repos.attendance.byId(`row-${TUE}`)).toBeNull();
});

it.each<[string, () => Promise<void> | void]>([
  ['an older server', () => org(NIGHT, false)],
  ['leave on the day before', () => row(TUE, { source: 'LEAVE', leaveTypeCode: 'CL' })],
  ['the day before is a day off by a row of the server', () => row(TUE, { source: 'CALENDAR' })],
  ['the day before was corrected by a person', () => row(TUE, { source: 'CORRECTION' })],
  ['the day before has a check-in', () => row(TUE, { source: 'SYNC' }, '2026-12-29T16:30:00.000Z')],
  ['the shift is over', () => shiftClockTo('2026-12-30T06:00:00+05:30')],
  ['a shift inside one day', () => org(['09:30', '18:30'])],
  ['no shift in the calendar (night tracking hours alone)', () => org(null)],
])('%s: dated today, as before', async (_n, set) => {
  await set();
  expect(await actions.lateShift()).toBeNull();
  await actions.attendanceCheckIn(LOC);
  expect(await created()).toEqual([WED]);
});

it('the evening before a day off counts, the evening of a day off does not', async () => {
  const night = async (day: string) => {
    shiftClockTo(`${day}T00:20:00+05:30`);
    return (await actions.lateShift())?.date ?? null;
  };
  expect(await night('2027-01-03')).toBe('2027-01-02'); // Saturday into Sunday
  expect(await night('2027-01-04')).toBeNull(); // Sunday into Monday
  expect(await night('2026-12-27')).toBeNull(); // the fourth Saturday is off in this calendar
});

it('the end of the shift by the clock of the organization, also in the night of a clock change; the default shift counts', () => {
  const cal = (shifts: object[]) => parseCalendar({ id: 'c', name: 'C', shifts, weeklyOffs: [], holidays: [] });
  const night = { name: 'N', startTime: '22:00', endTime: '06:00' };
  const day = { name: 'D', startTime: '09:00', endTime: '18:00' };
  const end = (today: string, zone: string, shifts: object[] = [night]) => shiftFromYesterday(null, cal(shifts), today, zone)?.until;
  expect(end('2026-03-29', 'Europe/Berlin')).toBe(Date.parse('2026-03-29T04:00:00Z'));
  expect(end('2026-10-25', 'Europe/Berlin')).toBe(Date.parse('2026-10-25T05:00:00Z'));
  expect(end('2026-12-30', 'Asia/Kolkata', [day, { ...night, isDefault: true }])).toBe(Date.parse('2026-12-30T00:30:00Z'));
  expect(end('2026-12-30', 'Asia/Kolkata', [day, night])).toBeUndefined();
});

describe.each(['en', 'hi', 'mr'])('the screen (%s)', (lang) => {
  it('names the day of the shift before the check-in, and when it was made after it', async () => {
    await act(async () => void (await i18n.changeLanguage(lang)));
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-day')).toHaveTextContent(formatDay(TUE, lang));
    const until = formatTime('2026-12-30T00:30:00.000Z', lang);
    expect(screen.getByTestId('attendance-late-shift')).toHaveTextContent(new RegExp(until));
    expect(screen.getByText(i18n.t('attendance.lateShift.label'))).toBeTruthy();
    await act(async () => void (await actions.attendanceCheckIn(LOC)));
    const open = await screen.findByTestId('attendance-open-earlier');
    expect(open).toHaveTextContent(new RegExp(formatDay(WED, lang)));
    expect(open).toHaveTextContent(new RegExp(formatDay(TUE, lang)));
    expect(screen.queryByTestId('attendance-late-shift')).toBeNull();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

it('left open past the end of the shift: the screen is about today again', async () => {
  shiftClockTo('2026-12-30T05:59:58+05:30');
  render(<AttendanceScreen />);
  expect(await screen.findByTestId('attendance-late-shift')).toBeTruthy();
  for (let i = 0; i < 20 && screen.queryByTestId('attendance-late-shift'); i += 1) await act(async () => void (await new Promise((r) => setTimeout(r, 500))));
  expect(screen.queryByTestId('attendance-late-shift')).toBeNull();
  expect(screen.getByTestId('attendance-day')).toHaveTextContent(formatDay(WED, i18n.language));
});
