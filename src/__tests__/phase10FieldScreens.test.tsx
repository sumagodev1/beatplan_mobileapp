/**
 * PHASE10 N.11 / N.9 — field screens on the phone (tasks, expenses, leave, attendance day / history / correction,
 * activity) in en / hi / mr × light / dark: the screen renders from local records + cached reads, no raw keys, and
 * the loading / empty / offline / permission-denied states; offline actions go to the outbox (actions.*).
 */
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n, { formatDay, formatTime } from '../i18n';
import { ApiError } from '../core/api/types';
import { FieldOpError } from '../core/fieldwork/ops';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, engine, repos, todayStr, useApp } from '../core/app';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap, WorkflowDef } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { FieldRecordRow } from '../core/fieldwork/records';
import type { LocalSyncInfo } from '../core/fieldwork/views';
import Tasks from '../app/(app)/tasks/index';
import TaskDetail from '../app/(app)/tasks/[id]';
import SyncCentre from '../app/(app)/(tabs)/sync';
import { syncInfoOf } from '../core/fieldwork/views';
import type { OutboxOperation } from '../core/sync/types';
import Leave from '../app/(app)/leave/index';
import LeaveNew from '../app/(app)/leave/new';
import Expenses from '../app/(app)/expenses/index';
import Claim from '../app/(app)/expenses/[id]';
import { MOCK_FIELD_WORKFLOWS } from '../core/api/mockFieldwork';
import DaySummary from '../app/(app)/attendance/day';
import History from '../app/(app)/attendance/history';
import CorrectionNew from '../app/(app)/attendance/correction/new';
import Activity from '../app/(app)/activity';
import AttendanceScreen from '../app/(app)/attendance/index';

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



const { useLocalSearchParams, router } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock; router: { push: jest.Mock; back: jest.Mock } };
const L = (en: string) => ({ en, hi: en, mr: en });
const TASK_WF = {
  states: [
    { code: 'OPEN', category: 'OPEN', labels: L('Open') }, { code: 'IN_PROGRESS', category: 'IN_PROGRESS', labels: L('In progress') },
    { code: 'SUBMITTED', category: 'IN_PROGRESS', labels: L('Submitted') }, { code: 'CLOSED', category: 'DONE', labels: L('Closed') },
  ],
  transitions: [
    { from: 'OPEN', to: 'IN_PROGRESS', action: 'start', permissions: ['task.record.execute'] },
    { from: 'IN_PROGRESS', to: 'SUBMITTED', action: 'submit', permissions: ['task.record.execute'] },
    { from: 'SUBMITTED', to: 'CLOSED', action: 'close', permissions: ['task.record.verify'] },
  ],
} as unknown as WorkflowDef;
const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({
  ...demoBootstrap,
  modules: [...(demoBootstrap.modules ?? []), 'tasks', 'expenses'],
  permissions: [...(demoBootstrap.permissions ?? []), 'task.record.view', 'task.record.execute', 'exp.claim.view', 'exp.claim.submit', 'leave.request.create', 'att.correction.request'],
  workflows: { ...demoBootstrap.workflows, task: TASK_WF },
  ...over,
} as Bootstrap);
const row = (entity: string, record: Record<string, unknown>): FieldRecordRow => ({ entity, id: String(record.id), dataset: entity, version: 1, record, updatedAt: 1 } as FieldRecordRow);
const sync = (over: Partial<LocalSyncInfo> = {}): LocalSyncInfo => ({ status: 'QUEUED', pendingAction: null, localOnly: false, lastErrorCode: null, lastErrorDetails: null, count: 1, waitingAction: over.pendingAction ?? null, refusedAction: null, ...over });
const masterRows = (list: string): MasterValue[] => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue);
const cached = <T,>(data: T) => ({ cached: { data, fetchedAt: Date.now() - 60_000 } });
const offline = { cached: null, error: Object.assign(new Error('Offline'), { code: 'NETWORK_ERROR' }) };

const TASK = { id: 't1', title: 'Fix display stand', categoryCode: null, priorityCode: null, dueAt: '2026-12-20T10:00:00.000Z', overdue: true, status: 'IN_PROGRESS', statusLabels: L('In progress'), statusCategory: 'IN_PROGRESS', customerId: null, visitId: null, evidenceRule: { photo: true, gps: false, comment: true, minPhotos: 1 }, attachmentFileIds: [], progressNote: null, lastComment: null, escalation: null, version: 2 };
const CLAIM = { id: 'c1', number: 'EXP-1', title: 'Week 51', periodFrom: '2026-12-14', periodTo: '2026-12-20', status: 'DRAFT', statusLabels: L('Draft'), statusCategory: 'OPEN', currency: 'INR', totalAmount: 640, approvedAmount: null, itemCount: 1, violationCount: 1, version: 1, items: [{ id: 'i1', typeCode: 'TA_DA', date: '2026-12-15', amount: 640, distanceKm: 160, receiptFileIds: [], description: null }] };
const LEAVE = {
  year: 2026, policy: { allowNegative: false, backdateDays: 3, yearStartMonth: 1 },
  types: [{ code: 'CASUAL', labels: L('Casual'), halfDayAllowed: true, documentAfterDays: null, allowNegative: false, paid: true }],
  balances: [{ typeCode: 'CASUAL', typeLabels: L('Casual'), year: 2026, opening: 0, accrued: 12, used: 6, pending: 0, adjusted: 0, available: 6 }],
  requests: [{ id: 'l1', typeCode: 'CASUAL', typeLabels: L('Casual'), fromDate: '2027-01-05', toDate: '2027-01-06', fromHalf: null, toHalf: null, days: 2, status: 'PENDING', statusLabels: L('Pending'), reason: 'Trip', version: 1 }],
};
const SUMMARY = { date: '2026-12-22', checkInAt: '2026-12-22T03:45:00.000Z', workedMinutes: 275, visits: { planned: 8, completed: 5, missed: 1, pending: 2, unplanned: 1, productive: 4 }, tasks: { due: 2, done: 1, overdue: 1 }, distanceKm: 18.4, openExceptions: 1, draftExpenseAmount: 320 };
const DAYS = [{ id: 'd1', date: '2026-12-21', checkInAt: '2026-12-21T03:50:00.000Z', checkOutAt: '2026-12-21T12:40:00.000Z', statusCode: 'PRESENT', statusLabels: L('Present'), workTypeCode: 'FIELD', lateMinutes: 20, earlyExitMinutes: null, workedMinutes: 530, flags: [], autoCheckedOut: false, leaveTypeCode: null, version: 1 }];
const CORR = [{ id: 'k1', date: '2026-12-19', kind: 'MISSED_CHECK_OUT', requested: { checkOutAt: '2026-12-19T13:00:00.000Z' }, reasonCode: 'FORGOT_CHECK_OUT', reasonLabels: L('Forgot to check out'), remark: null, status: 'PENDING', statusLabels: L('Pending'), decidedByName: null, decidedAt: null, decisionComment: null, version: 1, createdAt: null }];

