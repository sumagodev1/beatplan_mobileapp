/**
 * Code review H1 (PHASE10_CODE_REVIEW3 "H1 fix") — screens: a check-in refused MARKED_BY_CORRECTION (#5: own text, no
 * Remove / Retry, a correction request filled in with the phone's times), a visit refused ATTENDANCE_REQUIRED says it
 * goes again by itself (#1), the correction help says to remove the item after the approval (#10), and the tracking card
 * says which points wait for a correction (#6). en / hi / mr, no raw keys.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import i18n, { formatClock, formatDate } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, engine, IDLE_TRACKER, repos, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import type { Attendance, MasterValue } from '../core/db/models';
import type { OutboxOperation } from '../core/sync/types';
import { zonedParts } from '../core/orgTime';
import SyncCentre from '../app/(app)/(tabs)/sync';
import CorrectionNew from '../app/(app)/attendance/correction/new';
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
/** Contains `text` (toHaveTextContent with a string wants the whole text). */
const has = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const boot = (): Bootstrap => ({
  ...demoBootstrap,
  permissions: [...(demoBootstrap.permissions ?? []), 'leave.request.create', 'att.correction.request'],
} as Bootstrap);
const LANGS = ['en', 'hi', 'mr'] as const;
const setLang = (lang: string) => act(async () => void (await i18n.changeLanguage(lang)));

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  (router.push as jest.Mock).mockClear();
  useLocalSearchParams.mockReturnValue({});
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), tracker: IDLE_TRACKER });
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue));
  jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([]);
});
afterEach(() => setLang('en'));
afterAll(() => i18n.changeLanguage('en'));

const IN = '2026-12-22T04:00:00.000Z';
const OUT = '2026-12-22T12:30:00.000Z';
const op = (over: Partial<OutboxOperation>): OutboxOperation => ({
  operationId: 'ci', seq: 1, entity: 'attendance', entityId: 'day-1', op: 'CREATE', action: null, payload: { id: 'day-1', date: '2026-12-22', checkInAt: IN },
  baseVersion: null, dependsOn: null, status: 'FAILED', attempts: 1, nextAttemptAt: 0, clientTime: IN, createdAt: 1, updatedAt: 1, resolution: null,
  lastErrorCode: 'DUPLICATE', lastErrorMessage: 'x', lastErrorDetails: null, ...over,
} as unknown as OutboxOperation);
const open = async (o: OutboxOperation) => {
  jest.spyOn(engine, 'listOperations').mockResolvedValue([o]);
  render(<SyncCentre />);
  await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
};
const clock = (iso: string) => zonedParts(iso, 'Asia/Kolkata')!.time;

describe('#5 a check-in refused because the day was marked by a correction without times', () => {
  const marked = op({ lastErrorDetails: { reason: 'MARKED_BY_CORRECTION', date: '2026-12-22', dayId: 'srv' } });
  it.each(LANGS)('%s: its own words with the date; no Retry, no Remove; "Ask for a correction" opens it with the phone\'s times', async (lang) => {
    await setLang(lang);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'day-1', date: '2026-12-22', checkInAt: IN, checkOutAt: OUT } as Attendance as never);
    await open(marked);
    expect(await screen.findByTestId('op-check-in-marked-by-correction')).toHaveTextContent(i18n.t('sync.checkInMarkedByCorrection', { date: formatDate('2026-12-22', lang) }));
    expect(screen.queryByTestId('retry-op')).toBeNull();
    expect(screen.queryByTestId('discard-op')).toBeNull();
    expect(screen.queryByTestId('op-check-in-retry')).toBeNull();
    fireEvent.press(await screen.findByTestId('op-request-correction'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date: '2026-12-22', kind: 'WRONG_TIME', in: clock(IN), inAt: IN, out: clock(OUT), outAt: OUT } });
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('no check-out on the phone yet: a missed check-in with the check-in time only', async () => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'day-1', date: '2026-12-22', checkInAt: IN, checkOutAt: null } as Attendance as never);
    await open(marked);
    fireEvent.press(await screen.findByTestId('op-request-correction'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/attendance/correction/new', params: { date: '2026-12-22', kind: 'MISSED_CHECK_IN', in: clock(IN), inAt: IN } });
  });
  it('the correction request opens filled in (kind, date, times) and sends them in the organization\'s zone', async () => {
    const req = jest.spyOn(actions, 'requestCorrection').mockResolvedValue('k1' as never);
    useLocalSearchParams.mockReturnValue({ date: '2026-12-22', kind: 'WRONG_TIME', in: clock(IN), out: clock(OUT) });
    render(<CorrectionNew />);
    expect(await screen.findByTestId('correction-in')).toHaveTextContent(has(formatClock(clock(IN), 'en')));
    expect(screen.getByTestId('correction-out')).toHaveTextContent(has(formatClock(clock(OUT), 'en')));
    fireEvent.press(screen.getByTestId('correction-reason-OTHER'));
    fireEvent.changeText(screen.getByTestId('correction-remark'), 'My times');
    await act(async () => fireEvent.press(screen.getByTestId('correction-submit')));
    expect(req).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-12-22', kind: 'WRONG_TIME', requestedCheckInAt: IN, requestedCheckOutAt: OUT }), []);
  });
  it('bad parameters are ignored (no kind, no times)', async () => {
    useLocalSearchParams.mockReturnValue({ date: '2026-12-22', kind: 'DELETE_DAY', in: '25:00', out: 'x' });
    render(<CorrectionNew />);
    await screen.findByTestId('correction-new-screen');
    expect(screen.queryByTestId('correction-in')).toBeNull();
  });
});

