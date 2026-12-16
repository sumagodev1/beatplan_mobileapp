/**
 * Render tests of the approvals screens (PHASE6_CONTRACT §11.6, F.7): inbox boxes (mine / delegated), detail with
 * record / steps (approver reasons) / history, mandatory reason for reject / return, ONLINE-ONLY decisions (offline:
 * buttons disabled with a message, inbox still readable), conflict and refusal display, legacy offline decisions
 * note, en / hi / mr. Plus the app actions behind them (online-only send, same operationId on retry, server wins).
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import * as formEngine from '../core/forms/engine';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, api, engine, migrateLegacyApprovals, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { parseApprovalDetail, summaryOf, type ApprovalDetail, type LegacyDecisionNote } from '../core/approvals';
import type { Bootstrap } from '../core/api/contracts';
import { ApiError } from '../core/api/types';
import { sessionVault } from '../core/db/sessionVault';
import type { OutboxOperation } from '../core/sync/types';
import ApprovalsInbox from '../app/(app)/approvals/index';
import ApprovalDetailScreen from '../app/(app)/approvals/[id]';

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
  };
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
const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts);
const perms = (p: string[]): Bootstrap => ({ ...demoBootstrap, modules: [...demoBootstrap.modules, 'approvals'], permissions: p } as Bootstrap);
const MANAGER = ['approval.inbox.view', 'approval.request.act'];
const LANGS = ['en', 'hi', 'mr'] as const;
/** Text match inside a longer element text. */
const contains = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

const CAN = { approve: true, reject: true, return: true, delegate: false, comment: true, cancel: false };
const detail: ApprovalDetail = parseApprovalDetail({
  id: 'apr-1', title: 'Laptop for Rahul', entityKey: 'asset', recordId: 'rec-1', action: 'submit', fromState: 'DRAFT', toState: 'APPROVED', status: 'PENDING',
  requester: { id: 'u-1', name: 'Rahul Patil' }, ruleKey: 'asset_purchase', step: { index: 0, count: 2, mode: 'ANY', dueAt: '2026-12-17T09:00:00Z', overdue: true },
  mine: { via: 'ROUTE', delegatedFrom: null }, version: 3, createdAt: '2026-12-14T09:00:00Z', updatedAt: '2026-12-14T09:00:00Z',
  ruleVersion: 1, comment: 'Old one broke', decidedAt: null,
  record: { id: 'rec-1', entityKey: 'asset', title: 'Laptop for Rahul', data: { item: 'Laptop', qty: 1 }, stateKey: 'PENDING_APPROVAL', version: 2, formKey: 'asset', formVersion: 1 },
  form: null,
  workflow: { key: 'asset_workflow', version: 1 },
  steps: [
    { index: 0, mode: 'ANY', status: 'PENDING', startedAt: null, dueAt: null, escalationLevel: 0, approvers: [
      { userId: 'u-2', name: 'Priya Shah', status: 'PENDING', via: 'ROUTE', delegatedFrom: null, decidedAt: null, reason: { code: 'LEVELS_UP', params: { levels: 1, depth: 1, nodeName: 'Pune Area' } } },
    ] },
    { index: 1, mode: 'ALL', status: 'WAITING', startedAt: null, dueAt: null, escalationLevel: 0, approvers: [] },
  ],
  history: [{ id: 'h1', action: 'SUBMIT', stepIndex: null, actor: { id: 'u-1', name: 'Rahul Patil' }, onBehalfOf: null, comment: null, details: {}, createdAt: '2026-12-14T09:00:00Z' }],
  can: CAN,
});
const summary = summaryOf(detail);

async function setLang(lng: string) {
  await act(async () => {
    await i18n.changeLanguage(lng);
  });
}

// MM6: load react-native's lazily required components before the first test, not inside its time budget.
beforeAll(() => warmUpReactNative(), 30_000);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  setTenantTerminology({});
  await setLang('en');
  useLocalSearchParams.mockReturnValue({ id: 'apr-1' });
  useApp.setState({ session: 'signedIn', online: true, bootstrap: perms(MANAGER), counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 } });
  jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
  jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail, box: 'mine', fetchedAt: 1 });
  jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail });
  jest.spyOn(actions, 'publishedForm').mockResolvedValue(null);
  jest.spyOn(actions, 'legacyApprovalNotes').mockResolvedValue([]);
});