function stubData() {
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => masterRows(list));
  jest.spyOn(actions, 'fieldRecordsWithSync').mockImplementation(async (entity: string) => {
    if (entity === 'task') return [{ row: row('task', TASK), sync: sync({ pendingAction: 'start' }) }, { row: row('task', { ...TASK, id: 't2', title: 'Old', status: 'CLOSED', statusCategory: 'DONE', overdue: false }), sync: null }];
    if (entity === 'expense_claim') return [{ row: row('expense_claim', CLAIM), sync: null }];
    if (entity === 'leave_request') return [{ row: row('leave_request', LEAVE.requests[0]!), sync: null }];
    if (entity === 'attendance_correction') return [{ row: row('attendance_correction', { id: 'k2', date: '2026-12-18', kind: 'WRONG_TIME', reasonCode: 'OTHER', status: '', version: 0 }), sync: sync({ localOnly: true }) }];
    return [];
  });
  jest.spyOn(actions, 'fieldRecordWithSync').mockImplementation(async (entity: string) => (entity === 'task' ? { row: row('task', TASK), sync: null } : { row: row('expense_claim', CLAIM), sync: null }));
  jest.spyOn(actions, 'myLeave').mockResolvedValue(cached(LEAVE) as never);
  jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 2, dayList: [], available: 6, afterApproval: 4, plannedVisits: 0, documentRequired: false, overlapping: null } as never);
  jest.spyOn(actions, 'expensePolicy').mockResolvedValue(cached({ date: '2026-12-22', currency: 'INR', submitWithinDays: 30, types: [{ typeCode: 'TA_DA', labels: L('TA / DA'), distanceBased: true, receiptRequired: false, policyCode: 'T', period: 'PER_DAY', capAmount: 600, ratePerKm: 4, receiptRequiredAbove: null, distanceTolerancePct: 10 }] }) as never);
  jest.spyOn(actions, 'expenseDistance').mockResolvedValue(cached({ date: '2026-12-22', km: 18.4, source: 'LIVE' }) as never);
  jest.spyOn(actions, 'daySummary').mockResolvedValue(cached(SUMMARY) as never);
  jest.spyOn(actions, 'attendanceHistory').mockResolvedValue(cached(DAYS) as never);
  jest.spyOn(actions, 'myCorrections').mockResolvedValue(cached(CORR) as never);
  jest.spyOn(actions, 'activity').mockResolvedValue([
    { id: 'o1', entity: 'leave_request', op: 'CREATE', action: null, status: 'SYNCED', at: Date.now() - 5000, entityId: 'l1' },
    { id: 'o2', entity: 'task', op: 'ACTION', action: 'start', status: 'FAILED', at: Date.now() - 1000, entityId: 't1' },
  ]);
}

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  useLocalSearchParams.mockReturnValue({});
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot() });
  stubData();
});
afterAll(() => i18n.changeLanguage('en'));

// Each row has 4 cells (params null when none): a shorter row would make jest treat the last argument as `done`.
const SCREENS: [string, () => React.ReactElement, string, Record<string, string> | null][] = [
  ['tasks', () => <Tasks />, 'task-t1', null],
  ['task detail', () => <TaskDetail />, 'task-card', { id: 't1' }],
  ['leave', () => <Leave />, 'leave-request-l1', null],
  ['leave new', () => <LeaveNew />, 'leave-new-screen', null],
  ['expenses', () => <Expenses />, 'claim-c1', null],
  ['claim', () => <Claim />, 'claim-summary', { id: 'c1' }],
  ['day summary', () => <DaySummary />, 'day-visits-planned', null],
  ['history', () => <History />, 'history-day-2026-12-21', null],
  ['correction', () => <CorrectionNew />, 'correction-new-screen', null],
  ['activity', () => <Activity />, 'activity-o2', null],
];

describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
  });
  it.each(SCREENS)('%s renders its content, no raw keys', async (_n, el, testID, params) => {
    if (params) useLocalSearchParams.mockReturnValue(params);
    render(el());
    expect(await screen.findByTestId(testID)).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('§11.9.8: a refused task action names the field, in both forms of error.details', () => {
  const COMMENT = [{ path: 'comment', code: 'REQUIRED' }];
  const FILE = [{ path: 'fileIds', code: 'NOT_ALLOWED', params: { parentType: 'task' } }];
  const CASES = ['en', 'hi', 'mr'].flatMap((lang) => [
    [lang, 'comment, object', { issues: COMMENT }, 'errors.EVIDENCE_REQUIRED_comment'],
    [lang, 'comment, bare list (older server / stored refusal)', COMMENT, 'errors.EVIDENCE_REQUIRED_comment'],
    [lang, 'file, object', { issues: FILE }, 'errors.field.FILE_NOT_ALLOWED'],
    [lang, 'file, bare list', FILE, 'errors.field.FILE_NOT_ALLOWED'],
  ] as [string, string, unknown, string][]);
  afterEach(() => act(async () => void (await i18n.changeLanguage('en'))));

  it.each(CASES)('%s, %s: Sync card, task list and task screen say it', async (lang, _form, details, key) => {
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
    const op = {
      operationId: 'o1', seq: 1, entity: 'task', entityId: 't1', op: 'ACTION', action: 'submit', payload: {}, baseVersion: 2, dependsOn: null, status: 'FAILED', attempts: 1,
      nextAttemptAt: 0, clientTime: '2026-12-22T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null, lastErrorMessage: 'x', lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: details,
    } as unknown as OutboxOperation;
    const text = i18n.t(key);
    expect(text).not.toBe(i18n.t('errors.VALIDATION_FAILED'));

    jest.spyOn(engine, 'listOperations').mockResolvedValue([op]);
    const card = render(<SyncCentre />);
    await act(async () => fireEvent.press(await screen.findByTestId('sync-tab-failed')));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
    card.unmount();

    const held = { row: row('task', TASK), sync: syncInfoOf([op]) };
    jest.spyOn(actions, 'fieldRecordsWithSync').mockResolvedValue([held] as never);
    const list = render(<Tasks />);
    expect(await screen.findByTestId('task-t1-sync-reason')).toHaveTextContent(text);
    list.unmount();

    useLocalSearchParams.mockReturnValue({ id: 't1' });
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue(held as never);
    render(<TaskDetail />);
    expect(await screen.findByTestId('task-sync-reason')).toHaveTextContent(text);
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('states and behaviour', () => {
  beforeEach(async () => {
    mockScheme = 'light';
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });
  it('tasks: overdue bucket, waiting action, done filter', async () => {
    render(<Tasks />);
    expect(await screen.findByTestId('tasks-section-overdue')).toBeTruthy();
    expect(screen.queryByTestId('task-t2')).toBeNull();
    fireEvent.press(screen.getByTestId('tasks-filter-done'));
    expect(await screen.findByTestId('task-t2')).toBeTruthy();
  });
  it('task submit: evidence required before queueing', async () => {
    useLocalSearchParams.mockReturnValue({ id: 't1' });
    const act1 = jest.spyOn(actions, 'taskAction').mockResolvedValue(undefined as never);
    render(<TaskDetail />);
    fireEvent.press(await screen.findByTestId('task-action-submit'));
    fireEvent.press(await screen.findByTestId('task-action-send'));
    expect(await screen.findByTestId('task-missing-photo')).toBeTruthy();
    expect(screen.getByText(i18n.t('tasks.missing.comment'))).toBeTruthy();
    expect(act1).not.toHaveBeenCalled();
  });
  it('simulator M10: with the previous action still queued the next step is offered (chain offline); a refused one stops the chain', async () => {
    useLocalSearchParams.mockReturnValue({ id: 't1' });
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: row('task', TASK), sync: sync({ pendingAction: 'start', status: 'QUEUED' }) } as never);
    const { unmount } = render(<TaskDetail />);
    expect(await screen.findByTestId('task-action-submit')).toBeTruthy();
    unmount();
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: row('task', TASK), sync: sync({ pendingAction: 'start', status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED' }) } as never);
    render(<TaskDetail />);
    expect(await screen.findByTestId('task-card')).toBeTruthy();
    expect(screen.queryByTestId('task-action-submit')).toBeNull();
  });
  it('module off / no permission → gated, not the screen', async () => {
    useApp.setState({ bootstrap: boot({ modules: ['visits', 'attendance', 'customers'] }) });
    render(<Expenses />);
    expect(screen.queryByTestId('expenses-screen')).toBeNull();
    useApp.setState({ bootstrap: boot({ permissions: ['visit.record.view'] }) });
    render(<Tasks />);
    expect(screen.queryByTestId('tasks-screen')).toBeNull();
  });
  it('simulator round 3: a decided correction opens its day (the summary of that day, never a later one)', async () => {
    const read = jest.spyOn(actions, 'daySummary');
    useLocalSearchParams.mockReturnValue({ date: '2026-12-19' });
    render(<DaySummary />);
    expect(await screen.findByTestId('day-visits-planned')).toBeTruthy();
    expect(read).toHaveBeenCalledWith('2026-12-19');
    expect(screen.getByText(/due that day/)).toBeTruthy();
    read.mockClear();
    useLocalSearchParams.mockReturnValue({ date: '2999-01-01' });
    render(<DaySummary />);
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(read.mock.calls.every((c) => c[0] !== '2999-01-01')).toBe(true);
  });
  it('simulator round 3: the decision reason is on the leave list and on the claim', async () => {
    jest.spyOn(actions, 'fieldRecordsWithSync').mockImplementation(async (entity: string) =>
      entity === 'leave_request' ? [{ row: row('leave_request', { ...LEAVE.requests[0]!, status: 'REJECTED', statusLabels: L('Rejected'), decidedByName: 'Asha Rao', decisionComment: 'Audit week' }), sync: null }] : [],
    );
    render(<Leave />);
    expect(await screen.findByTestId('leave-request-l1-decision')).toHaveTextContent('Asha Rao: Audit week');
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: row('expense_claim', { ...CLAIM, status: 'REJECTED', decidedByName: 'Asha Rao', decisionComment: 'No receipt' }), sync: null } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c1' });
    render(<Claim />);
    expect(await screen.findByTestId('claim-decision')).toHaveTextContent('Asha Rao: No receipt');
  });
  it('day summary offline without a copy → offline empty state', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'daySummary').mockResolvedValue(offline as never);
    render(<DaySummary />);
    expect(await screen.findByText(i18n.t('daySummary.offlineEmpty'))).toBeTruthy();
  });
  it('day summary shown from the kept copy with an "as of" notice when offline', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'daySummary').mockResolvedValue({ ...cached(SUMMARY), error: offline.error } as never);
    render(<DaySummary />);
    expect(await screen.findByTestId('day-as-of')).toBeTruthy();
  });
  it('history: corrections tab merges server rows and phone-only requests; pending can be cancelled', async () => {
    const cancel = jest.spyOn(actions, 'cancelCorrection').mockResolvedValue(undefined as never);
    render(<History />);
    fireEvent.press(await screen.findByTestId('history-tab-corrections'));
    expect(await screen.findByTestId('correction-k1')).toBeTruthy();
    expect(screen.getByTestId('correction-k2')).toBeTruthy();
    fireEvent.press(screen.getByTestId('correction-cancel-k1'));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('k1'));
    expect(screen.queryByTestId('correction-cancel-k2')).toBeNull();
  });
  it('P11-M147: history and corrections show no code, also for a state, kind or reason this app does not know', async () => {
    const server = jest.spyOn(actions, 'myCorrections').mockResolvedValue(cached([{ ...CORR[0]!, kind: 'NEW_KIND', reasonCode: 'NEW_REASON', reasonLabels: null, status: 'ON_HOLD', statusLabels: null }]) as never);
    jest.spyOn(actions, 'attendanceHistory').mockResolvedValue(cached([{ ...DAYS[0]!, statusCode: 'HALF_DAY_NEW', statusLabels: null }]) as never);
    await render(<History />);
    expect(await screen.findByTestId('history-day-2026-12-21')).not.toHaveTextContent(/HALF_DAY_NEW/);
    fireEvent.press(screen.getByTestId('history-tab-corrections'));
    const card = await screen.findByTestId('correction-k1');
    expect(card).not.toHaveTextContent(/[A-Z]+_[A-Z]+/);
    expect(card).toHaveTextContent(new RegExp(i18n.t('common.unknownCode')));
    server.mockRestore();
  });
  it('history: next month disabled at the current month; previous loads the month before', async () => {
    const hist = jest.spyOn(actions, 'attendanceHistory');
    render(<History />);
    await screen.findByTestId('history-day-2026-12-21');
    fireEvent.press(screen.getByTestId('history-prev'));
    await waitFor(() => expect(hist.mock.calls.length).toBeGreaterThanOrEqual(2));
    const months = hist.mock.calls.map((c) => c[0]);
    expect(months[months.length - 1]! < months[0]!).toBe(true);
  });
  it('correction: validation, remark required by the reason, queued with the org-zone time', async () => {
    const req = jest.spyOn(actions, 'requestCorrection').mockResolvedValue('k9' as never);
    useLocalSearchParams.mockReturnValue({ date: '2026-12-19' });
    render(<CorrectionNew />);
    fireEvent.press(await screen.findByTestId('correction-submit'));
    expect(await screen.findByText(i18n.t('correction.err.kind'))).toBeTruthy();
    expect(screen.getByText(i18n.t('correction.err.reason'))).toBeTruthy();
    fireEvent.press(screen.getByTestId('correction-kind-WORK_TYPE'));
    fireEvent.press(await screen.findByTestId('correction-work-type-OFFICE'));
    fireEvent.press(screen.getByTestId('correction-reason-OTHER'));
    fireEvent.press(screen.getByTestId('correction-submit'));
    expect(await screen.findByText(i18n.t('correction.err.remark'))).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('correction-remark'), 'Was at the office');
    await act(async () => {
      fireEvent.press(screen.getByTestId('correction-submit'));
    });
    expect(req).toHaveBeenCalledWith({ date: '2026-12-19', kind: 'WORK_TYPE', reasonCode: 'OTHER', remark: 'Was at the office', workTypeCode: 'OFFICE' }, []);
    expect(router.back).toHaveBeenCalled();
  });
  it('correction: refused while saving → the answer is named beside the button, at the field or as it is', async () => {
    const req = jest.spyOn(actions, 'requestCorrection').mockRejectedValue(new FieldOpError('date', 'INVALID'));
    (router.back as jest.Mock).mockClear();
    useLocalSearchParams.mockReturnValue({ date: '2026-12-19' });
    render(<CorrectionNew />);
    fireEvent.press(await screen.findByTestId('correction-kind-WORK_TYPE'));
    fireEvent.press(await screen.findByTestId('correction-work-type-OFFICE'));
    fireEvent.press(screen.getByTestId('correction-reason-OTHER'));
    fireEvent.changeText(screen.getByTestId('correction-remark'), 'Was at the office');
    const line = () => screen.getByTestId(/-first-error$/);
    await act(async () => void fireEvent.press(screen.getByTestId('correction-submit')));
    await waitFor(() => expect(line()).toHaveTextContent(i18n.t('forms.firstError', { field: i18n.t('correction.date') })));
    // a part without a place of its own on this form is not swallowed
    req.mockRejectedValue(new FieldOpError('evidenceFileIds', 'TOO_MANY'));
    await act(async () => void fireEvent.press(screen.getByTestId('correction-submit')));
    await waitFor(() => expect(line()).toHaveTextContent(i18n.t('correction.err.invalid')));
    expect(screen.getByTestId('correction-err-form')).toHaveTextContent(i18n.t('correction.err.invalid'));
    expect(router.back).not.toHaveBeenCalled();
  });
  it('correction: no permission → denied state', () => {
    useApp.setState({ bootstrap: boot({ permissions: ['visit.record.view'] }) });
    render(<CorrectionNew />);
    expect(screen.queryByTestId('correction-new-screen')).toBeNull();
  });
  it('leave: cancel a pending request after confirm', async () => {
    const cancel = jest.spyOn(actions, 'cancelLeave').mockResolvedValue(undefined as never);
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[1]?.onPress?.());
    render(<Leave />);
    fireEvent.press(await screen.findByTestId('leave-cancel-l1'));
    await waitFor(() => expect(cancel).toHaveBeenCalled());
  });
  it('activity: empty state', async () => {
    jest.spyOn(actions, 'activity').mockResolvedValue([]);
    render(<Activity />);
    expect(await screen.findByText(i18n.t('activity.empty'))).toBeTruthy();
  });
});

