/**
 * Simulator round 4 (PHASE10 test report 2, part 4) — screens: a check-in refused DUPLICATE in the Sync centre (H1.3),
 * the leave of the day on Today (H1.1), the day summary's check-out (L3), a leave type without labels (L4), and the
 * tracking card saying "accepted" only for what the server kept (H1.4). en / hi / mr, no raw keys.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import i18n, { formatDate, formatTime } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, engine, IDLE_TRACKER, repos, todayStr, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { FieldRecordRow } from '../core/fieldwork/records';
import type { OutboxOperation } from '../core/sync/types';
import SyncCentre from '../app/(app)/(tabs)/sync';
import Leave from '../app/(app)/leave/index';
import DaySummary from '../app/(app)/attendance/day';
import AttendanceScreen from '../app/(app)/attendance/index';
import History from '../app/(app)/attendance/history';
import { TrackingStatusCard } from '../ui/tracking';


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

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const L = (en: string) => ({ en, hi: en, mr: en });
/** Contains `text` (toHaveTextContent with a string wants the whole text). */
const has = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const boot = (): Bootstrap => ({
  ...demoBootstrap,
  permissions: [...(demoBootstrap.permissions ?? []), 'leave.request.create', 'att.correction.request'],
} as Bootstrap);
const row = (entity: string, record: Record<string, unknown>): FieldRecordRow => ({ entity, id: String(record.id), dataset: entity, version: 1, record, updatedAt: 1 } as FieldRecordRow);
const cached = <T,>(data: T) => ({ cached: { data, fetchedAt: Date.now() - 60_000 } });
const LANGS = ['en', 'hi', 'mr'] as const;
const setLang = (lang: string) => act(async () => void (await i18n.changeLanguage(lang)));

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  useLocalSearchParams.mockReturnValue({});
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), tracker: IDLE_TRACKER });
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue));
  jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([]);
});
afterAll(() => i18n.changeLanguage('en'));

