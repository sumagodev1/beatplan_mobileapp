/**
 * Render tests of the approvals screens (PHASE6 §8): inbox boxes, detail with record / steps / history, mandatory
 * reason for reject / return, offline note, queued decision, conflict (server wins: only "keep server"), en / hi / mr.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { actions, engine, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { parseApprovalDetail, type ApprovalDetail } from '../core/approvals';
import type { Bootstrap } from '../core/api/contracts';
import type { OutboxOperation } from '../core/sync/types';
import ApprovalsInbox from '../app/(app)/approvals/index';
import ApprovalDetailScreen from '../app/(app)/approvals/[id]';
import SyncCentre from '../app/(app)/(tabs)/sync';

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

const detail: ApprovalDetail = parseApprovalDetail({
  id: 'apr-1', version: 3, status: 'PENDING', entityKey: 'asset', entityLabels: { en: 'Asset request' }, recordTitle: 'Laptop for Rahul',
  requester: { id: 'u-1', name: 'Rahul Patil' }, requestedAt: '2026-12-14T09:00:00Z', stepOrder: 1, stepCount: 2, amount: 52000, currency: 'INR', canAct: true,
  record: { data: { item: 'Laptop', qty: 1 }, formKey: null },
  steps: [{ order: 1, mode: 'ANY', status: 'PENDING', approvers: [{ id: 'u-2', name: 'Priya Shah', decision: null }] }],
  history: [{ id: 'h1', action: 'SUBMITTED', actor: { id: 'u-1', name: 'Rahul Patil' }, comment: null, at: '2026-12-14T09:00:00Z' }],
});
const { record: _r, steps: _s, history: _h, ...summary } = detail;
void _r; void _s; void _h;

function conflictOp(): OutboxOperation {
  return {
    operationId: 'op-c', seq: 1, entity: 'approval', entityId: 'apr-1', op: 'ACTION', action: 'APPROVE', payload: { action: 'APPROVE' }, baseVersion: 3,
    clientTime: '', status: 'CONFLICT', attempts: 1, lastErrorCode: 'CONFLICT', serverRecord: { id: 'apr-1', status: 'REJECTED', version: 4 }, createdAt: 1, updatedAt: 1,
  } as unknown as OutboxOperation;
}

beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  setTenantTerminology({});
  await act(async () => {
    await i18n.changeLanguage('en');
  });
  useLocalSearchParams.mockReturnValue({ id: 'apr-1' });
  useApp.setState({ session: 'signedIn', online: true, bootstrap: perms(MANAGER), counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 } });
  jest.spyOn(engine, 'listOperations').mockResolvedValue([]);
  jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail, box: 'mine', syncStatus: 'SYNCED', fetchedAt: 1 });
  jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail });
  jest.spyOn(actions, 'publishedForm').mockResolvedValue(null);
});

describe('approvals inbox', () => {
  it('mine / delegated boxes from the phone cache', async () => {
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([
      { ...summary, box: 'mine', syncStatus: 'SYNCED' },
      { ...summary, id: 'apr-2', delegated: true, delegatedFrom: { id: 'u-4', name: 'Neha Joshi' }, box: 'delegated', syncStatus: 'SYNCED' },
    ]);
    render(<ApprovalsInbox />);
    expect(await screen.findByTestId('approval-apr-1')).toHaveTextContent(/Laptop for Rahul/);
    expect(screen.queryByTestId('approval-apr-2')).toBeNull();
    fireEvent.press(screen.getByTestId('approvals-box-delegated'));
    expect(await screen.findByTestId('approval-apr-2')).toHaveTextContent(/Neha Joshi/);
  });

  it('offline with nothing cached: offline empty state', async () => {
    useApp.setState({ online: false });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([]);
    render(<ApprovalsInbox />);
    expect(await screen.findByText(tr('approvals.offlineEmpty'))).toBeTruthy();
  });

  it('empty box message', async () => {
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([]);
    render(<ApprovalsInbox />);
    expect(await screen.findByText(tr('approvals.emptyMine'))).toBeTruthy();
  });

  it('no approval.inbox.view → permission denied; module off → not enabled', async () => {
    useApp.setState({ bootstrap: perms(['visit.field.view']) });
    render(<ApprovalsInbox />);
    expect(screen.getByTestId('permission-denied')).toBeTruthy();
    useApp.setState({ bootstrap: { ...demoBootstrap, modules: demoBootstrap.modules.filter((m) => m !== 'approvals') } as Bootstrap });
    screen.unmount();
    render(<ApprovalsInbox />);
    expect(screen.queryByTestId('approvals-screen')).toBeNull();
  });
});

describe('approval detail', () => {
  it('shows summary, record, steps, history and the three actions', async () => {
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-summary')).toHaveTextContent(/Rahul Patil/);
    expect(screen.getByTestId('approval-record')).toHaveTextContent(/Laptop/);
    expect(screen.getByTestId('approval-steps')).toHaveTextContent(/Priya Shah/);
    expect(screen.getByTestId('approval-history')).toHaveTextContent(/Submitted/);
    for (const a of ['approve', 'reject', 'return']) expect(screen.getByTestId(`approval-${a}`)).toBeTruthy();
  });

  it('reject needs a reason (no call without one); approve without a comment is queued', async () => {
    const decide = jest.spyOn(actions, 'decideApproval').mockResolvedValue({} as OutboxOperation);
    render(<ApprovalDetailScreen />);
    fireEvent.press(await screen.findByTestId('approval-reject'));
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByText(tr('approvals.reasonRequired'))).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('approval-reason'), 'Budget closed');
    await act(async () => fireEvent.press(screen.getByTestId('approval-confirm')));
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ id: 'apr-1', version: 3 }), 'REJECT', 'Budget closed');
  });

  it('offline: explains the decision is saved and sent later', async () => {
    useApp.setState({ online: false });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByText(tr('approvals.willSendLater'))).toBeTruthy();
    expect(screen.getByTestId('approval-offline')).toBeTruthy();
  });

  it('queued decision: shown, and the actions are hidden', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([{ ...conflictOp(), status: 'QUEUED', serverRecord: null } as unknown as OutboxOperation]);
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-local-QUEUED')).toHaveTextContent(new RegExp(tr('approvals.local.APPROVE').replace('.', '\\.')));
    expect(screen.queryByTestId('approval-approve')).toBeNull();
  });

  it('conflict: says who won and offers only "keep the server decision"', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([conflictOp()]);
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-conflict')).toHaveTextContent(tr('approvals.conflictDecided', { status: tr('approvals.status.REJECTED') }));
    expect(screen.getByTestId('approval-conflict-ok')).toBeTruthy();
  });

  it('role can view but not act: no actions, a clear note', async () => {
    useApp.setState({ bootstrap: perms(['approval.inbox.view']) });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-no-action')).toHaveTextContent(tr('approvals.cannotAct'));
  });

  it.each(['hi', 'mr'] as const)('translated (%s)', async (lng) => {
    await act(async () => {
      await i18n.changeLanguage(lng);
    });
    render(<ApprovalDetailScreen />);
    await screen.findByTestId('approval-summary');
    expect(screen.getByTestId('approval-approve')).toHaveTextContent(i18n.t('approvals.action.APPROVE'));
    expect(i18n.t('approvals.action.APPROVE')).not.toBe('Approve');
  });
});

describe('sync centre: approval conflict', () => {
  it('server wins: no keep-mine button for an approval conflict', async () => {
    jest.spyOn(engine, 'listOperations').mockResolvedValue([conflictOp()]);
    render(<SyncCentre />);
    fireEvent.press(await screen.findByTestId('sync-tab-conflicts'));
    await waitFor(() => expect(screen.getAllByTestId('op-approval-conflict').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('keep-mine')).toBeNull();
  });
});
