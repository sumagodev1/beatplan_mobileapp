/**
 * Render tests of the approvals screens (PHASE6_CONTRACT §11.6, F.7): inbox boxes (mine / delegated), detail with
 * record / steps (approver reasons) / history, mandatory reason for reject / return, ONLINE-ONLY decisions (offline:
 * buttons disabled with a message, inbox still readable), conflict and refusal display, legacy offline decisions
 * note, en / hi / mr. Plus the app actions behind them (online-only send, same operationId on retry, server wins).
 */
import { FormRenderer } from '../ui/forms/FormRenderer';
import { recordConflictLines } from '../ui/syncGroups';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import * as formEngine from '../core/forms/engine';
import i18n, { formatDate, formatMoney, setTenantTerminology } from '../i18n';
import { approvalTransitionText } from '../ui/approvals';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, api, engine, migrateLegacyApprovals, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { approvalDetailSchema, parseApprovalDetail, summaryOf, type ApprovalDetail, type LegacyDecisionNote } from '../core/approvals';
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

  it.each(LANGS)('a decision that was not sent and has no title (%s): what it is about, never a part of an id', async (lng) => {
    await setLang(lng);
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    const leave = { ...summary, id: 'abcd1234-known', recordId: 'ef567890-rec', title: '', entityKey: 'leave_request', entityLabels: {}, requester: { id: 'u-9', name: 'Rahul Patil' }, titleParts: null, subject: null, period: null, facts: { leaveTypeCode: null, from: '2026-12-29', to: '2026-12-29', date: null, days: 1, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null, number: null }, box: 'mine' as const };
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([leave]);
    jest.spyOn(repos.approvals, 'get').mockImplementation(async (id: string) => (id === leave.id ? { summary: leave, detail: null, box: 'mine', fetchedAt: 1 } : null));
    const note = (requestId: string): LegacyDecisionNote => ({ requestId, action: 'REJECT', title: null, comment: null, decidedAt: '2026-12-15T10:00:00Z', status: 'QUEUED' });
    jest.spyOn(actions, 'legacyApprovalNotes').mockResolvedValue([note(leave.id), note('99998888-gone')]);
    await render(<ApprovalsInbox />);
    const card = await screen.findByTestId('approvals-legacy-notes');
    const named = `${tr('approvals.coreEntity.leave_request')} · Rahul Patil · ${formatDate('2026-12-29', lng)}`;
    await waitFor(() => expect(card).toHaveTextContent(contains(named)));
    expect(card).toHaveTextContent(contains(tr('common.unknownCode')));
    expect(card).not.toHaveTextContent(/abcd1234|99998888/);
    // the same request in the list below
    expect(screen.getByTestId(`approval-${leave.id}`)).toHaveTextContent(contains(named));
    expect(screen.getByTestId(`approval-${leave.id}`)).not.toHaveTextContent(/abcd1234|ef567890|leave_request/);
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
  it('plan change (core object): person, stops and the day changes with locale counts (UI review M11)', async () => {
    const data = {
      planId: 'pl-1', planKind: 'WEEK', ownerName: 'Rahul Patil', added: 1200, removed: 1, updated: 1, reason: 'Market day',
      lines: [
        { action: 'RESCHEDULE', customerName: 'Shree Traders', fromDate: '2026-12-16', toDate: '2026-12-18' },
        { action: 'ADD', customerName: 'Patil Store', toDate: '2026-12-17' },
      ],
    };
    const d = { ...detail, entityKey: 'plan_change', record: { ...detail.record!, entityKey: 'plan_change', data }, form: null };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: { ...summary, entityKey: 'plan_change' }, detail: d as ApprovalDetail, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d as ApprovalDetail });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-plan-summary')).toBeTruthy();
    expect(within(screen.getByTestId('approval-plan-owner')).getByText('Rahul Patil')).toBeTruthy();
    expect(within(screen.getByTestId('approval-plan-added')).getByText('1,200')).toBeTruthy();
    const lines = screen.getByTestId('approval-plan-lines');
    expect(within(lines).getByText(/^Move Shree Traders from .+ to .+$/)).toBeTruthy();
    expect(within(lines).getByText(/^Add Patil Store on /)).toBeTruthy();
  });

  it('plan / plan change (§11.10 B5): header and period row use the snapshot period in the org date format, not the title label', async () => {
    const data = { planId: 'pl-1', planKind: 'WEEK', ownerName: 'Rahul Patil', periodStart: '2027-01-04', periodEnd: '2027-01-10', periodLabel: '2027-W01', updated: 1 };
    const d = { ...detail, title: 'Rahul Patil · 2027-W01', entityKey: 'plan_change', record: { ...detail.record!, entityKey: 'plan_change', data }, form: null };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: { ...summary, title: 'Rahul Patil · 2027-W01', entityKey: 'plan_change' }, detail: d as ApprovalDetail, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d as ApprovalDetail });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-plan-period')).toBeTruthy();
    const range = `${formatDate('2027-01-04', 'en')} – ${formatDate('2027-01-10', 'en')}`;
    expect(screen.getByText(`Rahul Patil · ${range}`)).toBeTruthy();
    expect(screen.queryByText('Rahul Patil · 2027-W01')).toBeNull();
  });

  it('simulator part 2 N4: a daily plan request lists its outlets by day (name, code, area, purpose, time), not only a count', async () => {
    const data = { kind: 'DAY', periodStart: '2027-01-05', periodEnd: '2027-01-05', ownerName: 'Rahul Patil', itemCount: 2, visitCount: 2, days: [{ date: '2027-01-05', count: 2 }] };
    const planStops = [
      { itemId: 's1', date: '2027-01-05', sequence: 1, customerId: 'c1', customerName: 'Shree Traders', customerCode: 'OUT-1', city: 'Pune', areaName: 'Kothrud', purposeCode: null, timeFrom: '10:00', timeTo: '10:30' },
      { itemId: 's2', date: '2027-01-05', sequence: 2, customerId: 'c2', customerName: 'Patil Store', customerCode: null, city: null, areaName: null, purposeCode: null, timeFrom: null, timeTo: null },
    ];
    const d = { ...detail, entityKey: 'plan', record: { ...detail.record!, entityKey: 'plan', data }, form: null, planStops, planStopsTruncated: true };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: { ...summary, entityKey: 'plan' }, detail: d as ApprovalDetail, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d as ApprovalDetail });
    render(<ApprovalDetailScreen />);
    const list = await screen.findByTestId('approval-plan-outlets');
    expect(within(list).getByText(formatDate('2027-01-05', 'en'))).toBeTruthy();
    expect(within(screen.getByTestId('approval-plan-outlet-s1')).getByText('1. Shree Traders (OUT-1)')).toBeTruthy();
    expect(within(screen.getByTestId('approval-plan-outlet-s1')).getByText(/^Kothrud, Pune · 10:00/)).toBeTruthy();
    expect(within(screen.getByTestId('approval-plan-outlet-s2')).getByText('2. Patil Store')).toBeTruthy();
    expect(screen.getByTestId('approval-plan-outlets-truncated')).toBeTruthy();
  });

  it('N4: an older server (no planStops) keeps the count only', async () => {
    const data = { kind: 'DAY', periodStart: '2027-01-05', periodEnd: '2027-01-05', ownerName: 'Rahul Patil', itemCount: 2, visitCount: 2 };
    const d = { ...detail, entityKey: 'plan', record: { ...detail.record!, entityKey: 'plan', data }, form: null, planStops: null };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: { ...summary, entityKey: 'plan' }, detail: d as ApprovalDetail, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d as ApprovalDetail });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-plan-summary')).toBeTruthy();
    expect(screen.queryByTestId('approval-plan-outlets')).toBeNull();
  });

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

  it.each(LANGS)('P11-B179 a place that is null as a whole reads "not filled", a required one and one in a repeated group too (%s)', async (lng) => {
    await setLang(lng);
    const n = (en: string) => ({ en, hi: en, mr: en });
    const geo = (key: string, en: string, more: object = {}) => ({ key, type: 'geo', labels: n(en), ...more });
    const schema = {
      schemaVersion: 1,
      fields: [
        geo('spot', 'Spot'), geo('must', 'Must', { required: true, ui: { maxAccuracyM: 50 } }),
        { key: 'stops', type: 'repeat', labels: n('Stops'), fields: [geo('at', 'At', { required: true })] },
      ],
    };
    const data = { spot: null, must: null, stops: [{ at: null }] };
    const d = { ...detail, record: { ...detail.record!, data }, form: { key: 'asset', version: 1, schema } } as unknown as typeof detail;
    const list = { ...d, form: null } as unknown as typeof detail;
    // the server's sign that places were left out: one sentence for the whole record, however it is drawn
    const told = [d, list].map((x) => ({ ...x, record: { ...x.record!, positionsHidden: true } }));
    for (const x of [d, list, ...told]) {
      jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: x, box: 'mine', fetchedAt: 1 });
      jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: x });
      const view = render(<ApprovalDetailScreen />);
      if (x.form) {
        expect((await screen.findByTestId('record-spot')).props.accessibilityLabel).toBe(`Spot: ${tr('forms.noValue')}`);
        expect(screen.getByTestId('record-must').props.accessibilityLabel).toBe(`Must: ${tr('forms.noValue')}`);
        expect(within(screen.getByTestId('record-stops')).getByText(tr('forms.noValue'))).toBeTruthy();
      } else {
        expect((await screen.findByTestId('approval-record-must')).props.accessibilityLabel).toBe(`Must: ${tr('forms.noValue')}`);
      }
      expect(screen.getByTestId('approval-record')).not.toHaveTextContent(/null|NaN|undefined/);
      expect(screen.queryAllByText(tr('forms.geo.hidden'))).toHaveLength(x.record?.positionsHidden ? 1 : 0);
      view.unmount();
    }
    // the flag survives reading the server's answer
    expect(approvalDetailSchema.parse(told[0]).record?.positionsHidden).toBe(true);
    expect(approvalDetailSchema.parse(d).record?.positionsHidden).toBeUndefined();
    // every other way the same answers are drawn: read-only, and as an own form with its errors shown
    for (const mode of [{ readOnly: true }, { reviewMode: true }, { showErrors: true }]) {
      const view = render(<FormRenderer schema={schema as never} values={data as never} onChange={() => undefined} testIDPrefix="zz" {...mode} />);
      expect(screen.getByTestId('zz-must')).toBeTruthy();
      expect(screen.getByTestId('zz')).not.toHaveTextContent(/null|NaN|undefined/);
      view.unmount();
    }
    expect(JSON.stringify(recordConflictLines({ entityKey: 'asset', data: { must: { lat: 1, lng: 2 } } }, { data }, schema as never, lng))).not.toMatch(/NaN|undefined/);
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
    expect(screen.getByTestId('approval-record-specs')).toHaveProp('accessibilityLabel', `Specs: ${tr('approvals.moreOnWeb_phoneOnly')}`);
    expect(screen.getByTestId('approval-record-note')).toHaveProp('accessibilityLabel', `Note: ${tr('forms.noValue')}`);
    expect(box).not.toHaveTextContent(/[{}]|item_name/);
    // known fields first, in form order
    const order = within(box).getAllByTestId(/^approval-record-(?!summary)/).map((n) => n.props.testID);
    expect(order.slice(0, 2)).toEqual(['approval-record-item_name', 'approval-record-tags']);
  });

  it('H5 L4: a claim\'s amounts by type as the server sends them (a list of { typeCode, amount }) are said, never "Details on the web"', async () => {
    const data = { number: 'CLM-1', totalAmount: 4200, currency: 'INR', byType: [{ typeCode: 'TA_DA', amount: 1200 }, { typeCode: 'LODGING', amount: 3000 }] };
    const d = { ...detail, entityKey: 'expense_claim', record: { ...detail.record!, entityKey: 'expense_claim', data }, form: null };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: { ...summary, entityKey: 'expense_claim' }, detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    render(<ApprovalDetailScreen />);
    const row = await screen.findByTestId('approval-record-byType');
    expect(row.props.accessibilityLabel).not.toContain(tr('approvals.moreOnWeb'));
    expect(row.props.accessibilityLabel).toMatch(/1,200/);
    expect(row.props.accessibilityLabel).toMatch(/3,000/);
    expect(row.props.accessibilityLabel).not.toMatch(/TA_DA|LODGING/);
  });

  it.each(LANGS)('P11-B179 a place the approver may not see is said, in the form and without it; an unfilled one stays "not filled" (%s)', async (lng) => {
    await setLang(lng);
    const geo = (key: string, en: string) => ({ key, type: 'geo', labels: { en, hi: en, mr: en } });
    const schema = { schemaVersion: 1, fields: [geo('spot', 'Spot'), geo('gate', 'Gate'), geo('own', 'Own'), { key: 'stops', type: 'repeat', labels: { en: 'Stops', hi: 'Stops', mr: 'Stops' }, fields: [geo('at', 'At')] }] };
    const closed = { lat: null, lng: null, accuracy: null, capturedAt: '2026-12-30T05:00:00.000Z' };
    const data = { spot: closed, own: { lat: 19.99751, lng: 73.78981, accuracy: null }, stops: [{ at: closed }] };
    const d = { ...detail, record: { ...detail.record!, data }, form: { key: 'asset', version: 1, schema } };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    const view = render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('record-spot')).toHaveTextContent(contains(tr('forms.geo.hidden')));
    const card = screen.getByTestId('approval-record');
    expect(within(card).getAllByText(contains(tr('forms.geo.hidden')))).toHaveLength(2); // the one in the repeated group too
    expect(screen.getByTestId('record-gate')).not.toHaveTextContent(contains(tr('forms.geo.hidden')));
    expect(screen.getByTestId('record-own')).toHaveTextContent(/19\.99751, 73\.78981/);
    expect(card).not.toHaveTextContent(/null|NaN/);
    view.unmount();

    const plain = { ...d, form: null };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: plain, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: plain });
    render(<ApprovalDetailScreen />);
    expect((await screen.findByTestId('approval-record-spot')).props.accessibilityLabel).toBe(`Spot: ${tr('forms.geo.hidden')}`);
    expect(screen.getByTestId('approval-record-own').props.accessibilityLabel).not.toContain(tr('forms.geo.hidden'));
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

  it.each([['DAY_PASSED', 'fieldScreens.plan.dayPassed'], ['WEEK_PLAN_COVERS', 'fieldScreens.plan.cancelled.WEEK_PLAN_COVERS'], ['NON_WORKING_DAY', 'fieldScreens.plan.cancelled.NON_WORKING_DAY']])('PHASE10 §11.9.6 / 7: a request the system cancelled (%s) says why in words, not as a code', async (code, key) => {
    const h = { ...detail.history[0]!, id: 'h9', action: 'CANCEL', actor: null, comment: code };
    const d = { ...detail, history: [...detail.history, h] };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByText(tr(key))).toBeTruthy();
    expect(screen.queryByText(new RegExp(code))).toBeNull();
  });
  it('P10-I18N1: a system comment this build does not know is left out; what a person wrote always shows, even like a code', async () => {
    const base = detail.history[0]!;
    const d = {
      ...detail,
      history: [
        { ...base, id: 'h7', action: 'CANCEL', actor: null, comment: 'SOME_NEW_REASON' },
        { ...base, id: 'h8', action: 'COMMENT', actor: { id: 'u-2', name: 'Sneha Joshi' }, comment: 'PRICE_LIST' },
        { ...base, id: 'h9', action: 'CANCEL', actor: null, comment: 'Plan was replaced' },
      ],
    } as typeof detail;
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    render(<ApprovalDetailScreen />);
    const history = await screen.findByTestId('approval-history');
    // the step itself stays in the history, without the code
    expect(within(history).getAllByText(new RegExp(tr('approvals.system')))).toHaveLength(2);
    expect(screen.queryByText(/SOME_NEW_REASON/)).toBeNull();
    expect(within(history).getByText(tr('approvals.comment', { text: 'PRICE_LIST' }))).toBeTruthy();
    expect(within(history).getByText(tr('approvals.comment', { text: 'Plan was replaced' }))).toBeTruthy();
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

  it('start-up migration: notes written first, then exactly those legacy ops leave the outbox (not sent)', async () => {
    const legacy = {
      operationId: 'l1', seq: 1, entity: 'approval', entityId: 'apr-1', op: 'ACTION', action: 'APPROVE', payload: { action: 'APPROVE', name: 'Laptop' },
      baseVersion: 3, status: 'QUEUED', attempts: 0, nextAttemptAt: 0, clientTime: '2026-12-15T10:00:00Z', createdAt: 1, updatedAt: 1, resolution: null,
    } as unknown as OutboxOperation;
    const visit = { ...legacy, operationId: 'v1', entity: 'visit' } as OutboxOperation;
    const order: string[] = [];
    jest.spyOn(engine, 'exclusive').mockImplementation((fn) => fn());
    (engine.listOperations as jest.Mock).mockResolvedValue([legacy, visit]);
    const drop = jest.spyOn(engine, 'dropOperations').mockImplementation(async () => (order.push('drop'), [legacy]));
    jest.spyOn(sessionVault, 'getJSONStrict').mockResolvedValue(null);
    const save = jest.spyOn(sessionVault, 'setJSON').mockImplementation(async () => void order.push('save'));
    const send = jest.spyOn(api, 'approvalAction');
    await migrateLegacyApprovals();
    expect(order).toEqual(['save', 'drop']);
    expect(drop.mock.calls[0]![0](legacy)).toBe(true);
    expect(drop.mock.calls[0]![0](visit)).toBe(false);
    expect(save).toHaveBeenCalledWith('approvals.legacyDecisionNotes', [expect.objectContaining({ operationId: 'l1', requestId: 'apr-1', action: 'APPROVE', title: 'Laptop' })]);
    expect(send).not.toHaveBeenCalled();
  });

  it('start-up migration with a failing vault write: nothing dropped, start-up still finishes', async () => {
    const legacy = { operationId: 'l1', entity: 'approval', entityId: 'apr-1', status: 'QUEUED', payload: {}, clientTime: '2026-12-15T10:00:00Z' } as unknown as OutboxOperation;
    jest.spyOn(engine, 'exclusive').mockImplementation((fn) => fn());
    (engine.listOperations as jest.Mock).mockResolvedValue([legacy]);
    const drop = jest.spyOn(engine, 'dropOperations');
    jest.spyOn(sessionVault, 'getJSONStrict').mockResolvedValue(null);
    jest.spyOn(sessionVault, 'setJSON').mockRejectedValue(new Error('vault locked'));
    await expect(migrateLegacyApprovals()).resolves.toBeUndefined();
    expect(drop).not.toHaveBeenCalled();
  });
});