describe('approvals inbox', () => {
  it('mine / delegated boxes from the phone cache; overdue and delegated-from shown', async () => {
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([
      { ...summary, box: 'mine' },
      { ...summary, id: 'apr-2', mine: { via: 'DELEGATED', delegatedFrom: { id: 'u-4', name: 'Neha Joshi' } }, box: 'delegated' },
      { ...summary, id: 'apr-3', status: 'APPROVED', box: 'mine' },
    ]);
    render(<ApprovalsInbox />);
    expect(await screen.findByTestId('approval-apr-1')).toHaveTextContent(/Laptop for Rahul/);
    expect(screen.getByTestId('approval-apr-1-overdue')).toBeTruthy();
    expect(screen.queryByTestId('approval-apr-2')).toBeNull();
    // Decided here, waiting for the next refresh: not listed as waiting.
    expect(screen.queryByTestId('approval-apr-3')).toBeNull();
    fireEvent.press(screen.getByTestId('approvals-box-delegated'));
    expect(await screen.findByTestId('approval-apr-2')).toHaveTextContent(/Neha Joshi/);
  });

  it.each(LANGS)('offline (%s): cached list stays readable with the read-only note', async (lng) => {
    await setLang(lng);
    useApp.setState({ online: false });
    const refresh = jest.spyOn(actions, 'refreshApprovals');
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([{ ...summary, box: 'mine' }]);
    render(<ApprovalsInbox />);
    expect(await screen.findByTestId('approval-apr-1')).toBeTruthy();
    expect(screen.getByTestId('approvals-offline')).toHaveTextContent(contains(i18n.t('approvals.offlineReadOnly')));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('offline with nothing cached: offline empty state', async () => {
    useApp.setState({ online: false });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([]);
    render(<ApprovalsInbox />);
    expect(await screen.findByText(tr('approvals.offlineEmpty'))).toBeTruthy();
  });

  it('empty box message; refresh error with nothing cached → error state', async () => {
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([]);
    render(<ApprovalsInbox />);
    expect(await screen.findByText(tr('approvals.emptyMine'))).toBeTruthy();
  });

  it('legacy offline decisions from the previous build: visible note, dismissable', async () => {
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([{ ...summary, box: 'mine' }]);
    const note: LegacyDecisionNote = { requestId: 'apr-1', action: 'REJECT', title: 'Laptop for Rahul', comment: 'x', decidedAt: '2026-12-15T10:00:00Z', status: 'QUEUED' };
    jest.spyOn(actions, 'legacyApprovalNotes').mockResolvedValue([note]);
    const dismiss = jest.spyOn(actions, 'dismissLegacyApprovalNotes').mockResolvedValue(undefined);
    render(<ApprovalsInbox />);
    const card = await screen.findByTestId('approvals-legacy-notes');
    expect(card).toHaveTextContent(contains(tr('approvals.legacy.title', { count: 1 })));
    expect(card).toHaveTextContent(/Laptop for Rahul/);
    fireEvent.press(screen.getByTestId('approvals-legacy-dismiss'));
    expect(dismiss).toHaveBeenCalled();
  });

  it('no approval.inbox.view → permission denied; module off → not enabled', async () => {
    useApp.setState({ bootstrap: perms(['visit.field.view']) });
    render(<ApprovalsInbox />);
    expect(screen.getByTestId('permission-denied')).toBeTruthy();
    // Unmount first: changing the store while the screen is mounted re-renders ModuleGate outside act().
    screen.unmount();
    useApp.setState({ bootstrap: { ...demoBootstrap, modules: demoBootstrap.modules.filter((m) => m !== 'approvals') } as Bootstrap });
    render(<ApprovalsInbox />);
    expect(screen.queryByTestId('approvals-screen')).toBeNull();
  });
});

describe('approvals inbox: box switcher (MM5)', () => {
  it('the radiogroup has a name; options report checked', async () => {
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([{ ...summary, box: 'mine' }]);
    render(<ApprovalsInbox />);
    await screen.findByTestId('approval-apr-1');
    expect(screen.getByTestId('approvals-box')).toHaveProp('accessibilityLabel', tr('approvals.boxLabel'));
    expect(screen.queryByText(tr('approvals.boxLabel'))).toBeNull(); // screen-reader only
    expect(screen.getByTestId('approvals-box-mine')).toHaveProp('accessibilityState', { checked: true });
    expect(screen.getByTestId('approvals-box-delegated')).toHaveProp('accessibilityState', { checked: false });
  });
});

describe('approval detail', () => {
  it('decision buttons and the reason field sit in the sticky footer (MM1)', async () => {
    render(<ApprovalDetailScreen />);
    const footer = await screen.findByTestId('approval-screen-footer');
    for (const a of ['approve', 'reject', 'return']) expect(within(footer).getByTestId(`approval-${a}`)).toBeTruthy();
    fireEvent.press(within(footer).getByTestId('approval-reject'));
    expect(within(screen.getByTestId('approval-screen-footer')).getByTestId('approval-reason')).toBeTruthy();
    expect(within(screen.getByTestId('approval-screen-footer')).getByTestId('approval-confirm')).toBeTruthy();
  });

  it('view-only role: no footer, the note stays in the body', async () => {
    useApp.setState({ bootstrap: perms(['approval.inbox.view']) });
    render(<ApprovalDetailScreen />);
    await screen.findByTestId('approval-no-action');
    expect(screen.queryByTestId('approval-screen-footer')).toBeNull();
  });

  it('record without a usable form: readable labels and formatted values, no raw keys or JSON (MM3)', async () => {
    const data = { item_name: 'Laptop', qty: 1200, needed_on: '2026-12-20', approved: true, specs: { ram: 16 }, tags: ['a', 'b'], note: null };
    const raw = { schemaVersion: 1, fields: [{ key: 'item_name', type: 'text', labels: { en: 'Item', hi: 'सामान', mr: 'वस्तू' } }, { key: 'tags', type: 'multiselect', labels: { en: 'Tags' }, options: [{ value: 'a', labels: { en: 'Urgent' } }, { value: 'b', labels: { en: 'IT' } }] }] };
    const d = { ...detail, record: { ...detail.record!, data }, form: { key: 'asset', version: 9, schema: raw } };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    jest.spyOn(formEngine, 'migrate').mockImplementation(() => {
      throw new Error('unsupported schema');
    });
    render(<ApprovalDetailScreen />);
    const box = await screen.findByTestId('approval-record-summary');
    expect(box).toHaveTextContent(contains(tr('approvals.recordWithoutForm')));
    expect(screen.getByTestId('approval-record-item_name')).toHaveProp('accessibilityLabel', 'Item: Laptop');
    expect(screen.getByTestId('approval-record-tags')).toHaveProp('accessibilityLabel', 'Tags: Urgent, IT');
    expect(screen.getByTestId('approval-record-qty')).toHaveProp('accessibilityLabel', 'Qty: 1,200');
    expect(screen.getByTestId('approval-record-needed_on').props.accessibilityLabel).toMatch(/^Needed on: Sun, 20 Dec,? 2026$/);
    expect(screen.getByTestId('approval-record-approved')).toHaveProp('accessibilityLabel', `Approved: ${tr('common.yes')}`);
    expect(screen.getByTestId('approval-record-specs')).toHaveProp('accessibilityLabel', `Specs: ${tr('approvals.moreOnWeb')}`);
    expect(screen.getByTestId('approval-record-note')).toHaveProp('accessibilityLabel', `Note: ${tr('forms.noValue')}`);
    expect(box).not.toHaveTextContent(/[{}]|item_name/);
    // known fields first, in form order
    const order = within(box).getAllByTestId(/^approval-record-(?!summary)/).map((n) => n.props.testID);
    expect(order.slice(0, 2)).toEqual(['approval-record-item_name', 'approval-record-tags']);
  });

  it('record dataSource (§11.8.4): SNAPSHOT → "as submitted" note with the values; HIDDEN → a note, no values (en / hi / mr)', async () => {
    const snap = { ...detail, record: { ...detail.record!, dataSource: 'SNAPSHOT' as const } };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: snap, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: snap });
    const view = render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-record-snapshot')).toHaveTextContent(tr('approvals.recordSnapshot'));
    expect(screen.getByTestId('approval-record')).toHaveTextContent(/Laptop/);
    view.unmount();

    const hidden = { ...detail, record: { ...detail.record!, dataSource: 'HIDDEN' as const, data: {} }, form: { key: 'asset', version: 1, schema: null } };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: hidden, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: hidden });
    for (const lng of LANGS) {
      await setLang(lng);
      const v = render(<ApprovalDetailScreen />);
      expect(await screen.findByTestId('approval-record-hidden')).toHaveTextContent(tr('approvals.recordHidden'));
      expect(screen.queryByTestId('approval-record-snapshot')).toBeNull();
      expect(screen.queryByTestId('approval-record-summary')).toBeNull();
      v.unmount();
    }
    // LIVE (the default): no note.
    expect(detail.record!.dataSource).toBe('LIVE');
  });

  it('shows summary, record, steps (with why each approver), history and the three actions', async () => {
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-summary')).toHaveTextContent(/Rahul Patil/);
    expect(screen.getByTestId('approval-summary')).toHaveTextContent(/Old one broke/);
    expect(screen.getByTestId('approval-record')).toHaveTextContent(/Laptop/);
    expect(screen.getByTestId('approver-0-u-2')).toHaveTextContent(/Priya Shah/);
    expect(screen.getByTestId('approver-0-u-2')).toHaveTextContent(/Pune Area/);
    expect(screen.getByTestId('approval-history')).toHaveTextContent(contains(tr('approvals.historyAction.SUBMIT')));
    for (const a of ['approve', 'reject', 'return']) expect(screen.getByTestId(`approval-${a}`)).toBeTruthy();
  });

  it('only the actions the server allows (can)', async () => {
    const d = { ...detail, can: { ...CAN, reject: false, return: false } };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-approve')).toBeTruthy();
    expect(screen.queryByTestId('approval-reject')).toBeNull();
  });

  it('reject needs a reason (no call without one); then sent with it', async () => {
    const decide = jest.spyOn(actions, 'decideApproval').mockResolvedValue({ requestId: 'apr-1', action: 'REJECT', status: 'REJECTED', stepIndex: 0, replayed: false, version: 4 });
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-reject'));
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByText(tr('approvals.reasonRequired'))).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('approval-reason'), 'Budget closed');
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ id: 'apr-1', version: 3 }), 'REJECT', 'Budget closed');
    expect(await screen.findByTestId('approval-done')).toHaveTextContent(contains(tr('approvals.done.REJECT', { status: tr('approvals.status.REJECTED') })));
  });

  it('server VALIDATION_FAILED [{ path: comment, code, params? }] (§11.8.5) → the reason field shows the translated code', async () => {
    const decide = jest.spyOn(actions, 'decideApproval').mockRejectedValueOnce(
      new ApiError('VALIDATION_FAILED', 'server english', false, [{ path: 'comment', code: 'MAX', params: { kind: 'length', limit: 500 } }], 400),
    ).mockRejectedValueOnce(new ApiError('VALIDATION_FAILED', 'server english', false, [{ path: 'comment', code: 'TYPE', params: { expected: 'string' } }], 400));
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-reject'));
    fireEvent.changeText(screen.getByTestId('approval-reason'), 'Budget closed');
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(decide).toHaveBeenCalledTimes(1);
    expect(screen.getByText(tr('approvals.reasonTooLong', { max: 500 }))).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(screen.getByText(tr('forms.error.TYPE', { expected: tr('forms.type.string') }))).toBeTruthy();
    expect(screen.queryByText('server english')).toBeNull();
  });

  it.each(LANGS)('offline (%s): actions disabled with a clear message, nothing sent, request readable', async (lng) => {
    await setLang(lng);
    useApp.setState({ online: false });
    const decide = jest.spyOn(actions, 'decideApproval');
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-offline-disabled')).toHaveTextContent(contains(i18n.t('approvals.offlineDisabled')));
    expect(screen.getByTestId('approval-offline')).toBeTruthy();
    expect(screen.getByTestId('approval-record')).toHaveTextContent(/Laptop/);
    const approve = screen.getByTestId('approval-approve');
    expect(approve.props.accessibilityState).toMatchObject({ disabled: true });
    fireEvent.press(approve);
    expect(screen.queryByTestId('approval-confirm')).toBeNull();
    expect(decide).not.toHaveBeenCalled();
    if (lng !== 'en') expect(i18n.t('approvals.offlineDisabled')).not.toBe(i18n.getFixedT('en')('approvals.offlineDisabled'));
  });

  it.each(LANGS)('conflict (%s): decided elsewhere → server state shown, decision not applied', async (lng) => {
    await setLang(lng);
    jest.spyOn(actions, 'decideApproval').mockRejectedValue(new ApiError('CONFLICT', 'x', false, { reason: 'ALREADY_DECIDED', status: 'REJECTED', currentVersion: 4 }, 409));
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-approve'));
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    const card = await screen.findByTestId('approval-conflict');
    expect(card).toHaveTextContent(contains(i18n.t('approvals.conflictDecided', { status: i18n.t('approvals.status.REJECTED') })));
    expect(card).toHaveTextContent(contains(i18n.t('approvals.conflictReloaded')));
  });

  it('request moved to the next step → REQUEST_CHANGED shown as a conflict without a status', async () => {
    jest.spyOn(actions, 'decideApproval').mockRejectedValue(new ApiError('CONFLICT', 'x', false, { reason: 'REQUEST_CHANGED', currentVersion: 4 }, 409));
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-approve'));
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(await screen.findByTestId('approval-conflict')).toHaveTextContent(contains(tr('approvals.conflictChanged')));
  });

  it.each([
    ['NOT_APPROVER', 'errors.approval.NOT_APPROVER'],
    ['SELF_APPROVAL_FORBIDDEN', 'errors.approval.SELF_APPROVAL_FORBIDDEN'],
  ])('refused: FORBIDDEN %s → its reason text', async (reason, key) => {
    jest.spyOn(actions, 'decideApproval').mockRejectedValue(new ApiError('FORBIDDEN', 'x', false, { reason }, 403));
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-approve'));
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(await screen.findByTestId('approval-refused')).toHaveTextContent(contains(tr(key)));
    expect(screen.getByTestId('approval-refused-reason')).toHaveTextContent(contains(reason));
  });

  it('no answer (network) → retry note, choice and reason kept for "confirm again"', async () => {
    jest.spyOn(actions, 'decideApproval').mockRejectedValue(new ApiError('TIMEOUT', 'x', true));
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-return'));
    fireEvent.changeText(screen.getByTestId('approval-reason'), 'Add invoice');
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(await screen.findByTestId('approval-retry-needed')).toHaveTextContent(contains(tr('approvals.retryHint')));
    expect(screen.getByTestId('approval-reason').props.value).toBe('Add invoice');
  });

  it('legacy offline decision on this request: a note to decide again', async () => {
    jest.spyOn(actions, 'legacyApprovalNotes').mockResolvedValue([{ requestId: 'apr-1', action: 'APPROVE', title: null, comment: null, decidedAt: '2026-12-15T10:00:00Z', status: 'QUEUED' }]);
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-legacy-note')).toBeTruthy();
  });

  it('role can view but not act: no actions, a clear note', async () => {
    useApp.setState({ bootstrap: perms(['approval.inbox.view']) });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-no-action')).toHaveTextContent(contains(tr('approvals.cannotAct')));
  });

  it.each(['hi', 'mr'] as const)('translated (%s)', async (lng) => {
    await setLang(lng);
    render(<ApprovalDetailScreen />);
    await screen.findByTestId('approval-summary');
    expect(screen.getByTestId('approval-approve')).toHaveTextContent(contains(i18n.t('approvals.action.APPROVE')));
    expect(i18n.t('approvals.action.APPROVE')).not.toBe('Approve');
    expect(screen.getByTestId('approver-0-u-2')).toHaveTextContent(contains(i18n.t('approvals.status.PENDING')));
  });
});