describe('PHASE10 N.9: check-in selfie by policy', () => {
  beforeEach(async () => {
    mockScheme = 'light';
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
  });
  const withPolicy = (selfieMissingAction: 'BLOCK' | 'FLAG') =>
    useApp.setState({ bootstrap: boot({ policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), selfieRequired: true, selfieMissingAction } } as never }) });

  it('simulator M12: Check out asks first and says how many visits are still in progress; nothing ends without the yes', async () => {
    const today = todayStr();
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue({ id: 'a1', date: today, checkInAt: `${today}T04:00:00.000Z`, checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    const wf = useApp.getState().bootstrap!.workflows.visit;
    const inProgress = wf.states.find((x) => x.category === 'IN_PROGRESS')!.code;
    jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([{ id: 'v1', status: inProgress }, { id: 'v2', status: inProgress }, { id: 'v3', status: 'PLANNED' }] as never);
    const out = jest.spyOn(actions, 'attendanceCheckOut').mockResolvedValue(undefined as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<AttendanceScreen />);
    // the permission read goes through the native mock (real timers)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1500));
    });
    await act(async () => fireEvent.press((await screen.findAllByTestId('attendance-check-out', {}, { timeout: 4000 }))[0]!));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0]![0]).toBe(i18n.t('attendance.checkOutConfirmTitle'));
    expect(alert.mock.calls[0]![1]).toBe(i18n.t('attendance.checkOutConfirmOpen', { count: 2 }));
    expect(out).not.toHaveBeenCalled();
    await act(async () => alert.mock.calls[0]![2]![1]!.onPress!());
    await waitFor(() => expect(out).toHaveBeenCalled());
  });

  it('P10-S1: a day left open past midnight is the one shown and checked out; an automatic check-out says so', async () => {
    const open = { id: 'a0', date: '2026-12-01', checkInAt: '2026-12-01T16:30:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' };
    const wd = jest.spyOn(actions, 'workingDay').mockResolvedValue({ day: open, today: '2026-12-02', carried: true } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    const first = render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-open-earlier', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('attendance-day')).toHaveTextContent(formatDay('2026-12-01', 'en'));
    expect(screen.getByText(i18n.t('attendance.openDayLabel'))).toBeTruthy();
    expect((await screen.findAllByTestId('attendance-check-out', {}, { timeout: 4000 })).length).toBeGreaterThan(0);
    first.unmount();
    wd.mockResolvedValue({ day: { ...open, checkOutAt: '2026-12-01T18:30:00.000Z' }, today: '2026-12-01', carried: false } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({ flags: ['AUTO_CHECKOUT'] });
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-auto-checkout', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('attendance-open-earlier')).toBeNull();
  });

  it('PHASE9 §3.3 breaks: running break with its time, total and history; End break; check-out during a break says it ends it', async () => {
    const day = { id: 'a1', date: '2026-12-22', checkInAt: '2026-12-22T03:00:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 2, syncStatus: 'SYNCED' };
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day, today: '2026-12-22', carried: false } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    const state = { onBreakSince: '2026-12-22T08:00:00.000Z', minutes: 15, pending: true, history: [
      { start: '2026-12-22T05:00:00.000Z', end: '2026-12-22T05:15:00.000Z', endedByCheckOut: false, pending: false },
      { start: '2026-12-22T08:00:00.000Z', end: null, endedByCheckOut: false, pending: true },
    ] };
    jest.spyOn(actions, 'dayBreaks').mockResolvedValue(state);
    jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([]);
    const brk = jest.spyOn(actions, 'attendanceBreak').mockResolvedValue(undefined as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-break-running', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('attendance-break-total')).toHaveTextContent(i18n.t('attendance.breakTotal', { minutes: 15 }));
    expect(screen.getByTestId('attendance-break-row-0')).toBeTruthy();
    expect(screen.getByTestId('attendance-break-row-1')).toBeTruthy();
    expect(screen.getByTestId('attendance-break-waiting')).toBeTruthy();
    expect(screen.queryByTestId('attendance-break-start')).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1500));
    });
    await act(async () => fireEvent.press((await screen.findAllByTestId('attendance-break-end', {}, { timeout: 4000 }))[0]!));
    await waitFor(() => expect(brk).toHaveBeenCalledWith('end', expect.anything()));
    await act(async () => fireEvent.press((await screen.findAllByTestId('attendance-check-out'))[0]!));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0]![1]).toBe(i18n.t('attendance.checkOutConfirmOnBreak'));
  });

  it('sim run 2 L5: an open day of an earlier date is named by its date in the check-out question, never "today"', async () => {
    const day = { id: 'a0', date: '2026-12-01', checkInAt: '2026-12-01T04:00:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' };
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day, today: todayStr(), carried: true } as never);
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(day as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([]);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<AttendanceScreen />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1500));
    });
    await act(async () => fireEvent.press((await screen.findAllByTestId('attendance-check-out', {}, { timeout: 4000 }))[0]!));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0]![1]).toBe(i18n.t('attendance.checkOutConfirmBodyDay', { date: formatDay('2026-12-01', 'en') }));
  });

  it('sim run 2 L5: break minutes from the server without their times here: no "No breaks" next to the total', async () => {
    const day = { id: 'a1', date: todayStr(), checkInAt: `${todayStr()}T03:00:00.000Z`, checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 2, syncStatus: 'SYNCED' };
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day, today: todayStr(), carried: false } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    jest.spyOn(actions, 'dayBreaks').mockResolvedValue({ onBreakSince: null, minutes: 4, pending: false, history: [] });
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-breaks-none', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('attendance.breaksNoTimes'));
    expect(screen.queryByText(i18n.t('attendance.breaksNone'))).toBeNull();
  });

  it('PHASE9 §3.3 breaks: hidden when the policy is off; Start break when not on a break', async () => {
    const day = { id: 'a1', date: '2026-12-22', checkInAt: '2026-12-22T03:00:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 2, syncStatus: 'SYNCED' };
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day, today: '2026-12-22', carried: false } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    jest.spyOn(actions, 'dayBreaks').mockResolvedValue({ onBreakSince: null, minutes: 0, pending: false, history: [] });
    const first = render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-breaks-none', {}, { timeout: 4000 })).toBeTruthy();
    expect((await screen.findAllByTestId('attendance-break-start', {}, { timeout: 4000 })).length).toBeGreaterThan(0);
    first.unmount();
    useApp.setState({ bootstrap: boot({ policy: { ...demoBootstrap.policy, attendance: { ...(demoBootstrap.policy?.attendance as object), trackBreaks: false } } as never }) });
    render(<AttendanceScreen />);
    expect((await screen.findAllByTestId('attendance-check-out', {}, { timeout: 4000 })).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('attendance-breaks')).toBeNull();
  });

  it('a check-out queued offline for a day the server closed automatically: said plainly, with Clear', async () => {
    const day = { id: 'a1', date: '2026-12-22', checkInAt: '2026-12-22T03:00:00.000Z', checkInLat: null, checkInLng: null, checkOutAt: '2026-12-22T19:00:00.000Z', checkOutLat: null, checkOutLng: null, version: 2, syncStatus: 'CONFLICT' };
    jest.spyOn(actions, 'workingDay').mockResolvedValue({ day, today: '2026-12-22', carried: false } as never);
    jest.spyOn(repos.attendance, 'extras').mockResolvedValue({});
    const op = { operationId: 'op-out', seq: 3, entity: 'attendance', entityId: 'a1', op: 'UPDATE', action: null, payload: { checkOut: true }, baseVersion: 2, status: 'CONFLICT', attempts: 1, nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1,
      lastErrorCode: 'CONFLICT', lastErrorDetails: null, serverRecord: { id: 'a1', checkOutAt: '2026-12-22T16:30:00.000Z', autoCheckedOut: true, version: 3 } };
    jest.spyOn(engine, 'listOperations').mockResolvedValue([op] as never);
    const clear = jest.spyOn(actions, 'clearClosedDayOp').mockResolvedValue(null);
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-closed-day', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('attendance-closed-day-checkout-text')).toHaveTextContent(i18n.t('sync.dayClosedAuto', { time: formatTime('2026-12-22T16:30:00.000Z', 'en') }));
    expect(screen.queryByTestId('attendance-checkout-waiting')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('attendance-closed-day-checkout-clear')));
    expect(clear).toHaveBeenCalledWith('op-out');
  });

  it('BLOCK: a cancelled selfie checks nothing in; a taken one goes with the check-in', async () => {
    withPolicy('BLOCK');
    const checkIn = jest.spyOn(actions, 'attendanceCheckIn').mockResolvedValue(undefined);
    const cap = jest.spyOn(actions, 'captureMedia').mockResolvedValueOnce(null as never);
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-selfie-note', {}, { timeout: 4000 })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('attendance-check-in')));
    expect(await screen.findByText(i18n.t('attendance.selfieNeeded'))).toBeTruthy();
    expect(checkIn).not.toHaveBeenCalled();
    expect(cap.mock.calls[0]![0]).toMatchObject({ purpose: 'ATTENDANCE_SELFIE', source: 'camera', facing: 'front' });
    const selfie = { id: 's-1', purpose: 'ATTENDANCE_SELFIE', localUri: 'file:///s.jpg', mime: 'image/jpeg', sizeBytes: 3, sha256: 'h' };
    cap.mockResolvedValueOnce(selfie as never);
    await act(async () => fireEvent.press(screen.getByTestId('attendance-check-in')));
    await waitFor(() => expect(checkIn).toHaveBeenCalled());
    expect(checkIn.mock.calls[0]![1]).toEqual(selfie);
  });

  it('FLAG: no selfie still checks in (the server flags SELFIE_MISSING)', async () => {
    withPolicy('FLAG');
    const checkIn = jest.spyOn(actions, 'attendanceCheckIn').mockResolvedValue(undefined);
    jest.spyOn(actions, 'captureMedia').mockResolvedValue(null as never);
    render(<AttendanceScreen />);
    expect(await screen.findByTestId('attendance-selfie-note', {}, { timeout: 4000 })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('attendance-check-in')));
    await waitFor(() => expect(checkIn).toHaveBeenCalled());
    expect(checkIn.mock.calls[0]![1]).toBeNull();
  });
  it('review M5: a new claim is autosaved and restored with its receipts; a refused submit shows its error', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'new' });
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    const first = render(<Claim />);
    fireEvent.changeText(await screen.findByTestId('claim-title'), 'Pune trip');
    first.unmount();
    await waitFor(() => expect(save).toHaveBeenCalled());
    const [key, values] = save.mock.calls.at(-1)!;
    expect(key).toBe('expense:claim:new');
    expect(values).toMatchObject({ title: 'Pune trip', items: [] });
    const receipt = { id: '00000000-0000-4000-8000-0000000000r1', purpose: 'EXPENSE_RECEIPT', localUri: 'bp-doc://evidence/r1.jpg', mime: 'image/jpeg', sizeBytes: 3, sha256: 'h' };
    const items = [{ id: 'i1', typeCode: 'TA_DA', date: '2026-12-22', amount: 120, receiptFileIds: [receipt.id] }];
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values: { ...values, items }, files: [receipt] as never, savedAt: 1, base: null });
    const saveClaim = jest.spyOn(actions, 'saveExpenseDraft').mockResolvedValue('c-9');
    jest.spyOn(actions, 'expenseAction').mockRejectedValue(new ApiError('FORBIDDEN', 'no', false));
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined);
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => buttons?.[1]?.onPress?.());
    render(<Claim />);
    expect(await screen.findByTestId('claim-draft-restored')).toBeTruthy();
    expect(screen.getByTestId('claim-title').props.value).toBe('Pune trip');
    await act(async () => fireEvent.press(screen.getByTestId('claim-action-submit')));
    await waitFor(() => expect(saveClaim).toHaveBeenCalled());
    expect(saveClaim.mock.calls[0]![2]).toEqual([receipt]); // the receipt captured before the kill goes with the claim
    expect(discard).toHaveBeenCalledWith('expense:claim:new');
    expect(await screen.findByTestId('claim-error')).toBeTruthy();
  });

  it('code review 3 B2: a claim whose submit was refused with its CREATE is editable, offers Submit and says to submit again', async () => {
    jest.spyOn(actions, 'loadDraft').mockResolvedValue(null);
    const refused = sync({ status: 'FAILED', pendingAction: 'submit', waitingAction: null, refusedAction: 'submit', lastErrorCode: 'DEPENDENCY_REFUSED', localOnly: true, count: 2 });
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: { entity: 'expense_claim', id: 'c-r', dataset: 'expenses', version: null, updatedAt: 1, record: { id: 'c-r', periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [] } }, sync: refused } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c-r' });
    useApp.setState({ bootstrap: boot({ workflows: { ...demoBootstrap.workflows, expense_claim: MOCK_FIELD_WORKFLOWS.expense_claim } as never }) });
    render(<Claim />);
    expect(await screen.findByTestId('claim-submit-again', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('claim-title')).toBeTruthy(); // editable
    expect(screen.getByTestId('claim-save')).toBeTruthy();
  });

  it('P10 §3.3: claim custom fields render, are validated by the engine and go as customData (a cleared stored value as null)', async () => {
    const schema = { schemaVersion: 1, fields: [{ key: 'tripPurpose', type: 'text', labels: { en: 'Trip purpose' }, required: true }, { key: 'costCentre', type: 'text', labels: { en: 'Cost centre' } }] };
    jest.spyOn(actions, 'customFieldsFor').mockResolvedValue({ schema, version: 2 });
    jest.spyOn(actions, 'loadDraft').mockResolvedValue(null);
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: { entity: 'expense_claim', id: 'c-d', dataset: 'expenses', version: 1, updatedAt: 1, record: { id: 'c-d', status: MOCK_FIELD_WORKFLOWS.expense_claim.states[0]!.code, periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [], customData: { costCentre: 'SALES' } } }, sync: null } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c-d' });
    useApp.setState({ bootstrap: boot({ workflows: { ...demoBootstrap.workflows, expense_claim: MOCK_FIELD_WORKFLOWS.expense_claim } as never }) });
    const saveClaim = jest.spyOn(actions, 'saveExpenseDraft').mockResolvedValue('c-d');
    render(<Claim />);
    expect(await screen.findByTestId('claim-custom-section', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('claim-save')).toBeTruthy();
    expect(screen.getByTestId('claim-custom-costCentre').props.value).toBe('SALES');
    await act(async () => fireEvent.press(screen.getByTestId('claim-save')));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(i18n.t('expenses.customFix'));
    expect(saveClaim).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('claim-custom-tripPurpose'), 'Dealer meet');
    fireEvent.changeText(screen.getByTestId('claim-custom-costCentre'), '');
    await act(async () => fireEvent.press(screen.getByTestId('claim-save')));
    await waitFor(() => expect(saveClaim).toHaveBeenCalled());
    expect(saveClaim.mock.calls[0]![1].customData).toEqual({ tripPurpose: 'Dealer meet', costCentre: null });
  });

  it('review 2 #6: a restored draft compares with the copy it started from and carries its version (a web value is not erased)', async () => {
    const schema = { schemaVersion: 1, fields: [{ key: 'tripPurpose', type: 'text', labels: { en: 'Trip purpose' } }, { key: 'costCentre', type: 'text', labels: { en: 'Cost centre' } }] };
    jest.spyOn(actions, 'customFieldsFor').mockResolvedValue({ schema, version: 2 });
    // the draft was made from version 1 (no cost centre); the web then set one (version 2)
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values: { title: 'Pune', periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [], customData: { tripPurpose: 'Dealer meet' }, base: { version: 1, customData: {} } }, files: [], savedAt: 1, base: null });
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: { entity: 'expense_claim', id: 'c-w', dataset: 'expenses', version: 2, updatedAt: 1, record: { id: 'c-w', status: MOCK_FIELD_WORKFLOWS.expense_claim.states[0]!.code, periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [], customData: { costCentre: 'WEB' } } }, sync: null } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c-w' });
    useApp.setState({ bootstrap: boot({ workflows: { ...demoBootstrap.workflows, expense_claim: MOCK_FIELD_WORKFLOWS.expense_claim } as never }) });
    const saveClaim = jest.spyOn(actions, 'saveExpenseDraft').mockResolvedValue('c-w');
    render(<Claim />);
    expect(await screen.findByTestId('claim-custom-section', {}, { timeout: 4000 })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('claim-save')));
    await waitFor(() => expect(saveClaim).toHaveBeenCalled());
    expect(saveClaim.mock.calls[0]![1].customData).toEqual({ tripPurpose: 'Dealer meet' }); // no costCentre: null
    expect(saveClaim.mock.calls[0]![3]).toEqual({ baseVersion: 1 }); // the server sees the change as a conflict
  });

  it('review 2 #6: custom values typed while the fields cannot be shown are kept as a draft', async () => {
    const cf = jest.spyOn(actions, 'customFieldsFor').mockResolvedValue(null);
    useApp.setState({ online: false });
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values: { title: 'Pune', periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [], customData: { tripPurpose: 'Dealer meet' }, base: { version: 1, customData: {} } }, files: [], savedAt: 1, base: null });
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: { entity: 'expense_claim', id: 'c-u', dataset: 'expenses', version: 1, updatedAt: 1, record: { id: 'c-u', status: MOCK_FIELD_WORKFLOWS.expense_claim.states[0]!.code, periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [] } }, sync: null } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c-u' });
    useApp.setState({ bootstrap: boot({ workflows: { ...demoBootstrap.workflows, expense_claim: MOCK_FIELD_WORKFLOWS.expense_claim } as never }) });
    const saveClaim = jest.spyOn(actions, 'saveExpenseDraft').mockResolvedValue('c-u');
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined as never);
    const first = render(<Claim />);
    expect(await screen.findByTestId('claim-custom-unavailable', {}, { timeout: 4000 })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('claim-save')));
    await waitFor(() => expect(saveClaim).toHaveBeenCalled());
    expect(saveClaim.mock.calls[0]![1]).not.toHaveProperty('customData');
    expect(discard).not.toHaveBeenCalledWith('expense:claim:c-u');
    first.unmount();
    void cf;
  });

  it('review 2 #6: a save waits while the custom fields open', async () => {
    jest.spyOn(actions, 'customFieldsFor').mockImplementation(() => new Promise(() => undefined));
    jest.spyOn(actions, 'loadDraft').mockResolvedValue(null);
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: { entity: 'expense_claim', id: 'c-l', dataset: 'expenses', version: 1, updatedAt: 1, record: { id: 'c-l', status: MOCK_FIELD_WORKFLOWS.expense_claim.states[0]!.code, periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [] } }, sync: null } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c-l' });
    useApp.setState({ bootstrap: boot({ workflows: { ...demoBootstrap.workflows, expense_claim: MOCK_FIELD_WORKFLOWS.expense_claim } as never }) });
    const saveClaim = jest.spyOn(actions, 'saveExpenseDraft').mockResolvedValue('c-l');
    render(<Claim />);
    const saveBtn = await screen.findByTestId('claim-save', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(saveBtn));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(i18n.t('expenses.customLoading'));
    expect(saveClaim).not.toHaveBeenCalled();
  });

  it('P10 §3.3: a submitted claim shows its custom values read-only; offline without a copy says so', async () => {
    const schema = { schemaVersion: 1, fields: [{ key: 'tripPurpose', type: 'text', labels: { en: 'Trip purpose' } }] };
    const cf = jest.spyOn(actions, 'customFieldsFor').mockResolvedValue({ schema, version: 1 });
    jest.spyOn(actions, 'fieldRecordWithSync').mockResolvedValue({ row: { entity: 'expense_claim', id: 'c-s', dataset: 'expenses', version: 3, updatedAt: 1, record: { id: 'c-s', status: 'SUBMITTED', periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [], customData: { tripPurpose: 'Dealer meet' } } }, sync: null } as never);
    useLocalSearchParams.mockReturnValue({ id: 'c-s' });
    const first = render(<Claim />);
    expect(await screen.findByTestId('claim-custom-section', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText(/Dealer meet/)).toBeTruthy();
    expect(screen.queryByTestId('claim-save')).toBeNull();
    first.unmount();
    cf.mockResolvedValue(null);
    useApp.setState({ online: false });
    render(<Claim />);
    expect(await screen.findByTestId('claim-custom-unavailable', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('review M5: a leave request and its document are autosaved and restored', async () => {
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    const first = render(<LeaveNew />);
    fireEvent.changeText(await screen.findByTestId('leave-reason'), 'Family function');
    first.unmount();
    await waitFor(() => expect(save).toHaveBeenCalled());
    const [key, values] = save.mock.calls.at(-1)!;
    expect(key).toBe('leave:request:new');
    expect(values).toMatchObject({ reason: 'Family function' });
    jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values, files: [], savedAt: 1, base: null });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-draft-restored')).toBeTruthy();
    expect(screen.getByTestId('leave-reason').props.value).toBe('Family function');
  });
});

describe('PHASE11 13.L1: leave in the next leave year', () => {
  const PREVIEW = {
    days: 3, dayList: [], available: 3, afterApproval: -0.5, plannedVisits: 0, documentRequired: false, overlapping: null, expected: true,
    parts: [{ year: 2027, requested: 3.5, posted: -1, accrual: 1.5, carryForward: 2.5, available: 3 }],
  };
  const draft = (values: Record<string, unknown>) => jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values, files: [], savedAt: 1, base: null });
  beforeEach(() => act(async () => void (await i18n.changeLanguage('en'))));
  afterAll(() => act(async () => void (await i18n.changeLanguage('en'))));

  it.each(['en', 'hi', 'mr'])('%s: expected days in words with their parts, no minus anywhere', async (lang) => {
    await act(async () => void (await i18n.changeLanguage(lang)));
    jest.spyOn(actions, 'leavePreview').mockResolvedValue(PREVIEW as never);
    draft({ typeCode: 'CASUAL', from: '2027-01-04', to: '2027-01-06', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-expected', {}, { timeout: 4000 })).toBeTruthy();
    const part = screen.getByTestId('leave-preview-part-2027');
    const words = String(part.props.children);
    expect(words).toContain('2027');
    for (const n of ['1.5', '2.5', '3']) expect(words).toContain(n);
    // only what is read: the texts of the preview card
    const flat = (c: unknown): string => (typeof c === 'string' || typeof c === 'number' ? String(c) : Array.isArray(c) ? c.map(flat).join('') : '');
    const texts = screen.getByTestId('leave-preview').findAll((n) => (n.type as unknown) === 'Text').map((n) => flat(n.props.children));
    expect(texts.join(' ')).not.toMatch(/-\s?\d/);
    expect(screen.getByTestId('leave-preview-after')).toHaveTextContent(i18n.t('leave.short', { n: '0.5' }), { exact: false });
    expect(rawKeysOnScreen()).toEqual([]);
  });

  it('offline: the last known balance; a year that has not begun is counted when it is sent', async () => {
    useApp.setState({ online: false });
    draft({ typeCode: 'CASUAL', from: '2027-01-04', to: '2027-01-04', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-last-known', {}, { timeout: 4000 })).toHaveTextContent('Last known balance: 6 days (2026)');
    expect(screen.getByTestId('leave-preview-not-opened')).toHaveTextContent('2027 has not started yet', { exact: false });
  });

  it('offline after an online answer for the same days: that answer stays, marked', async () => {
    jest.spyOn(actions, 'leavePreview').mockResolvedValue(PREVIEW as never);
    draft({ typeCode: 'CASUAL', from: '2027-01-04', to: '2027-01-06', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-part-2027', {}, { timeout: 4000 })).toBeTruthy();
    act(() => useApp.setState({ online: false }));
    expect(await screen.findByTestId('leave-preview-last')).toBeTruthy();
    expect(screen.getByTestId('leave-preview-part-2027')).toBeTruthy();
  });

  it.each([
    ['en', 'Ask your admin to add the days for 2027.'],
    ['hi', 'अपने एडमिन से 2027 के दिन जोड़ने को कहिए।'],
    ['mr', '2027 चे दिवस जमा करण्यास तुमच्या ॲडमिनला सांगा.'],
  ])('%s: YEAR_NOT_OPENED asks for the admin; a balance below zero is never said with a minus', async (lang, sentence) => {
    await act(async () => void (await i18n.changeLanguage(lang)));
    const { describeError } = jest.requireActual('../core/api/errorText') as typeof import('../core/api/errorText');
    const notOpened = new ApiError('INSUFFICIENT_BALANCE', 'x', false, { available: 0, requested: 2, year: 2027, typeCode: 'CASUAL', reason: 'YEAR_NOT_OPENED' }, 409);
    const d = describeError(notOpened);
    expect(i18n.t(d.key, d.params)).toContain(sentence);
    const below = describeError(new ApiError('INSUFFICIENT_BALANCE', 'x', false, { available: -1.5, requested: 2, year: 2026 }, 409));
    expect(i18n.t(below.key, below.params)).not.toMatch(/-\s?\d/);
  });
});