describe('review M2: a decision without an answer is kept per request + version (session vault)', () => {
  /** The session vault, in memory. */
  let vault: Map<string, unknown>;
  const ok = { requestId: 'apr-1', action: 'APPROVE', status: 'PENDING', stepIndex: 0, replayed: false, version: 3 };
  beforeEach(() => {
    vault = new Map();
    jest.spyOn(sessionVault, 'getJSONStrict').mockImplementation(async (k: string) => (vault.has(k) ? JSON.parse(JSON.stringify(vault.get(k))) : null) as never);
    jest.spyOn(sessionVault, 'setJSON').mockImplementation(async (k: string, v: unknown) => void vault.set(k, JSON.parse(JSON.stringify(v))));
    (actions.approvalDetail as jest.Mock).mockResolvedValue({ detail });
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
  });

  it('stored in the vault (not in memory only): the retry after a "restart" reuses operationId, action and reason', async () => {
    const send = jest.spyOn(api, 'approvalAction').mockRejectedValueOnce(new ApiError('TIMEOUT', 'x', true));
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).rejects.toMatchObject({ code: 'TIMEOUT' });
    const stored = (vault.get('approvals.pendingDecisions') as Record<string, { operationId: string; action: string; comment: string }>)['apr-1|3'];
    expect(stored).toMatchObject({ action: 'APPROVE', comment: 'ok', operationId: send.mock.calls[0]![1].operationId });
    await expect(actions.pendingApprovalDecision(summary)).resolves.toMatchObject({ action: 'APPROVE', comment: 'ok' });
    // Another version of the request (step completed) is not locked.
    await expect(actions.pendingApprovalDecision({ ...summary, version: 4 })).resolves.toBeNull();
    send.mockResolvedValueOnce({ ...ok, replayed: true });
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).resolves.toMatchObject({ replayed: true });
    expect(send.mock.calls[1]![1].operationId).toBe(stored!.operationId);
    expect((vault.get('approvals.pendingDecisions') as Record<string, unknown>)['apr-1|3']).toBeUndefined();
  });

  it('while pending, a different action or reason is refused locally (never a second decision)', async () => {
    const send = jest.spyOn(api, 'approvalAction').mockRejectedValueOnce(new ApiError('TIMEOUT', 'x', true));
    await expect(actions.decideApproval(summary, 'RETURN', 'Add invoice')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(actions.decideApproval(summary, 'APPROVE', '')).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'DECISION_PENDING' } });
    await expect(actions.decideApproval(summary, 'RETURN', 'Edited reason')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('NOT_APPROVER after a retry: reloads, and my decision in the history means it was applied (not "refused")', async () => {
    const mine = { id: 'h2', action: 'APPROVE', stepIndex: 0, actor: { id: demoBootstrap.user.id, name: 'Me' }, onBehalfOf: null, comment: 'ok', details: {}, createdAt: '2026-12-16T10:00:00Z' };
    (actions.approvalDetail as jest.Mock).mockResolvedValue({ detail: { ...detail, history: [...detail.history, mine] } });
    jest.spyOn(api, 'approvalAction')
      .mockRejectedValueOnce(new ApiError('TIMEOUT', 'x', true))
      .mockRejectedValueOnce(new ApiError('FORBIDDEN', 'x', false, { reason: 'NOT_APPROVER' }, 403));
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).resolves.toMatchObject({ requestId: 'apr-1', action: 'APPROVE', replayed: true });
    expect(actions.approvalDetail).toHaveBeenCalledWith('apr-1');
    await expect(actions.pendingApprovalDecision(summary)).resolves.toBeNull();
  });

  it('NOT_APPROVER after a retry with no such decision in the history: refused, pending cleared', async () => {
    jest.spyOn(api, 'approvalAction')
      .mockRejectedValueOnce(new ApiError('TIMEOUT', 'x', true))
      .mockRejectedValueOnce(new ApiError('FORBIDDEN', 'x', false, { reason: 'NOT_APPROVER' }, 403));
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(actions.pendingApprovalDecision(summary)).resolves.toBeNull();
  });

  it('cleared on sign-out (session vault key removed with the session)', async () => {
    jest.spyOn(api, 'approvalAction').mockRejectedValueOnce(new ApiError('TIMEOUT', 'x', true));
    await expect(actions.decideApproval(summary, 'APPROVE', 'ok')).rejects.toMatchObject({ code: 'TIMEOUT' });
    const removed = jest.spyOn(sessionVault, 'remove').mockImplementation(async (k: string) => void vault.delete(k));
    await actions.logout(false);
    expect(removed).toHaveBeenCalledWith('approvals.pendingDecisions');
    useApp.setState({ session: 'signedIn', bootstrap: perms(MANAGER) });
    await expect(actions.pendingApprovalDecision(summary)).resolves.toBeNull();
  });

  it('screen: a pending decision locks the action and reason; only "send again"', async () => {
    vault.set('approvals.pendingDecisions', { 'apr-1|3': { operationId: 'op-9', action: 'RETURN', comment: 'Add invoice', at: '2026-12-16T10:00:00Z' } });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-pending-locked')).toHaveTextContent(contains(tr('approvals.pendingLocked')));
    expect(screen.getByTestId('approval-reason').props.value).toBe('Add invoice');
    expect(screen.getByTestId('approval-reason').props.editable).toBe(false);
    expect(screen.queryByTestId('approval-cancel')).toBeNull();
    expect(screen.getByTestId('approval-confirm')).toHaveTextContent(contains(tr('approvals.retrySame')));
  });
});