describe('H1.3: a check-in refused DUPLICATE in the Sync centre', () => {
  const checkIn = (details: Record<string, unknown> | null): OutboxOperation => ({
    operationId: 'ci', seq: 1, entity: 'attendance', entityId: 'day-1', op: 'CREATE', action: null, payload: { id: 'day-1', date: '2026-12-22', checkInAt: '2026-12-22T04:00:00.000Z' },
    baseVersion: null, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: '2026-12-22T04:00:00.000Z', createdAt: 1, updatedAt: 1, resolution: null,
    lastErrorCode: 'DUPLICATE', lastErrorMessage: 'Record already exists', lastErrorDetails: details,
  } as unknown as OutboxOperation);
  const open = async (op: OutboxOperation) => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
  };
  afterEach(() => setLang('en'));

  it.each(LANGS)('%s: refused without a reason — never "already on the server", never removable; Retry offered', async (lang) => {
    await setLang(lang);
    await open(checkIn(null));
    expect(await screen.findByTestId('op-check-in-retry')).toHaveTextContent(i18n.t('sync.checkInRetry'));
    expect(screen.queryByTestId('op-already-on-server')).toBeNull();
    expect(screen.queryByText(i18n.t('sync.alreadyOnServer'))).toBeNull();
    expect(screen.queryByTestId('discard-op')).toBeNull();
    expect(screen.getByTestId('retry-op')).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it.each(LANGS)('%s: the server really has a check-in for that date (ALREADY_CHECKED_IN) — says so with the date, correction; no Retry', async (lang) => {
    await setLang(lang);
    await open(checkIn({ reason: 'ALREADY_CHECKED_IN', date: '2026-12-22', dayId: 'srv' }));
    expect(await screen.findByTestId('op-check-in-on-server')).toHaveTextContent(i18n.t('sync.checkInOnServer', { date: formatDate('2026-12-22', lang) }));
    expect(screen.queryByTestId('retry-op')).toBeNull();
    expect(screen.getByTestId('discard-op')).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it.each(LANGS)('%s: refused again after its new id — a clear final message, no Retry (no loop), not removable', async (lang) => {
    await setLang(lang);
    await open(checkIn({ rekeyed: true, from: 'old', repeated: true }));
    expect(await screen.findByTestId('op-check-in-refused-again')).toHaveTextContent(i18n.t('sync.checkInRefusedAgain', { date: formatDate('2026-12-22', lang) }));
    expect(screen.queryByTestId('retry-op')).toBeNull();
    expect(screen.queryByTestId('discard-op')).toBeNull();
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('other records keep the "already on the server" text (a visit)', async () => {
    await open({ ...checkIn(null), entity: 'visit' } as OutboxOperation);
    expect(await screen.findByTestId('op-already-on-server')).toHaveTextContent(i18n.t('sync.alreadyOnServer'));
    expect(i18n.t('sync.alreadyOnServer')).toMatch(/check that it shows your change before you remove/);
  });
});

describe('H1.1: the leave of the day stays in view on Today (half-day leave, checked in)', () => {
  afterEach(() => setLang('en'));
  it.each(LANGS)('%s', async (lang) => {
    await setLang(lang);
    const today = { id: 'new-day', userId: 'u-1', date: '2026-12-22', checkInAt: '2026-12-22T08:00:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: null, syncStatus: 'QUEUED' };
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day: today, today: '2026-12-22', carried: false } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({ leaveTypeCode: 'CL', replacesDayId: 'ph' });
    jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => (list === 'leave_type' ? [{ id: 'm', listKey: 'leave_type', code: 'CL', labels: { en: 'Casual leave', hi: 'आकस्मिक', mr: 'किरकोळ' }, active: true, sort: 1 } as MasterValue] : []));
    render(<AttendanceScreen />);
    const name = lang === 'en' ? 'Casual leave' : lang === 'hi' ? 'आकस्मिक' : 'किरकोळ';
    expect(await screen.findByTestId('attendance-leave')).toHaveTextContent(i18n.t('attendance.leaveOnDay', { type: name }));
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('H1.1: the attendance history shows the check-in waiting on the phone in place of the server row of the day', () => {
  afterEach(() => setLang('en'));
  it.each(LANGS)('%s: one day, its times, "waiting"', async (lang) => {
    await setLang(lang);
    const d = todayStr();
    const serverRow = { id: 'ph', date: d, checkInAt: null, checkOutAt: null, statusCode: 'LEAVE', statusLabels: L('Leave'), workTypeCode: null, lateMinutes: null, earlyExitMinutes: null, workedMinutes: null, flags: [], autoCheckedOut: false, leaveTypeCode: 'CL', version: 2 };
    const mine = { id: 'new-day', userId: 'u-1', date: d, checkInAt: `${d}T05:00:00.000Z`, checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: null, syncStatus: 'QUEUED' };
    jest.spyOn(actions, 'attendanceHistory').mockResolvedValue(cached([serverRow]) as never);
    jest.spyOn(actions, 'myCorrections').mockResolvedValue(cached([]) as never);
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day: mine, today: d, carried: false } as never);
    render(<History />);
    expect(await screen.findByTestId(`history-day-${d}-waiting`)).toBeTruthy();
    expect(screen.getAllByTestId(`history-day-${d}`)).toHaveLength(1);
    expect(screen.getByTestId(`history-day-${d}`)).toHaveTextContent(has(formatTime(mine.checkInAt, lang)));
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('L3: the day summary opened from a correction shows the check-out', () => {
  const SUMMARY = { date: '2026-12-19', checkInAt: '2026-12-19T03:45:00.000Z', workedMinutes: 500, visits: { planned: 8, completed: 5, missed: 1, pending: 2, unplanned: 1, productive: 4 }, tasks: null, distanceKm: null, openExceptions: 0, draftExpenseAmount: null };
  const DAY = { id: 'd19', date: '2026-12-19', checkInAt: '2026-12-19T03:45:00.000Z', checkOutAt: '2026-12-19T13:00:00.000Z', statusCode: 'PRESENT', statusLabels: L('Present'), workTypeCode: null, lateMinutes: null, earlyExitMinutes: null, workedMinutes: 500, flags: [], autoCheckedOut: false, leaveTypeCode: null, version: 2 };
  afterEach(() => setLang('en'));
  it.each(LANGS)('%s: from the day of the history (the summary has no check-out field)', async (lang) => {
    await setLang(lang);
    useLocalSearchParams.mockReturnValue({ date: '2026-12-19' });
    jest.spyOn(actions, 'daySummary').mockResolvedValue(cached(SUMMARY) as never);
    jest.spyOn(actions, 'attendanceHistory').mockResolvedValue(cached([DAY]) as never);
    render(<DaySummary />);
    const out = await screen.findByTestId('day-check-out');
    expect(out).toHaveTextContent(has(formatTime(DAY.checkOutAt, lang)));
    expect(out).toHaveTextContent(has(i18n.t('daySummary.checkOut')));
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('the summary\'s own check-out wins when the server sends one; none yet → "not checked out"', async () => {
    useLocalSearchParams.mockReturnValue({ date: '2026-12-19' });
    jest.spyOn(actions, 'daySummary').mockResolvedValue(cached({ ...SUMMARY, checkOutAt: '2026-12-19T14:00:00.000Z' }) as never);
    jest.spyOn(actions, 'attendanceHistory').mockResolvedValue(cached([DAY]) as never);
    const r = render(<DaySummary />);
    expect(await screen.findByTestId('day-check-out')).toHaveTextContent(has(formatTime('2026-12-19T14:00:00.000Z', 'en')));
    r.unmount();
    jest.spyOn(actions, 'daySummary').mockResolvedValue(cached(SUMMARY) as never);
    jest.spyOn(actions, 'attendanceHistory').mockResolvedValue(cached([{ ...DAY, checkOutAt: null }]) as never);
    render(<DaySummary />);
    expect(await screen.findByTestId('day-check-out')).toHaveTextContent(has(i18n.t('daySummary.notCheckedOut')));
  });
});

describe('L4: a refused leave request never shows its raw type code', () => {
  const LEAVE = { year: 2026, policy: { allowNegative: false, backdateDays: 3, yearStartMonth: 1 }, types: [], balances: [], requests: [] };
  const REQ = { id: 'l9', typeCode: 'CASUAL', typeLabels: {}, fromDate: '2027-01-05', toDate: '2027-01-05', fromHalf: null, toHalf: null, days: 1, status: 'REJECTED', statusLabels: L('Rejected'), reason: null, decisionComment: 'Busy week', version: 2 };
  afterEach(() => setLang('en'));
  it.each(LANGS)('%s: no labels anywhere → the code as words', async (lang) => {
    await setLang(lang);
    jest.spyOn(actions, 'myLeave').mockResolvedValue(cached(LEAVE) as never);
    jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([{ row: row('leave_request', REQ), sync: null }] as never);
    jest.spyOn(repos.masters, 'list').mockResolvedValue([]);
    render(<Leave />);
    const card = await screen.findByTestId('leave-request-l9');
    expect(card).toHaveTextContent(/Casual/);
    expect(card).not.toHaveTextContent(/CASUAL/);
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('the leave-type master label when the phone has it (a retired type too)', async () => {
    jest.spyOn(actions, 'myLeave').mockResolvedValue(cached(LEAVE) as never);
    jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([{ row: row('leave_request', REQ), sync: null }] as never);
    jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => (list === 'leave_type' ? [{ id: 'm', listKey: 'leave_type', code: 'CASUAL', labels: { en: 'Casual leave (old)' }, active: false, sort: 1 } as MasterValue] : []));
    render(<Leave />);
    expect(await screen.findByTestId('leave-request-l9')).toHaveTextContent(/Casual leave \(old\)/);
  });
});

describe('H1.4: the tracking card says "accepted" only for what the server kept', () => {
  afterEach(() => setLang('en'));
  it.each(LANGS)('%s: points held for the check-in, last accepted time, kept 0 of 5', async (lang) => {
    await setLang(lang);
    useApp.setState({ tracker: { ...IDLE_TRACKER, running: true, waiting: 5, held: 5, lastSentAt: Date.parse('2026-12-22T10:00:00Z'), lastAcceptedAt: Date.parse('2026-12-22T09:00:00Z'), lastResult: { received: 5, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' } } });
    render(<TrackingStatusCard testID="tc" />);
    expect(screen.getByTestId('tc-held')).toHaveTextContent(i18n.t('tracking.heldForCheckIn', { count: 5, n: '5' }));
    expect(screen.getByTestId('tc-last-kept')).toHaveTextContent(i18n.t('tracking.lastKept', { count: 5, kept: '0', n: '5' }));
    expect(screen.getByTestId('tc-last')).toHaveTextContent(has(i18n.t('tracking.lastAccepted', { time: '' }).trim()));
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('nothing accepted yet: no "last sent" line at all (an answer that stored nothing is not "sent")', () => {
    useApp.setState({ tracker: { ...IDLE_TRACKER, running: true, waiting: 0, lastSentAt: Date.now(), lastAcceptedAt: null, lastResult: { received: 5, stored: 0, active: false, inactiveReason: 'NOT_CHECKED_IN' } } });
    render(<TrackingStatusCard testID="tc" />);
    expect(screen.queryByTestId('tc-last')).toBeNull();
    expect(screen.getByTestId('tc-last-kept')).toBeTruthy();
  });
});
