/**
 * PHASE10 §4 approvals extras: boxes `requested` / `decided`, comment / cancel / delegate (online, idempotent),
 * bulk approve / reject of one entity type (≤ 50, reason for reject), the delegations screen. Mock server behaviour,
 * app actions and screens (en / hi / mr).
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n, { formatDate } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, api, BULK_APPROVAL_MAX, bulkOperationId, engine, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { createMockApprovals } from '../core/api/mockApprovals';
import { parseApprovalDetail, summaryOf, type ApprovalDetail } from '../core/approvals';
import { teamLiveSchema } from '../core/team/reads';
import type { Bootstrap } from '../core/api/contracts';
import { ApiError } from '../core/api/types';
import ApprovalsInbox from '../app/(app)/approvals/index';
import ApprovalDetailScreen from '../app/(app)/approvals/[id]';
import Delegations from '../app/(app)/approvals/delegations';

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
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));
const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const LANGS = ['en', 'hi', 'mr'] as const;
const BASE = ['approval.inbox.view', 'approval.request.act'];
const ALL = [...BASE, 'approval.request.bulk_act', 'approval.delegation.manage'];
const perms = (p: string[]): Bootstrap => ({ ...demoBootstrap, modules: [...demoBootstrap.modules, 'approvals'], permissions: p } as Bootstrap);
const KEY = '00000000-0000-4000-8000-000000000001';

function memoryKv() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
function server(id = 'u-2') {
  let user = { id, permissions: BASE };
  const s = createMockApprovals({ kv: memoryKv(), now: () => Date.parse('2026-12-16T09:00:00Z'), user: async () => user, modules: async () => ['approvals'] });
  return { s, as: (u: string) => (user = { id: u, permissions: BASE }) };
}
const op = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('mock server: boxes and other actions', () => {
  it('requested = my own requests (any status), decided = the ones I decided', async () => {
    const { s } = server();
    expect((await s.inbox({ box: 'requested' })).items.map((i) => i.id)).toEqual(['apr-1005']);
    expect((await s.inbox({ box: 'decided' })).items).toEqual([]);
    await s.act('apr-1002', { action: 'APPROVE', operationId: op(1), version: 1 });
    expect((await s.inbox({ box: 'decided' })).items.map((i) => i.id)).toEqual(['apr-1002']);
    // Waiting box (status PENDING) no longer lists it.
    expect((await s.inbox({ box: 'mine', status: 'PENDING' })).items.map((i) => i.id)).not.toContain('apr-1002');
  });

  it('COMMENT: participant, reason required, no state change, replayed by operationId', async () => {
    const { s } = server();
    await expect(s.act('apr-1002', { action: 'COMMENT', operationId: op(2), version: 1 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const r = await s.act('apr-1002', { action: 'COMMENT', operationId: op(2), version: 1, comment: 'Need the quote' });
    expect(r.status).toBe('PENDING');
    expect(r.version).toBe(1);
    expect((await s.act('apr-1002', { action: 'COMMENT', operationId: op(2), version: 1, comment: 'Need the quote' })).replayed).toBe(true);
    const d = await s.request('apr-1002');
    expect(d.history.map((h) => h.action).sort()).toEqual(['COMMENT', 'SUBMIT']);
  });

  it('CANCEL: requester only; the request ends CANCELLED', async () => {
    const { s, as } = server();
    await expect(s.act('apr-1002', { action: 'CANCEL', operationId: op(3), version: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'NOT_REQUESTER' } });
    const r = await s.act('apr-1005', { action: 'CANCEL', operationId: op(4), version: 1 });
    expect(r.status).toBe('CANCELLED');
    as('u-3');
    await expect(s.act('apr-1005', { action: 'APPROVE', operationId: op(5), version: 2 })).rejects.toMatchObject({ details: { reason: 'ALREADY_DECIDED' } });
  });

  it('DELEGATE: pending approver hands the step to a person (reason + person required); never the requester', async () => {
    const { s, as } = server();
    await expect(s.act('apr-1002', { action: 'DELEGATE', operationId: op(6), version: 1, comment: 'Away' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(s.act('apr-1002', { action: 'DELEGATE', operationId: op(7), version: 1, comment: 'Away', delegateToUserId: 'u-1' })).rejects.toMatchObject({ details: { reason: 'SELF_APPROVAL_FORBIDDEN' } });
    const r = await s.act('apr-1002', { action: 'DELEGATE', operationId: op(8), version: 1, comment: 'Away', delegateToUserId: 'u-5' });
    expect(r.version).toBe(2);
    expect((await s.inbox({ box: 'mine', status: 'PENDING' })).items.map((i) => i.id)).not.toContain('apr-1002');
    as('u-5');
    expect((await s.inbox({ box: 'delegated', status: 'PENDING' })).items.map((i) => i.id)).toContain('apr-1002');
  });
});

describe('app actions', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    useApp.setState({ session: 'signedIn', online: true, bootstrap: perms(ALL) });
  });
  it('bulkOperationId: stable per (key, row), distinct across rows, UUID-shaped', () => {
    const ids = [0, 1, 2].map((i) => bulkOperationId(KEY, i));
    expect(new Set(ids).size).toBe(3);
    expect(bulkOperationId(KEY, 1)).toBe(ids[1]);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it.each([
    ['empty', [], 'APPROVE', '', 'VALIDATION_FAILED'],
    ['two kinds', [{ id: 'a', version: 1, entityKey: 'asset' }, { id: 'b', version: 1, entityKey: 'plan' }], 'APPROVE', '', 'VALIDATION_FAILED'],
    ['reject without reason', [{ id: 'a', version: 1, entityKey: 'asset' }], 'REJECT', ' ', 'VALIDATION_FAILED'],
    ['too many', Array.from({ length: BULK_APPROVAL_MAX + 1 }, (_, i) => ({ id: `a${i}`, version: 1, entityKey: 'asset' })), 'APPROVE', '', 'VALIDATION_FAILED'],
  ] as const)('bulkDecide refuses %s before sending', async (_n, rows, action, comment, code) => {
    const send = jest.spyOn(api, 'approvalsBulk');
    await expect(actions.bulkDecide([...rows], action, comment, KEY)).rejects.toMatchObject({ code });
    expect(send).not.toHaveBeenCalled();
  });

  it('bulkDecide: without the bulk permission → FORBIDDEN; offline → NETWORK_ERROR; online → one row id per request', async () => {
    const rows = [{ id: 'a', version: 2, entityKey: 'asset' }, { id: 'b', version: 1, entityKey: 'asset' }];
    useApp.setState({ bootstrap: perms(BASE) });
    await expect(actions.bulkDecide(rows, 'APPROVE', '', KEY)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    useApp.setState({ bootstrap: perms(ALL), online: false });
    await expect(actions.bulkDecide(rows, 'APPROVE', '', KEY)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    useApp.setState({ online: true });
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    const send = jest.spyOn(api, 'approvalsBulk').mockResolvedValue({ results: [] });
    await actions.bulkDecide(rows, 'REJECT', ' too costly ', KEY);
    expect(send).toHaveBeenCalledWith({ action: 'REJECT', comment: 'too costly', items: [{ requestId: 'a', version: 2, operationId: bulkOperationId(KEY, 0) }, { requestId: 'b', version: 1, operationId: bulkOperationId(KEY, 1) }] }, KEY);
  });

  it('approvalOtherAction: offline refused; comment / delegate need a reason; sends the attempt key as operationId', async () => {
    const send = jest.spyOn(api, 'approvalAction').mockResolvedValue({ requestId: 'r', action: 'DELEGATE', status: 'PENDING', stepIndex: 0, replayed: false, version: 2 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: null });
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    useApp.setState({ online: false });
    await expect(actions.approvalOtherAction({ id: 'r', version: 1 }, 'CANCEL', { comment: '' }, KEY)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    useApp.setState({ online: true });
    await expect(actions.approvalOtherAction({ id: 'r', version: 1 }, 'COMMENT', { comment: ' ' }, KEY)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(actions.approvalOtherAction({ id: 'r', version: 1 }, 'DELEGATE', { comment: 'away' }, KEY)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await actions.approvalOtherAction({ id: 'r', version: 1 }, 'DELEGATE', { comment: 'away', delegateToUserId: 'u-5' }, KEY);
    expect(send).toHaveBeenCalledWith('r', { action: 'DELEGATE', operationId: KEY, version: 1, comment: 'away', delegateToUserId: 'u-5' });
  });
});

// ---------------------------------------------------------------------------------------------------- screens
const CAN = { approve: true, reject: true, return: true, delegate: true, comment: true, cancel: false };
const detail: ApprovalDetail = parseApprovalDetail({
  id: 'apr-1', title: 'Laptop for Rahul', entityKey: 'asset', recordId: 'rec-1', action: 'submit', fromState: 'DRAFT', toState: 'APPROVED', status: 'PENDING',
  requester: { id: 'u-1', name: 'Rahul Patil' }, ruleKey: 'asset_purchase', step: { index: 0, count: 1, mode: 'ANY', dueAt: null, overdue: false },
  mine: { via: 'ROUTE', delegatedFrom: null }, version: 3, createdAt: '2026-12-14T09:00:00Z', updatedAt: '2026-12-14T09:00:00Z',
  ruleVersion: 1, comment: null, decidedAt: null, record: null, form: null, workflow: { key: null, version: null },
  steps: [], history: [], can: CAN,
});
const summary = summaryOf(detail);
const LIVE = teamLiveSchema.parse({
  generatedAt: new Date().toISOString(), root: { id: 'u-2', name: 'Sneha' }, total: 2, page: 1, pageSize: 200,
  people: [
    { userId: 'u-1', name: 'Rahul Patil', employeeCode: 'EMP-0001', levelName: 'FE', depth: 0, directReports: 0, attendance: null, tracking: null, visits: null, tasks: null, exceptions: null, flags: [] },
    { userId: 'u-5', name: 'Amit Kulkarni', employeeCode: 'EMP-0003', levelName: 'FE', depth: 0, directReports: 0, attendance: null, tracking: null, visits: null, tasks: null, exceptions: null, flags: [] },
  ],
});
const cached = <T,>(data: T) => ({ cached: { data, fetchedAt: Date.now() } });
async function setLang(lng: string) {
  await act(async () => {
    await i18n.changeLanguage(lng);
  });
}
const T = { timeout: 4000 };

beforeAll(() => warmUpReactNative(), 30_000);

describe('screens', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    await setLang('en');
    useLocalSearchParams.mockReturnValue({ id: 'apr-1' });
    useApp.setState({ session: 'signedIn', online: true, bootstrap: perms(ALL), counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 } });
    jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail });
    jest.spyOn(actions, 'legacyApprovalNotes').mockResolvedValue([]);
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(actions, 'teamLive').mockResolvedValue(cached(LIVE) as never);
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([
      { ...summary, box: 'mine' },
      { ...summary, id: 'apr-2', box: 'mine' },
      { ...summary, id: 'apr-3', entityKey: 'plan', box: 'mine' },
    ]);
  });

  it.each(LANGS)('requested / decided boxes (%s): read from the server, "as of", empty text', async (lng) => {
    await setLang(lng);
    const box = jest.spyOn(actions, 'approvalsBox').mockImplementation(async (b) => cached(b === 'requested' ? [{ ...summary, id: 'apr-9', status: 'CANCELLED' }] : []) as never);
    render(<ApprovalsInbox />);
    await screen.findByTestId('approval-apr-1', {}, T);
    fireEvent.press(screen.getByTestId('approvals-box-requested'));
    expect(await screen.findByTestId('approval-apr-9', {}, T)).toHaveTextContent(new RegExp(i18n.t('approvals.status.CANCELLED')));
    expect(box).toHaveBeenCalledWith('requested');
    fireEvent.press(screen.getByTestId('approvals-box-decided'));
    expect(await screen.findByText(i18n.t('approvals.empty.decided'), {}, T)).toBeTruthy();
  });

  it('simulator round 3: a week plan reads as its week; a claim number shows once', async () => {
    await setLang('en');
    const noFacts = { leaveTypeCode: null, from: null, to: null, date: null, days: null, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null, number: null };
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([
      { ...summary, id: 'apr-w', entityKey: 'plan', title: 'Rahul Patil · 2027-W04', facts: noFacts, box: 'mine' },
      { ...summary, id: 'apr-c', entityKey: 'expense_claim', title: 'Rahul Patil · CLM-2026-00008', facts: { ...noFacts, number: 'CLM-2026-00008', from: '2026-12-01', to: '2026-12-31' }, box: 'mine' },
    ]);
    render(<ApprovalsInbox />);
    const week = await screen.findByTestId('approval-apr-w', {}, T);
    expect(week).toHaveTextContent(new RegExp(`Rahul Patil · week of ${formatDate('2027-01-25', 'en').replace(/\//g, '\\/')}`));
    expect(week).not.toHaveTextContent(/2027-W04/);
    const claim = screen.getByTestId('approval-apr-c');
    expect(claim).toHaveTextContent(/CLM-2026-00008/);
    expect(claim).not.toHaveTextContent(/CLM-2026-00008.*CLM-2026-00008/);
    expect(screen.getByTestId('approval-apr-c-facts')).not.toHaveTextContent(/CLM/);
  });

  it('requested box offline with nothing stored → offline empty', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'approvalsBox').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    render(<ApprovalsInbox />);
    await screen.findByTestId('approval-apr-1', {}, T);
    fireEvent.press(screen.getByTestId('approvals-box-requested'));
    expect(await screen.findByText(i18n.t('approvals.offlineEmpty'), {}, T)).toBeTruthy();
  });

  it('bulk: select rows of one kind only, approve sends them; result shown', async () => {
    const bulk = jest.spyOn(actions, 'bulkDecide').mockResolvedValue({ results: [{ requestId: 'apr-1', ok: true, status: 'APPROVED', error: null }, { requestId: 'apr-2', ok: false, status: null, error: { code: 'CONFLICT', reason: 'ALREADY_DECIDED', message: '' } }] });
    render(<ApprovalsInbox />);
    fireEvent.press(await screen.findByTestId('approvals-select', {}, T));
    fireEvent.press(screen.getByTestId('approval-apr-1'));
    expect(screen.getByTestId('approval-apr-1-selected')).toBeTruthy();
    fireEvent.press(screen.getByTestId('approval-apr-3')); // another kind: not selectable
    expect(screen.queryByTestId('approval-apr-3-selected')).toBeNull();
    fireEvent.press(screen.getByTestId('approval-apr-2'));
    expect(router.push).not.toHaveBeenCalled();
    // sim run 2 L3: one tap asks first, with the count; nothing is sent until confirmed
    const { Alert } = jest.requireActual('react-native') as typeof import('react-native');
    const ask = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await act(async () => fireEvent.press(screen.getByTestId('approvals-bulk-approve')));
    expect(bulk).not.toHaveBeenCalled();
    expect(ask.mock.calls[0]![0]).toBe(i18n.t('approvals.bulk.confirmTitle', { count: 2 }));
    await act(async () => ask.mock.calls[0]![2]![1]!.onPress!());
    ask.mockRestore();
    expect(bulk.mock.calls[0]![0].map((r) => r.id)).toEqual(['apr-1', 'apr-2']);
    expect(bulk.mock.calls[0]![1]).toBe('APPROVE');
    expect(await screen.findByTestId('approvals-bulk-result', {}, T)).toHaveTextContent(i18n.t('approvals.bulk.result', { ok: 1, failed: 1 }));
  });

  it('bulk reject needs a reason (sheet); without the bulk permission no Select', async () => {
    const bulk = jest.spyOn(actions, 'bulkDecide').mockResolvedValue({ results: [] });
    const { unmount } = render(<ApprovalsInbox />);
    fireEvent.press(await screen.findByTestId('approvals-select', {}, T));
    fireEvent.press(screen.getByTestId('approval-apr-1'));
    fireEvent.press(screen.getByTestId('approvals-bulk-reject'));
    fireEvent.press(await screen.findByTestId('approvals-reject-send', {}, T));
    expect(screen.getByText(i18n.t('approvals.reasonRequired'))).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('approvals-reject-reason'), 'Over budget');
    await act(async () => fireEvent.press(screen.getByTestId('approvals-reject-send')));
    expect(bulk).toHaveBeenCalledWith([expect.objectContaining({ id: 'apr-1' })], 'REJECT', 'Over budget', expect.any(String));
    unmount();
    useApp.setState({ bootstrap: perms(BASE) });
    render(<ApprovalsInbox />);
    await screen.findByTestId('approval-apr-1', {}, T);
    expect(screen.queryByTestId('approvals-select')).toBeNull();
    expect(screen.queryByTestId('approvals-delegations')).toBeNull();
  });

  it('bulk offline: buttons disabled', async () => {
    render(<ApprovalsInbox />);
    fireEvent.press(await screen.findByTestId('approvals-select', {}, T));
    fireEvent.press(screen.getByTestId('approval-apr-1'));
    act(() => useApp.setState({ online: false }));
    expect(screen.getByTestId('approvals-bulk-approve')).toBeDisabled();
  });

  it.each(LANGS)('detail (%s): comment needs a reason, then sends; done note', async (lng) => {
    await setLang(lng);
    const other = jest.spyOn(actions, 'approvalOtherAction').mockResolvedValue({ requestId: 'apr-1', action: 'COMMENT', status: 'PENDING', stepIndex: 0, replayed: false, version: 3 });
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-comment', {}, T));
    expect(screen.queryByTestId('approval-cancel-request')).toBeNull();
    fireEvent.press(await screen.findByTestId('approval-other-send', {}, T));
    expect(other).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('approval-other-comment'), 'Need the quote');
    await act(async () => fireEvent.press(screen.getByTestId('approval-other-send')));
    expect(other).toHaveBeenCalledWith(expect.objectContaining({ id: 'apr-1', version: 3 }), 'COMMENT', { comment: 'Need the quote' }, expect.any(String));
    expect(await screen.findByTestId('approval-other-done', {}, T)).toHaveTextContent(i18n.t('approvals.other.done.COMMENT'));
  });

  it('detail: delegate picks a person (requester excluded) and shows a refusal', async () => {
    const other = jest.spyOn(actions, 'approvalOtherAction').mockRejectedValue(new ApiError('FORBIDDEN', 'x', false, { reason: 'NOT_APPROVER' }, 403));
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-delegate', {}, T));
    fireEvent.changeText(await screen.findByTestId('approval-other-comment', {}, T), 'On leave');
    fireEvent.press(screen.getByTestId('approval-other-send'));
    expect(screen.getByTestId('approval-other-person-error')).toBeTruthy();
    fireEvent.press(screen.getByTestId('approval-other-person'));
    const amit = await screen.findByTestId('approval-other-people-u-5', {}, T);
    expect(screen.queryByTestId('approval-other-people-u-1')).toBeNull();
    fireEvent.press(amit);
    await act(async () => fireEvent.press(screen.getByTestId('approval-other-send')));
    expect(other).toHaveBeenCalledWith(expect.anything(), 'DELEGATE', { comment: 'On leave', delegateToUserId: 'u-5' }, expect.any(String));
    expect(await screen.findByTestId('approval-other-error', {}, T)).toBeTruthy();
  });

  it('detail: my own request offers Cancel; offline the buttons are disabled', async () => {
    const own = parseApprovalDetail({ ...detail, can: { ...CAN, approve: false, reject: false, return: false, delegate: false, cancel: true } });
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: summaryOf(own), detail: own, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: own });
    const other = jest.spyOn(actions, 'approvalOtherAction').mockResolvedValue({ requestId: 'apr-1', action: 'CANCEL', status: 'CANCELLED', stepIndex: 0, replayed: false, version: 4 });
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-cancel-request', {}, T));
    await act(async () => fireEvent.press(await screen.findByTestId('approval-other-send', {}, T)));
    expect(other).toHaveBeenCalledWith(expect.anything(), 'CANCEL', { comment: '' }, expect.any(String));
    act(() => useApp.setState({ online: false }));
    expect(screen.getByTestId('approval-cancel-request')).toBeDisabled();
  });
});

describe('delegations screen', () => {
  const D = [{ id: 'd1', from: { id: 'u-2', name: 'Sneha' }, to: { id: 'u-5', name: 'Amit Kulkarni' }, startsOn: '2026-12-20', endsOn: '2026-12-24', entityKeys: [], reason: 'Holiday', status: 'SCHEDULED' }];
  beforeEach(async () => {
    jest.restoreAllMocks();
    await setLang('en');
    useApp.setState({ session: 'signedIn', online: true, bootstrap: perms(ALL) });
    jest.spyOn(actions, 'teamLive').mockResolvedValue(cached(LIVE) as never);
  });

  it.each(LANGS)('lists mine (%s) and validates before saving', async (lng) => {
    await setLang(lng);
    jest.spyOn(actions, 'approvalDelegations').mockResolvedValue(cached(D) as never);
    const create = jest.spyOn(actions, 'createDelegation').mockResolvedValue(D[0]! as never);
    render(<Delegations />);
    expect(await screen.findByTestId('delegation-d1', {}, T)).toHaveTextContent(new RegExp(i18n.t('approvals.delegations.status.SCHEDULED')));
    fireEvent.press(screen.getByTestId('delegations-save'));
    expect(screen.getByTestId('delegations-person-error')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('delegations-person'));
    fireEvent.press(await screen.findByTestId('delegations-people-u-5', {}, T));
    fireEvent.changeText(screen.getByTestId('delegations-reason'), 'Holiday');
    await act(async () => fireEvent.press(screen.getByTestId('delegations-save')));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ toUserId: 'u-5', entityKeys: [], reason: 'Holiday' }), expect.any(String));
    expect(await screen.findByTestId('delegations-saved', {}, T)).toBeTruthy();
  });

  it('empty, error and offline states; permission denied without the key', async () => {
    jest.spyOn(actions, 'approvalDelegations').mockResolvedValue(cached([]) as never);
    const a = render(<Delegations />);
    expect(await screen.findByText(i18n.t('approvals.delegations.empty'), {}, T)).toBeTruthy();
    a.unmount();
    jest.spyOn(actions, 'approvalDelegations').mockResolvedValue({ cached: null, error: new ApiError('INTERNAL_ERROR', 'x', false) } as never);
    const b = render(<Delegations />);
    expect(await screen.findByTestId('error-state', {}, T)).toBeTruthy();
    b.unmount();
    useApp.setState({ online: false });
    jest.spyOn(actions, 'approvalDelegations').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    const c = render(<Delegations />);
    expect(await screen.findByTestId('delegations-offline', {}, T)).toBeTruthy();
    expect(screen.getByTestId('delegations-save')).toBeDisabled();
    c.unmount();
    useApp.setState({ online: true, bootstrap: perms(BASE) });
    render(<Delegations />);
    expect(screen.queryByTestId('delegations-screen')).toBeNull();
  });
});