describe('review M8 / L1 / L7 / H2 on the approval screens', () => {
  it('M8: the inbox fetches box=mine only and classifies delegated items from the item', async () => {
    const delegatedItem = { ...summary, id: 'apr-2', mine: { via: 'DELEGATED', delegatedFrom: { id: 'u-4', name: 'Neha' } } };
    const inbox = jest.spyOn(api, 'approvalsInbox').mockResolvedValue({ items: [summary, delegatedItem], nextCursor: null });
    const replace = jest.spyOn(repos.approvals, 'replaceInbox').mockResolvedValue(undefined);
    await expect(actions.refreshApprovals()).resolves.toEqual({ ok: true });
    expect(inbox).toHaveBeenCalledTimes(1);
    expect(inbox.mock.calls[0]![0]).toMatchObject({ box: 'mine' });
    expect(replace.mock.calls[0]![0].map((e) => [e.item.id, e.box])).toEqual([['apr-1', 'mine'], ['apr-2', 'delegated']]);
  });

  it('L1: no form with the request → readable summary, never /forms/<entityKey>/published', async () => {
    const published = jest.spyOn(api, 'publishedForm');
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('approval-record')).toBeTruthy();
    expect(published).not.toHaveBeenCalled();
  });

  it('L7: approver reasons show the role name the phone knows, not the role key', async () => {
    const withRole = parseApprovalDetail({
      ...detail,
      steps: [{ ...detail.steps[0]!, approvers: [{ ...detail.steps[0]!.approvers[0]!, reason: { code: 'ROLE_AT_ANCESTOR', params: { roleKey: 'AREA_MANAGER', nodeName: 'Pune Area' } } }] }],
    });
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: withRole, box: 'mine', fetchedAt: 1 });
    (actions.approvalDetail as jest.Mock).mockResolvedValue({ detail: withRole });
    useApp.setState({ bootstrap: { ...perms(MANAGER), roles: [{ key: 'AREA_MANAGER', name: 'Area Manager' }] } });
    render(<ApprovalDetailScreen />);
    const approver = await screen.findByTestId('approver-0-u-2');
    expect(approver).toHaveTextContent(/Area Manager at Pune Area/);
    expect(approver).not.toHaveTextContent(/AREA_MANAGER/);
  });

  it('H2: review mode — a role-bound field the approver cannot fill and the STORED calculated value are shown', async () => {
    const schema = {
      schemaVersion: 1,
      fields: [
        { key: 'item', type: 'text', labels: { en: 'Item' } },
        { key: 'cost', type: 'number', labels: { en: 'Cost' }, visibleIf: { in: ['SALES', { var: '$ctx.roles' }] } },
        { key: 'qty', type: 'number', labels: { en: 'Qty' } },
        { key: 'total', type: 'calculated', labels: { en: 'Total' }, expression: { '*': [{ var: 'qty' }, { var: 'cost' }] } },
        { key: 'mobileNote', type: 'text', labels: { en: 'Phone note' }, visibleIf: { '==': [{ var: '$ctx.channel' }, 'WEB'] } },
      ],
    };
    const withForm = { ...detail, record: { ...detail.record!, data: { item: 'Laptop', cost: 50000, qty: 2, total: 99999 } }, form: { key: 'asset', version: 1, schema } };
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary, detail: withForm, box: 'mine', fetchedAt: 1 });
    (actions.approvalDetail as jest.Mock).mockResolvedValue({ detail: withForm });
    render(<ApprovalDetailScreen />);
    expect(await screen.findByTestId('record-cost')).toHaveTextContent(/50,000/);
    expect(screen.getByTestId('record-total')).toHaveTextContent(/99,999/); // stored, not recomputed (100,000)
    expect(screen.queryByTestId('record-mobileNote')).toBeNull(); // hidden for me AND no stored value
  });
});

