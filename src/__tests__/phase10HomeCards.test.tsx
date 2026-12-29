/**
 * PHASE10 (audit P10-S2): Home cards — due tasks, pending claims, leave balance, team now, pending approvals. Module and
 * permission decide which show; each has loading, empty, error (own Retry) and offline states and opens its screen.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, smallTouchTargets, unlabelledButtons } from '../testing/screenMatrix';
import { actions, IDLE_TRACKER, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import { taskRecordSchema } from '../core/fieldwork/contract';
import { teamSummarySchema } from '../core/team/reads';
import { visibleHomeCards } from '../ui/navItems';
import HomeScreen from '../app/(app)/(tabs)/index';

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
let mockUuidN = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${++mockUuidN}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

const { router } = jest.requireMock('expo-router') as { router: { navigate: jest.Mock; push: jest.Mock } };
const PERMS = [
  'task.record.view', 'task.record.execute', 'exp.claim.view', 'exp.claim.submit', 'leave.request.create', 'leave.request.view', 'att.record.view', 'gps.live.view',
  'approval.inbox.view', 'portal.mobile.access', 'visit.record.view',
];
const MODULES = ['tasks', 'expenses', 'attendance', 'approvals', 'visits', 'gps_tracking', 'customers'];
const boot = (over: Record<string, unknown> = {}): Bootstrap =>
  ({ ...demoBootstrap, modules: MODULES, permissions: PERMS, team: { hasTeam: true, directCount: 2, subtreeCount: 2 }, ...over }) as unknown as Bootstrap;
const row = (id: string, record: Record<string, unknown>) => ({ id, record: { id, ...record } }) as never;
const soon = new Date().toISOString();
const TASKS = [
  row('t1', { title: 'A', dueAt: '2020-01-01T05:00:00Z', statusCategory: 'OPEN' }),
  row('t2', { title: 'B', dueAt: soon, statusCategory: 'IN_PROGRESS' }),
  row('t3', { title: 'C', dueAt: '2020-01-01T05:00:00Z', statusCategory: 'DONE' }),
  row('t4', { title: 'D', dueAt: '2099-01-01T05:00:00Z', statusCategory: 'OPEN' }),
];
const CLAIMS = [
  row('c1', { statusCategory: 'OPEN', totalAmount: 100, currency: 'INR' }),
  row('c2', { statusCategory: 'IN_PROGRESS', totalAmount: 250.5, currency: 'INR' }),
  row('c3', { statusCategory: 'DONE', totalAmount: 999, currency: 'INR' }),
];
const LEAVE = { year: 2026, balances: [{ typeCode: 'CL', typeLabels: { en: 'Casual leave' }, available: 4.5 }], types: [], requests: [] };
const TEAM = teamSummarySchema.parse({ generatedAt: soon, total: 3, attendance: { checkedIn: 1, onBreak: 0, checkedOut: 1, notCheckedIn: 1, late: 0 }, tracking: null, visits: { planned: 9, done: 4, missed: 0, inProgress: 0 }, tasks: { overdue: 0 }, exceptions: { open: 1 } });
const cached = (data: unknown) => ({ cached: { data, fetchedAt: Date.now() } }) as never;
const failed = (code: string) => ({ cached: null, error: new ApiError(code as never, code, false) }) as never;
let records: Record<string, never[]>;

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  router.navigate.mockClear();
  mockScheme = 'light';
  records = { task: TASKS, expense_claim: CLAIMS };
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), me: null, counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 } });
  jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([]);
  jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
  jest.spyOn(repos.fieldRecords, 'list').mockImplementation(async (e: string) => records[e] ?? []);
  jest.spyOn(actions, 'myLeave').mockResolvedValue(cached(LEAVE));
  jest.spyOn(actions, 'teamSummary').mockResolvedValue(cached(TEAM));
  jest.spyOn(actions, 'refreshApprovals').mockResolvedValue({ ok: true });
  jest.spyOn(actions, 'approvalCount').mockResolvedValue(cached({ mine: 1, delegated: 0, overdue: 0 }));
  jest.spyOn(repos.approvals, 'list').mockResolvedValue([{ id: 'a1', status: 'PENDING', box: 'mine' }, { id: 'a2', status: 'APPROVED', box: 'mine' }] as never);
});
afterAll(() => i18n.changeLanguage('en'));

describe('tracking is off', () => {
  afterEach(() => useApp.setState({ tracker: IDLE_TRACKER }));
  it.each(['en', 'hi', 'mr'])('P10-MS22 (%s): simulated positions refused: Home says why and opens the Permission centre', async (lang) => {
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
    useApp.setState({ tracker: { ...IDLE_TRACKER, reason: 'SIMULATION_REFUSED' } });
    render(<HomeScreen />);
    const card = await screen.findByTestId('home-tracking-off');
    const text = i18n.t('tracking.reason.SIMULATION_REFUSED');
    expect(card).toHaveTextContent(text);
    expect(card.props.accessibilityLabel).toBe(text);
    expect(rawKeysOnScreen()).toEqual([]);
    fireEvent.press(card);
    expect(router.push).toHaveBeenCalledWith('/(app)/permissions');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });
  it('an ordinary reason (not checked in) shows no warning', async () => {
    useApp.setState({ tracker: { ...IDLE_TRACKER, reason: 'NOT_CHECKED_IN' } });
    render(<HomeScreen />);
    expect(await screen.findByTestId('home-tasks-overdue')).toBeTruthy();
    expect(screen.queryByTestId('home-tracking-off')).toBeNull();
  });
});

describe('which cards show', () => {
  it('module, permission and team decide', () => {
    expect(visibleHomeCards(boot())).toEqual(['team', 'approvals', 'tasks', 'claims', 'leave']);
    expect(visibleHomeCards(boot({ team: { hasTeam: false, directCount: 0, subtreeCount: 0 } }))).not.toContain('team');
    expect(visibleHomeCards(boot({ modules: ['visits', 'attendance'] }))).toEqual(['team', 'leave']);
    expect(visibleHomeCards(boot({ permissions: ['portal.mobile.access', 'task.record.execute'] }))).toEqual(['tasks']);
    expect(visibleHomeCards(null)).toEqual([]);
  });
  it('a card that is not allowed neither shows nor loads', async () => {
    useApp.setState({ bootstrap: boot({ permissions: ['portal.mobile.access', 'task.record.execute'] }) });
    render(<HomeScreen />);
    expect(await screen.findByTestId('home-tasks-overdue')).toBeTruthy();
    for (const id of ['home-claims', 'home-leave', 'home-team', 'home-approvals']) expect(screen.queryByTestId(id)).toBeNull();
    expect(actions.teamSummary).not.toHaveBeenCalled();
    expect(actions.approvalCount).not.toHaveBeenCalled();
  });
});

describe('figures', () => {
  it('counts due work, open claims with their sum, balances, team and waiting requests', async () => {
    render(<HomeScreen />);
    expect(within(await screen.findByTestId('home-tasks-overdue')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('home-tasks-today')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('home-claims-count')).getByText('2')).toBeTruthy();
    expect(within(screen.getByTestId('home-claims-sum-INR')).getByText(/350\.50/)).toBeTruthy();
    expect(within(await screen.findByTestId('home-leave-CL')).getByText('4.5')).toBeTruthy();
    expect(within(screen.getByTestId('home-team-checkedIn')).getByText('1 of 3')).toBeTruthy();
    expect(within(screen.getByTestId('home-team-exceptions')).getByText('1')).toBeTruthy();
    expect(within(screen.getByTestId('home-team-visits')).getByText('4 · 9 planned')).toBeTruthy(); // older server: no "of"
    expect(screen.queryByTestId('home-team-offline')).toBeNull(); // no tracking permission: no line, not 0
    expect(within(await screen.findByTestId('home-approvals-waiting')).getByText('1')).toBeTruthy();
    expect(screen.getByTestId('home-leave').props.accessibilityLabel).toBe('Leave balance, Casual leave 4.5');
  });
  it('review of 0b6ee8c #4: a change of role or scope while Home is open asks the team figures again', async () => {
    render(<HomeScreen />);
    await screen.findByTestId('home-team-checkedIn');
    const n = jest.mocked(actions.teamSummary).mock.calls.length;
    const b = useApp.getState().bootstrap!;
    await act(async () => useApp.setState({ bootstrap: { ...b, authzVersion: (b.authzVersion ?? 0) + 1 } }));
    expect(jest.mocked(actions.teamSummary).mock.calls.length).toBeGreaterThan(n);
  });
  it('backend 3e8f562: team visits done = planned done of planned, unplanned apart', async () => {
    jest.mocked(actions.teamSummary).mockResolvedValue(cached({ ...TEAM, visits: { ...TEAM.visits!, done: 6, plannedDone: 4, unplannedDone: 2 } }));
    render(<HomeScreen />);
    expect(within(await screen.findByTestId('home-team-visits')).getByText('4 of 9 planned · +2 unplanned')).toBeTruthy();
  });
  it.each([
    ['home-tasks', '/(app)/tasks'], ['home-claims', '/(app)/expenses'], ['home-leave', '/(app)/leave'], ['home-team', '/(app)/(tabs)/team'], ['home-approvals', '/(app)/approvals'],
  ])('%s opens %s', async (id, href) => {
    render(<HomeScreen />);
    await screen.findByTestId('home-leave-CL');
    fireEvent.press(screen.getByTestId(id));
    expect(router.navigate).toHaveBeenCalledWith(href);
  });
});

describe('review 2 no. 14: little work', () => {
  it('approvals: one count from the server (over what the phone holds), never the whole inbox', async () => {
    jest.spyOn(actions, 'approvalCount').mockResolvedValue(cached({ mine: 120, delegated: 3, overdue: 0 }));
    render(<HomeScreen />);
    await waitFor(() => expect(within(screen.getByTestId('home-approvals-waiting')).getByText('120')).toBeTruthy());
    expect(actions.refreshApprovals).not.toHaveBeenCalled();
  });
  it('records are read and parsed once per change of local data, not per Home render, and never with the outbox', async () => {
    const outbox = jest.spyOn(actions, 'fieldRecordsWithSync');
    const parse = jest.spyOn(taskRecordSchema, 'safeParse');
    render(<HomeScreen />);
    await screen.findByTestId('home-tasks-overdue');
    const reads = jest.mocked(repos.fieldRecords.list).mock.calls.length;
    const parsed = parse.mock.calls.length;
    expect(parsed).toBeGreaterThan(0);
    for (let n = 1; n < 4; n++) await act(async () => useApp.setState({ counts: { pending: n, failed: 0, conflicts: 0, blocked: 0, held: 0 } })); // Home renders again
    expect(parse.mock.calls.length).toBe(parsed);
    expect(jest.mocked(repos.fieldRecords.list).mock.calls.length).toBe(reads);
    expect(outbox).not.toHaveBeenCalled();
  });
});

describe('states', () => {
  it('loading, then empty', async () => {
    records = {};
    let done: (v: never) => void = () => undefined;
    jest.spyOn(actions, 'myLeave').mockReturnValue(new Promise((r) => { done = r as never; }) as never);
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([]);
    jest.spyOn(actions, 'approvalCount').mockResolvedValue(cached({ mine: 0, delegated: 0, overdue: 0 }));
    jest.spyOn(actions, 'teamSummary').mockResolvedValue(cached({ ...TEAM, total: 0 }));
    render(<HomeScreen />);
    expect((await screen.findByTestId('home-leave-caption')).props.children).toBe('Loading…');
    await act(async () => done(cached({ ...LEAVE, balances: [] })));
    expect(screen.getByText('No Leave balance yet.')).toBeTruthy();
    expect(screen.getByText('Nothing is due today.')).toBeTruthy();
    expect(screen.getByText('No pending Claims.')).toBeTruthy();
    expect(screen.getByText('Nothing waits for your decision.')).toBeTruthy();
    expect(screen.getByText('No one in your Team yet.')).toBeTruthy();
  });
  it('an error stays in its card, with Retry; the other cards still show', async () => {
    const leave = jest.spyOn(actions, 'myLeave').mockResolvedValue(failed('INTERNAL_ERROR'));
    jest.spyOn(repos.approvals, 'list').mockResolvedValue([]);
    jest.spyOn(actions, 'approvalCount').mockResolvedValue(failed('INTERNAL_ERROR'));
    render(<HomeScreen />);
    expect(await screen.findByTestId('home-leave-error')).toBeTruthy();
    expect(await screen.findByTestId('home-approvals-error')).toBeTruthy();
    expect(screen.getByTestId('home-tasks-overdue')).toBeTruthy();
    leave.mockResolvedValue(cached(LEAVE));
    fireEvent.press(screen.getByTestId('home-leave-retry'));
    expect(await screen.findByTestId('home-leave-CL')).toBeTruthy();
  });
  it('a failed local read says so and can be tried again', async () => {
    const read = jest.spyOn(repos.fieldRecords, 'list').mockRejectedValue(new Error('locked'));
    render(<HomeScreen />);
    expect(await screen.findByTestId('home-tasks-error')).toBeTruthy();
    read.mockImplementation(async (e: string) => records[e] ?? []);
    fireEvent.press(screen.getByTestId('home-tasks-retry'));
    expect(await screen.findByTestId('home-tasks-overdue')).toBeTruthy();
  });
  it('offline: local figures stay, kept copies say "as of", no copy says to connect', async () => {
    useApp.setState({ online: false });
    const offline = new ApiError('NETWORK_ERROR', 'Offline', true);
    jest.spyOn(actions, 'myLeave').mockResolvedValue({ cached: { data: LEAVE, fetchedAt: Date.now() }, error: offline } as never);
    jest.spyOn(actions, 'teamSummary').mockResolvedValue({ cached: null, error: offline } as never);
    jest.spyOn(actions, 'approvalCount').mockResolvedValue({ cached: null, error: offline } as never); // the inbox on the phone counts
    render(<HomeScreen />);
    expect(await screen.findByTestId('home-leave-note')).toBeTruthy();
    expect(screen.getByTestId('home-tasks-overdue')).toBeTruthy();
    expect(screen.getByTestId('home-approvals-note')).toBeTruthy();
    expect(screen.getByText('You are offline. This opens once you are connected.')).toBeTruthy();
    expect(actions.refreshApprovals).not.toHaveBeenCalled();
  });
  it.each(MATRIX)('%s / %s: no raw keys, labelled, large enough targets', async (lng, scheme) => {
    mockScheme = scheme;
    await act(async () => void (await i18n.changeLanguage(lng)));
    render(<HomeScreen />);
    await screen.findByTestId('home-leave-CL');
    await waitFor(() => expect(screen.getByTestId('home-team-checkedIn')).toBeTruthy());
    expect(rawKeysOnScreen()).toEqual([]);
    expect(unlabelledButtons()).toEqual([]);
    expect(smallTouchTargets()).toEqual([]);
  });
});

describe('simulator round 4 L1: the Planned tile counts planned visits only', () => {
  const visit = (i: number, over: Record<string, unknown> = {}) => ({
    id: `v${i}`, customerId: `c${i}`, plannedDate: '2026-12-22', sequence: i, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
    checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED', customerName: `Shop ${i}`, customerAddress: null, ...over,
  });
  it('12 planned + 2 unplanned: the tile says 12, as the card does (never 14)', async () => {
    const visits = [...Array.from({ length: 12 }, (_, i) => visit(i + 1)), visit(13, { sequence: null, source: 'UNPLANNED', status: 'COMPLETED' }), visit(14, { sequence: null, source: 'UNPLANNED' })];
    jest.spyOn(repos.visits, 'listForDate').mockResolvedValue(visits as never);
    render(<HomeScreen />);
    const tile = await screen.findByTestId('stat-planned');
    await waitFor(() => expect(tile).toHaveTextContent(/12/));
    expect(tile).not.toHaveTextContent(/14/);
  });
});