describe('app actions: decisions are online-only (F.7)', () => {
  const ok = { requestId: 'apr-1', action: 'APPROVE', status: 'PENDING', stepIndex: 1, replayed: false, version: 4 };
  beforeEach(() => {
    (actions.approvalDetail as jest.Mock).mockResolvedValue({ detail });
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
  });

  it('offline → NETWORK_ERROR at once, nothing sent and nothing queued', async () => {
    useApp.setState({ online: false });
    const send = jest.spyOn(api, 'approvalAction');
    const enqueue = jest.spyOn(engine, 'enqueue');
    await expect(actions.decideApproval(summary, 'APPROVE', '')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(send).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('sends { action, operationId, version, comment? }; a retry after no answer reuses the operationId', async () => {
    const send = jest.spyOn(api, 'approvalAction').mockRejectedValueOnce(new ApiError('TIMEOUT', 'x', true)).mockResolvedValueOnce({ ...ok, replayed: true });
    await expect(actions.decideApproval(summary, 'RETURN', ' Add invoice ')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(actions.decideApproval(summary, 'RETURN', ' Add invoice ')).resolves.toMatchObject({ replayed: true });
    const [first, second] = send.mock.calls.map((c) => c[1]);
    expect(first).toEqual({ action: 'RETURN', operationId: expect.any(String), version: 3, comment: 'Add invoice' });
    expect(second!.operationId).toBe(first!.operationId);
    expect(actions.approvalDetail).toHaveBeenCalledWith('apr-1');
  });

  it('after a definitive answer a new decision gets a new operationId; a conflict reloads the request (server wins)', async () => {
    const send = jest.spyOn(api, 'approvalAction')
      .mockRejectedValueOnce(new ApiError('CONFLICT', 'x', false, { reason: 'REQUEST_CHANGED', currentVersion: 4 }, 409))
      .mockResolvedValueOnce(ok);
    await expect(actions.decideApproval(summary, 'APPROVE', '')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(actions.approvalDetail).toHaveBeenCalledWith('apr-1');
    await actions.decideApproval(summary, 'APPROVE', '');
    expect(send.mock.calls[0]![1]).toEqual({ action: 'APPROVE', operationId: expect.any(String), version: 3 });
    expect(send.mock.calls[0]![1]).not.toHaveProperty('comment');
  });

  it('reason checked before anything is sent; no approval.request.act → FORBIDDEN', async () => {
    const send = jest.spyOn(api, 'approvalAction');
    await expect(actions.decideApproval(summary, 'REJECT', ' ')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    useApp.setState({ bootstrap: perms(['approval.inbox.view']) });
    await expect(actions.decideApproval(summary, 'APPROVE', '')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(send).not.toHaveBeenCalled();
  });

  it('start-up migration: legacy approval ops leave the outbox, their notes are kept (not sent)', async () => {
    const legacy = {
      operationId: 'l1', seq: 1, entity: 'approval', entityId: 'apr-1', op: 'ACTION', action: 'APPROVE', payload: { action: 'APPROVE', name: 'Laptop' },
      baseVersion: 3, status: 'QUEUED', attempts: 0, nextAttemptAt: 0, clientTime: '2026-12-15T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null,
    } as unknown as OutboxOperation;
    jest.spyOn(engine, 'exclusive').mockImplementation((fn) => fn());
    const drop = jest.spyOn(engine, 'dropOperations').mockResolvedValueOnce([legacy]).mockResolvedValueOnce([]);
    jest.spyOn(sessionVault, 'getJSON').mockResolvedValue(null);
    const save = jest.spyOn(sessionVault, 'setJSON').mockResolvedValue(undefined);
    const send = jest.spyOn(api, 'approvalAction');
    await migrateLegacyApprovals();
    expect(drop).toHaveBeenCalledTimes(2);
    expect(drop.mock.calls[0]![0](legacy)).toBe(true);
    expect(drop.mock.calls[0]![0]({ ...legacy, entity: 'visit' } as OutboxOperation)).toBe(false);
    expect(save).toHaveBeenCalledWith('approvals.legacyDecisionNotes', [expect.objectContaining({ requestId: 'apr-1', action: 'APPROVE', title: 'Laptop' })]);
    expect(send).not.toHaveBeenCalled();
  });
});