describe('Phase 9 simulator run L1: leave and claim requests read like words', () => {
  const leaveData = { userId: '3f2b8c1e-1111-4222-8333-944445555666', userName: 'Rahul Patil', typeCode: 'CASUAL', fromDate: '2026-12-29', toDate: '2026-12-29', periodStart: '2026-12-29', periodEnd: '2026-12-29', days: 1, amount: 1, reason: 'Family', plannedVisits: 2 };
  const leave = {
    ...detail, id: 'apr-l', entityKey: 'leave_request', entityLabels: {}, title: 'Rahul Patil · CASUAL · 2026-12-29–2026-12-29', recordId: 'lr-1', action: 'approve', fromState: 'PENDING', toState: 'APPROVED',
    record: { ...detail.record!, id: 'lr-1', entityKey: 'leave_request', data: leaveData }, form: null,
  } as ApprovalDetail;
  const casual = { id: 'm-c', listKey: 'leave_type', code: 'CASUAL', labels: { en: 'Casual', hi: 'आकस्मिक', mr: 'नैमित्तिक' }, sortOrder: 1, parentCode: null, metadata: null, active: true, version: 1 };
  beforeEach(() => {
    jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => (list === 'leave_type' ? [casual] : []) as never);
  });
  it.each(LANGS)('inbox (%s): leave title with the type label and org dates; core entity word; claim amount with currency', async (lng) => {
    await setLang(lng);
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    const claim = { ...summary, id: 'apr-c', entityKey: 'expense_claim', entityLabels: {}, title: 'CLM-2026-DEMO01 · Rahul Patil', amount: { value: 5400, currency: 'INR' }, box: 'mine' as const };
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([{ ...summaryOf(leave), box: 'mine' }, claim]);
    render(<ApprovalsInbox />);
    const row = await screen.findByTestId('approval-apr-l');
    const day = formatDate('2026-12-29', lng);
    expect(row).toHaveTextContent(contains(`Rahul Patil · ${casual.labels[lng]} · ${day}`)); // sim run 2 L8: one day, once
    expect(row).toHaveTextContent(contains(tr('approvals.coreEntity.leave_request')));
    expect(row).not.toHaveTextContent(/leave_request|CASUAL|2026-12-29/);
    expect(screen.getByTestId('approval-apr-c-amount')).toHaveTextContent(formatMoney(5400, 'INR', lng));
  });
  it.each(LANGS)('backend facts (%s): plain server title, facts line from masters + org dates, entity label from the server', async (lng) => {
    await setLang(lng);
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    const facts = { leaveTypeCode: 'CASUAL', from: '2026-12-29', to: '2026-12-29', date: null, days: 1, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null, number: null };
    const item = { ...summaryOf(leave), title: 'Rahul Patil', facts, entityLabels: { en: 'Leave request', hi: 'छुट्टी अनुरोध', mr: 'रजा विनंती' }, box: 'mine' as const };
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([item]);
    render(<ApprovalsInbox />);
    const row = await screen.findByTestId('approval-apr-l');
    expect(screen.getByTestId('approval-apr-l-facts')).toHaveTextContent(`${casual.labels[lng]} · ${formatDate('2026-12-29', lng)} · ${tr('approvals.facts.days', { count: 1 })}`);
    expect(row).toHaveTextContent(contains(item.entityLabels[lng]));
    expect(row).not.toHaveTextContent(/CASUAL|2026-12-29|leave_request/);
  });
  it('sim run 2 L8: facts AND a server title with raw values — the title is still made readable', async () => {
    await setLang('en');
    jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
    const facts = { leaveTypeCode: 'CASUAL', from: '2026-12-30', to: '2026-12-30', date: null, days: 1, kindCode: null, reasonCode: null, categoryCode: null, purposeCode: null, dueAt: null, number: null };
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([{ ...summaryOf(leave), title: 'CASUAL · 2026-12-30–2026-12-30', facts, box: 'mine' as const }]);
    render(<ApprovalsInbox />);
    const row = await screen.findByTestId('approval-apr-l');
    expect(row).not.toHaveTextContent(/CASUAL|2026-12-30/);
    expect(row).toHaveTextContent(contains(`${casual.labels.en} · ${formatDate('2026-12-30', 'en')}`));
  });
  it('detail: no user-id row, no duplicated period / "Amount 1"; leave type label; readable field names', async () => {
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: summaryOf(leave), detail: leave, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: leave });
    render(<ApprovalDetailScreen />);
    const box = await screen.findByTestId('approval-record-summary');
    expect(screen.queryByTestId('approval-record-userId')).toBeNull();
    expect(screen.queryByTestId('approval-record-amount')).toBeNull();
    expect(screen.queryByTestId('approval-record-periodStart')).toBeNull();
    expect(await screen.findByTestId('approval-record-typeCode')).toHaveProp('accessibilityLabel', `${tr('approvals.field.typeCode')}: Casual`);
    expect(screen.getByTestId('approval-record-plannedVisits')).toHaveProp('accessibilityLabel', `${tr('approvals.field.plannedVisits')}: 2`);
    expect(box).not.toHaveTextContent(/3f2b8c1e|CASUAL/);
  });
  it('simulator round 5 L6: a record without a form says nothing is missing; a claim\'s period and amounts by type in words', async () => {
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: summaryOf(leave), detail: leave, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: leave });
    const first = render(<ApprovalDetailScreen />);
    await screen.findByTestId('approval-record-summary');
    expect(screen.queryByText(tr('approvals.recordWithoutForm'))).toBeNull();
    first.unmount();
    const ta = { id: 'm-ta', listKey: 'expense_type', code: 'TA_DA', labels: { en: 'Travel allowance', hi: 'यात्रा भत्ता', mr: 'प्रवास भत्ता' }, sortOrder: 1, parentCode: null, metadata: null, active: true, version: 1 };
    jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => (list === 'expense_type' ? [ta] : []) as never);
    const claimData = { number: 'CLM-1', period: '2026-12-01..2026-12-23', currency: 'INR', totalAmount: 1500, byType: { TA_DA: 1200, LODGING: 300 } };
    const claim = { ...leave, id: 'apr-c', entityKey: 'expense_claim', record: { ...leave.record!, id: 'ec-1', entityKey: 'expense_claim', data: claimData } } as ApprovalDetail;
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: summaryOf(claim), detail: claim, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: claim });
    render(<ApprovalDetailScreen />);
    const box = await screen.findByTestId('approval-record-summary');
    expect(box).not.toHaveTextContent(/2026-12-01|\.\.|TA_DA/);
    expect(screen.getByTestId('approval-record-period')).toHaveTextContent(/1 Dec 2026 – .*23 Dec 2026/);
    await waitFor(() => expect(screen.getByTestId('approval-record-byType')).toHaveTextContent(contains(`Travel allowance: ${formatMoney(1200, 'INR', 'en')}`)));
    expect(screen.getByTestId('approval-record-byType')).toHaveTextContent(contains(`Lodging: ${formatMoney(300, 'INR', 'en')}`));
    expect(screen.queryByText(tr('approvals.moreOnWeb'))).toBeNull();
  });
});