describe('#1 a visit check-in refused ATTENDANCE_REQUIRED says it goes again by itself', () => {
  it.each(LANGS)('%s', async (lang) => {
    await setLang(lang);
    await open(op({ entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED', permanent: true } }));
    expect(await screen.findByTestId('op-waits-day-check-in')).toHaveTextContent(i18n.t('sync.waitsForDayCheckIn'));
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('#10 the correction help: remove the item after the correction is approved', () => {
  it.each([['en', /after the correction is approved/], ['hi', /स्वीकृत होने के बाद/], ['mr', /मंजूर झाल्यानंतर/]] as const)('%s', async (lang, re) => {
    await setLang(lang);
    expect(i18n.t('sync.correctionHelp')).toMatch(re);
    expect(i18n.t('sync.correctionHelp_date', { date: 'x' })).toMatch(re);
    await open(op({ lastErrorCode: 'INVALID_TRANSITION', lastErrorDetails: { reason: 'DAY_CLOSED', date: '2026-12-22' } }));
    expect(await screen.findByTestId('op-correction-help')).toHaveTextContent(i18n.t('sync.correctionHelp_date', { date: formatDate('2026-12-22', lang) }));
  });
});

describe('#6 the tracking card says which points wait for a check-in and which for a correction', () => {
  it.each(LANGS)('%s', async (lang) => {
    await setLang(lang);
    useApp.setState({ tracker: { ...IDLE_TRACKER, running: true, waiting: 9, held: 7, heldForCorrection: 4 } });
    render(<TrackingStatusCard testID="tc" />);
    expect(screen.getByTestId('tc-held')).toHaveTextContent(i18n.t('tracking.heldForCheckIn', { count: 3, n: '3' }));
    expect(screen.getByTestId('tc-held-correction')).toHaveTextContent(i18n.t('tracking.heldForCorrection', { count: 4, n: '4' }));
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('all held points wait for a correction: no check-in line', () => {
    useApp.setState({ tracker: { ...IDLE_TRACKER, running: true, waiting: 4, held: 4, heldForCorrection: 4 } });
    render(<TrackingStatusCard testID="tc" />);
    expect(screen.queryByTestId('tc-held')).toBeNull();
    expect(screen.getByTestId('tc-held-correction')).toBeTruthy();
  });
});

describe('re-check P1: a visit action waiting for a check-in still on the phone says which one', () => {
  it.each(LANGS)('%s', async (lang) => {
    await setLang(lang);
    const ci = op({ operationId: 'ci', status: 'QUEUED', lastErrorCode: null, lastErrorDetails: null, attempts: 0 });
    const visit = op({ operationId: 'v-ci', seq: 2, entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, clientTime: OUT, status: 'QUEUED', lastErrorCode: null, lastErrorDetails: null, attempts: 0 });
    jest.spyOn(engine, 'listOperations').mockResolvedValue([ci, visit]);
    render(<SyncCentre />);
    expect(await screen.findByTestId('op-waits-for-check-in')).toHaveTextContent(i18n.t('sync.waitsForCheckIn', { date: formatDate('2026-12-22', lang) }));
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('sent check-in (or none): no such line', async () => {
    const ci = op({ operationId: 'ci', status: 'SYNCED', lastErrorCode: null, lastErrorDetails: null });
    const visit = op({ operationId: 'v-ci', seq: 2, entity: 'visit', entityId: 'v-1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, clientTime: OUT, status: 'QUEUED', lastErrorCode: null, lastErrorDetails: null, attempts: 0 });
    jest.spyOn(engine, 'listOperations').mockResolvedValue([ci, visit]);
    render(<SyncCentre />);
    await screen.findByTestId('sync-tab-queue');
    await act(async () => undefined);
    expect(screen.queryByTestId('op-waits-for-check-in')).toBeNull();
  });
});
