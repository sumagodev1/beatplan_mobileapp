/**
 * Review of 86b1d3c (A2, SHOULD 4/5): a leave request over two leave years — the server checks each year on its own;
 * offline, every year the request touches is said, a balance below zero reads "N days short", and requests still on
 * this phone are taken off. Reviewer's Q1 / Q2 plus the phone's own cases.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, repos, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { FieldOpError } from '../core/fieldwork/ops';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import type { Bootstrap, WorkflowDef } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import type { FieldRecordRow } from '../core/fieldwork/records';
import type { LocalSyncInfo } from '../core/fieldwork/views';
import LeaveNew from '../app/(app)/leave/new';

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

describe('leave over two leave years', () => {
  const draft = (values: Record<string, unknown>) => jest.spyOn(actions, 'loadDraft').mockResolvedValue({ values, files: [], savedAt: 1, base: null });
  beforeEach(() => act(async () => void (await i18n.changeLanguage('en'))));
  it('Q1 two leave years: the second is short, the sum is not -> a warning', async () => {
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 5, dayList: [], available: 8, afterApproval: 3, plannedVisits: 0, documentRequired: false, overlapping: null, expected: true,
      parts: [{ year: 2026, requested: 2, posted: 7, accrual: 0, carryForward: 0, available: 7 }, { year: 2027, requested: 3, posted: 0, accrual: 1, carryForward: 0, available: 1 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2026-12-30', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-part-2027', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('leave-preview-insufficient')).toBeTruthy();
  });
  it('Q2 offline over two leave years: the next year is mentioned', async () => {
    useApp.setState({ online: false });
    draft({ typeCode: 'CASUAL', from: '2026-12-30', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-last-known', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('leave-preview-not-opened')).toBeTruthy();
  });
  it('refused while saving → named beside the button: the field, or the answer as it is', async () => {
    const send = jest.spyOn(actions, 'requestLeave').mockRejectedValue(new FieldOpError('fromDate', 'INVALID'));
    draft({ typeCode: 'CASUAL', from: '2027-01-04', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    await screen.findByTestId('leave-draft-restored');
    const press = () => act(async () => void fireEvent.press(screen.getByTestId('leave-submit')));
    const line = () => screen.getByTestId(/-first-error$/);
    await press();
    expect(send).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(line()).toHaveTextContent(i18n.t('forms.firstError', { field: i18n.t('leave.from') })));
    expect(screen.getByTestId('leave-err-from')).toBeTruthy();
    send.mockRejectedValue(new ApiError('FORBIDDEN', 'x', false));
    await press();
    const said = screen.getByTestId('leave-err-form').props.children as string;
    await waitFor(() => expect(line()).toHaveTextContent(said));
  });
  it('enough in each year: no warning; the requested days per year are said', async () => {
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 5, dayList: [], available: 8, afterApproval: 3, plannedVisits: 0, documentRequired: false, overlapping: null, expected: true,
      parts: [{ year: 2026, requested: 2, posted: 7, accrual: 0, carryForward: 0, available: 7 }, { year: 2027, requested: 3, posted: 0, accrual: 3, carryForward: 0, available: 3 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2026-12-30', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-part-2027', {}, { timeout: 4000 })).toHaveTextContent('3 asked', { exact: false });
    expect(screen.queryByTestId('leave-preview-insufficient')).toBeNull();
  });
  it('the short year is named and its shortage said without a minus', async () => {
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 5, dayList: [], available: 8, afterApproval: 3, plannedVisits: 0, documentRequired: false, overlapping: null, expected: true,
      parts: [{ year: 2026, requested: 2, posted: 7, accrual: 0, carryForward: 0, available: 7 }, { year: 2027, requested: 3, posted: 0, accrual: 1, carryForward: 0, available: 1 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2026-12-30', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-insufficient', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('leave.insufficientYear', { years: '2027' }));
    expect(screen.getByTestId('leave-preview-part-2027')).toHaveTextContent('2 short', { exact: false });
    expect(screen.getByTestId('leave-preview')).not.toHaveTextContent(/-\s?\d/);
  });
  it('a type that allows a negative balance: no warning', async () => {
    jest.spyOn(actions, 'myLeave').mockResolvedValue(cached({ ...LEAVE, types: [{ ...LEAVE.types[0]!, allowNegative: true }] }) as never);
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 5, dayList: [], available: 8, afterApproval: -1, plannedVisits: 0, documentRequired: false, overlapping: null, expected: true,
      parts: [{ year: 2027, requested: 3, posted: 0, accrual: 1, carryForward: 0, available: 1 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2027-01-03', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-part-2027', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('leave-preview-insufficient')).toBeNull();
  });
  it('offline: a balance below zero reads "N days short"; a request still on this phone is taken off', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'myLeave').mockResolvedValue(cached({ ...LEAVE, balances: [{ ...LEAVE.balances[0]!, available: 1 }] }) as never);
    jest.spyOn(actions, 'fieldRecordsWithSync').mockImplementation(async (entity: string) =>
      entity === 'leave_request' ? [{ row: row('leave_request', { id: 'q1', typeCode: 'CASUAL', fromDate: '2026-12-28', toDate: '2026-12-30', status: '', version: 0 }), sync: sync({ localOnly: true }) }] : []);
    draft({ typeCode: 'CASUAL', from: '2026-12-31', to: '2026-12-31', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-queued-2026', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('leave.queuedTakenOff', { n: '3' }));
    expect(screen.getByTestId('leave-preview-last-known')).toHaveTextContent(i18n.t('leave.lastKnownShort', { n: '2', year: 2026 }));
  });
  // Review of dc7fe09 (reviewer's R3–R5)
  it('R3 a type that may go below zero: the year is not called short', async () => {
    jest.spyOn(actions, 'myLeave').mockResolvedValue(cached({ ...LEAVE, types: [{ ...LEAVE.types[0]!, allowNegative: true }] }) as never);
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 3, dayList: [], available: 1, afterApproval: -2, plannedVisits: 0, documentRequired: false, overlapping: null, expected: true,
      parts: [{ year: 2027, requested: 3, posted: 0, accrual: 1, carryForward: 0, available: 1 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2027-01-03', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    const el = await screen.findByTestId('leave-preview-part-2027', {}, { timeout: 4000 });
    expect(screen.queryByTestId('leave-preview-insufficient')).toBeNull();
    expect(el).not.toHaveTextContent('short', { exact: false });
  });
  const queuedLeave = (over: object, o: object = {}) => jest.spyOn(actions, 'fieldRecordsWithSync').mockImplementation(async (entity: string) =>
      entity === 'leave_request' ? [{ row: row('leave_request', { id: 'q1', typeCode: 'CASUAL', fromDate: '2026-12-28', toDate: '2026-12-30', status: '', version: 0, ...over }), sync: sync({ localOnly: true, ...o }) }] : []);
  it('R4 a request the server refused is not taken off', async () => {
    useApp.setState({ online: false });
    queuedLeave({}, { status: 'FAILED', lastErrorCode: 'INSUFFICIENT_BALANCE' });
    draft({ typeCode: 'CASUAL', from: '2026-12-31', to: '2026-12-31', reason: 'Trip' });
    render(<LeaveNew />);
    await screen.findByTestId('leave-preview-last-known', {}, { timeout: 4000 });
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
    expect(screen.queryByTestId('leave-preview-queued-2026')).toBeNull();
  });
  it('R5 a waiting request over two years takes off only its days in 2026', async () => {
    useApp.setState({ online: false });
    queuedLeave({ fromDate: '2026-12-31', toDate: '2027-01-04' });
    draft({ typeCode: 'CASUAL', from: '2026-12-29', to: '2026-12-29', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-queued-2026', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('leave.queuedTakenOff', { n: '1' }));
  });
  // 82ebd02: parts come whenever a request has days in two leave years — also without `expected` (all posted)
  it('two leave years, all posted (no expected): each year said, no warning when both have enough', async () => {
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 5, dayList: [], available: 9, afterApproval: 7, plannedVisits: 0, documentRequired: false, overlapping: null,
      parts: [{ year: 2026, requested: 2, posted: 9, accrual: 0, carryForward: 0, available: 9 }, { year: 2027, requested: 3, posted: 4, accrual: 0, carryForward: 0, available: 4 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2026-12-30', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-part-2027', {}, { timeout: 4000 })).toHaveTextContent('2027: 4 available; 3 asked', { exact: false });
    expect(screen.getByTestId('leave-preview-part-2026')).toBeTruthy();
    expect(screen.queryByTestId('leave-preview-insufficient')).toBeNull();
    expect(screen.queryByTestId('leave-preview-expected')).toBeNull();
  });
  it('two leave years, all posted, the second short: named', async () => {
    jest.spyOn(actions, 'leavePreview').mockResolvedValue({ days: 5, dayList: [], available: 9, afterApproval: 7, plannedVisits: 0, documentRequired: false, overlapping: null,
      parts: [{ year: 2026, requested: 2, posted: 9, accrual: 0, carryForward: 0, available: 9 }, { year: 2027, requested: 3, posted: 1, accrual: 0, carryForward: 0, available: 1 }] } as never);
    draft({ typeCode: 'CASUAL', from: '2026-12-30', to: '2027-01-05', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-insufficient', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('leave.insufficientYear', { years: '2027' }));
  });
  it('offline with a leave year from April: the year is said as 2026–27', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'myLeave').mockResolvedValue(cached({ ...LEAVE, policy: { ...LEAVE.policy, yearStartMonth: 4 }, balances: [{ ...LEAVE.balances[0]!, yearStartMonth: 4 }] }) as never);
    draft({ typeCode: 'CASUAL', from: '2026-12-31', to: '2026-12-31', reason: 'Trip' });
    render(<LeaveNew />);
    expect(await screen.findByTestId('leave-preview-last-known', {}, { timeout: 4000 })).toHaveTextContent('(2026–27)', { exact: false });
  });
});