/** Review of cfa6b00 (aa09): rows that are places themselves, with empty coordinates. */
describe('rows with their own lat / lng', () => {
  const n = (en: string) => ({ en, hi: en, mr: en });
  const num = (key: string, more: object = {}) => ({ key, type: 'decimal', labels: n(key), ...more });
  const schema = {
    schemaVersion: 1,
    fields: [
      num('lat'), num('lng'),
      { key: 'stops', type: 'repeat', labels: n('Stops'), minRows: 1, fields: [{ key: 'name', type: 'text', labels: n('Name') }, num('lat', { required: true }), num('lng', { required: true, min: 1 })] },
      { key: 'pure', type: 'repeat', labels: n('Pure'), fields: [num('lat'), num('lng')] },
    ],
  };
  const data = { lat: null, lng: null, stops: [{ name: 'Gate', lat: null, lng: null }, { name: 'Yard', lat: null, lng: null }], pure: [{ lat: null, lng: null }] };
  const plainData = { ...data, spotOf: { name: 'Shed', lat: null, lng: null }, tags: ['a'] };
  const draw = async (record: object, form: unknown, entityKey = 'asset') => {
    const d = { ...detail, entityKey, record: { ...detail.record!, entityKey, positionsHidden: true, ...record }, form } as unknown as typeof detail;
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: { ...summary, entityKey }, detail: d, box: 'mine', fetchedAt: 1 } as never);
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d } as never);
    const v = render(<ApprovalDetailScreen />);
    await screen.findByTestId('approval-record');
    await act(async () => new Promise((r) => setTimeout(r, 30)));
    const card = screen.getByTestId('approval-record');
    expect(card).not.toHaveTextContent(/null|NaN|undefined|\[object/);
    return { v, card };
  };
  it.each(LANGS)('a row that itself is a place, drawn as a form (%s)', async (lng) => {
    await setLang(lng);
    const { card } = await draw({ data }, { key: 'asset', version: 1, schema });
    expect(card).toHaveTextContent(/Gate/);
    expect(card).toHaveTextContent(/Yard/);
    expect(screen.getByTestId('record-pure-row-0')).toBeTruthy();
  });
  it.each([['asset'], ['task'], ['expense_claim'], ['customer'], ['leave_request']])('the same without a form, as a list (%s)', async (key) => {
    const { card } = await draw({ data: plainData }, null, key);
    // W1: a name beside an empty place is no closed place
    expect(card).toHaveTextContent(/Spot of/i);
    expect(screen.getByTestId('approval-record-spotOf').props.accessibilityLabel).not.toContain(tr('forms.geo.hidden'));
  });
  it('read-only, review, and own form with its errors', () => {
    for (const mode of [{ readOnly: true }, { reviewMode: true }, { showErrors: true }]) {
      const v = render(<FormRenderer schema={schema as never} values={data as never} onChange={() => undefined} testIDPrefix="rows" {...mode} />);
      expect(screen.getByTestId('rows')).not.toHaveTextContent(/null|NaN|undefined|\[object/);
      expect(screen.getByTestId('rows-stops-row-1')).toBeTruthy();
      v.unmount();
    }
  });
  it('conflict lines', () => {
    expect(JSON.stringify(recordConflictLines({ entityKey: 'asset', data: { stops: [{ lat: 1, lng: 2 }], lat: 4 } }, { data }, schema as never, 'en'))).not.toMatch(/NaN|undefined|object/);
  });
});

// Emulator round of build 12, F3 (P11-M147): an approver read MISSED_CHECK_OUT, FORGOT_CHECK_OUT and "Details on the web".
describe('codes of the server are said in words, never shown', () => {
  const CODE = /[A-Z][A-Z0-9]*_[A-Z0-9_]+/;
  const NAMES: Record<string, Record<string, { en: string; hi: string; mr: string }>> = {
    attendance_correction_reason: { FORGOT_CHECK_OUT: { en: 'Forgot to check out', hi: 'चेक-आउट भूल गए', mr: 'चेक-आउट विसरलो' } },
    work_type: { FIELD_WORK: { en: 'Field', hi: 'फ़ील्ड', mr: 'फील्ड' } },
    task_category: { SHOP_AUDIT: { en: 'Shop audit', hi: 'दुकान जाँच', mr: 'दुकान तपासणी' } },
    target_type: { ORDER_VALUE: { en: 'Order value', hi: 'ऑर्डर मूल्य', mr: 'ऑर्डर मूल्य' } },
  };
  const open = async (entityKey: string, data: Record<string, unknown>, title = 'Rahul Patil') => {
    jest.spyOn(repos.masters, 'list').mockImplementation(async (k: string) => Object.entries(NAMES[k] ?? {}).map(([code, labels]) => ({ id: code, listKey: k, code, labels, active: true })) as never);
    const d = { ...detail, title, entityKey, entityLabels: {}, record: { ...detail.record!, entityKey, data, title }, form: null } as ApprovalDetail;
    jest.spyOn(repos.approvals, 'get').mockResolvedValue({ summary: summaryOf(d), detail: d, box: 'mine', fetchedAt: 1 });
    jest.spyOn(actions, 'approvalDetail').mockResolvedValue({ detail: d });
    await render(<ApprovalDetailScreen />);
    const box = await screen.findByTestId('approval-record-summary');
    await act(async () => undefined);
    return box;
  };
  const CORRECTION = {
    userId: 'u-1', userName: 'Rahul Patil', date: '2026-12-29', periodStart: '2026-12-29', periodEnd: '2026-12-29', kind: 'MISSED_CHECK_OUT', reasonCode: 'FORGOT_CHECK_OUT',
    requestedCheckInAt: null, requestedCheckOutAt: '2026-12-29T12:40:00.000Z', workTypeCode: null,
    requested: { checkInAt: null, checkOutAt: '2026-12-29T12:40:00.000Z', workTypeCode: null },
    original: { checkInAt: '2026-12-29T03:35:00.000Z', checkOutAt: null, workTypeCode: 'FIELD_WORK', statusCode: 'MISSING_CHECK_OUT' }, remark: 'Battery empty',
  };

  it.each(LANGS)('a correction (%s): kind and reason in words, recorded and requested times said here', async (lng) => {
    await setLang(lng);
    const box = await open('attendance_correction', CORRECTION);
    expect(box).not.toHaveTextContent(CODE);
    expect(box).not.toHaveTextContent(contains(tr('approvals.moreOnWeb')));
    expect(screen.getByTestId('approval-record-kind')).toHaveTextContent(contains(tr('approvals.facts.kind.MISSED_CHECK_OUT')));
    expect(screen.getByTestId('approval-record-reasonCode')).toHaveTextContent(contains(NAMES.attendance_correction_reason!.FORGOT_CHECK_OUT![lng]));
    const original = screen.getByTestId('approval-record-original');
    expect(original).toHaveTextContent(/9:05|09:05/);
    expect(original).toHaveTextContent(contains(NAMES.work_type!.FIELD_WORK![lng]));
    expect(original).not.toHaveTextContent(contains(tr('correction.outTime')));
    expect(screen.getByTestId('approval-record-requested')).toHaveTextContent(/6:10|18:10/);
    for (const again of ['requestedCheckInAt', 'requestedCheckOutAt', 'workTypeCode']) expect(screen.queryByTestId(`approval-record-${again}`)).toBeNull();
    expect(screen.getByTestId('approval-record-remark')).toHaveTextContent(/Battery empty/);
  });

  it('what a person typed stays as typed, also when it looks like a code', async () => {
    await open('attendance_correction', { ...CORRECTION, remark: 'SN_4471' });
    expect(screen.getByTestId('approval-record-remark')).toHaveTextContent(/SN_4471/);
  });

  it.each(LANGS)('a code this app has no name for (%s): said as that, nothing recorded is said too', async (lng) => {
    await setLang(lng);
    const box = await open('attendance_correction', { ...CORRECTION, kind: 'NEW_KIND', reasonCode: 'NEW_REASON', something: 'NEW_THING', original: { checkInAt: null, checkOutAt: null, workTypeCode: null, statusCode: null } });
    expect(box).not.toHaveTextContent(CODE);
    for (const k of ['kind', 'reasonCode', 'something']) expect(screen.getByTestId(`approval-record-${k}`)).toHaveTextContent(contains(tr('common.unknownCode')));
    expect(screen.getByTestId('approval-record-original')).toHaveTextContent(contains(tr('approvals.code.nothing')));
  });

  it.each([
    ['task', { title: 'Check shelf', categoryCode: 'SHOP_AUDIT', evidenceCount: 2 }, 'categoryCode', 'Shop audit'],
    ['target', { typeCode: 'ORDER_VALUE', value: 500, periodKind: 'MONTH' }, 'typeCode', 'Order value'],
    ['target', { typeCode: 'ORDER_VALUE', value: 500, periodKind: 'MONTH' }, 'periodKind', 'Month'],
    ['carry_forward', { action: 'CARRY_FORWARD', date: '2026-12-31', kind: 'PRESENT_NO_VISIT', reason: 'NO_CHECK_IN', remark: null }, 'action', 'Carry forward'],
    ['carry_forward', { action: 'CARRY_FORWARD', date: '2026-12-31', kind: 'PRESENT_NO_VISIT', reason: 'NO_CHECK_IN', remark: null }, 'reason', 'No check-in'],
    ['carry_forward', { action: 'REASSIGN', date: '2026-12-31', kind: 'WAITING', reason: 'X_Y', remark: null }, 'kind', 'Waiting work'],
  ])('%s: %j', async (entity, data, key, words) => {
    const box = await open(entity, data);
    expect(box).not.toHaveTextContent(CODE);
    expect(screen.getByTestId(`approval-record-${key}`)).toHaveTextContent(contains(words));
  });

  it('the title of a target names its type; what somebody typed in a record of the organization stays', async () => {
    await open('target', { typeCode: 'ORDER_VALUE', value: 500 }, 'ORDER_VALUE Jan 2027');
    expect(screen.queryByText(/ORDER_VALUE/)).toBeNull();
    expect(screen.getAllByText(/Order value Jan 2027/).length).toBeGreaterThan(0);
    await screen.unmount();
    expect(await open('asset', { serial: 'SN_4471' })).toHaveTextContent(/SN_4471/);
  });

  it('an unknown status, step of the history or fact has no code either', async () => {
    const { approvalStatusLabel, historyActionLabel, approverReasonText } = jest.requireActual('../ui/approvals') as typeof import('../ui/approvals');
    const { approvalFactParts } = jest.requireActual('../core/approvals') as typeof import('../core/approvals');
    const unknown = tr('common.unknownCode');
    expect([approvalStatusLabel(i18n.t, 'ON_HOLD'), historyActionLabel(i18n.t, 'PUT_ON_HOLD')]).toEqual([unknown, unknown]);
    expect(approverReasonText(i18n.t, { code: 'ROLE_AT_ANCESTOR', params: { roleKey: 'AREA_HEAD', nodeName: 'Pune' } } as never)).not.toMatch(CODE);
    const none = { number: null, leaveTypeCode: null, categoryCode: null, purposeCode: null, kindCode: null, from: null, to: null, date: null, days: null, dueAt: null };
    const fmt = { date: (d: string) => d, dateTime: (d: string) => d, master: () => null, t: (k: string, o?: Record<string, unknown>) => i18n.t(k, o) };
    for (const k of ['leaveTypeCode', 'categoryCode', 'purposeCode', 'kindCode']) expect(approvalFactParts({ ...none, [k]: 'NEW_CODE' } as never, fmt as never)).toEqual([unknown]);
  });
  it.each(['en', 'hi', 'mr'])('a record type that came back as its key (%s) is not shown as the key', async (lang) => {
    await i18n.changeLanguage(lang);
    const said = approvalTransitionText(i18n.t, { entity: 'shop_audit', action: 'Submit', from: null, to: null } as never);
    expect(said).not.toContain('shop_audit');
    expect(said).toContain(i18n.t('common.unknownCode'));
    await i18n.changeLanguage('en');
  });
});
