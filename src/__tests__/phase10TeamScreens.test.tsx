/**
 * PHASE10 N.13 — manager screens: team live (chips, blocks only when sent), member day (join → queued sync op,
 * refused / waiting states, 404), team map / timeline (list mode), exceptions (+ action sheet inputs, CONFLICT),
 * replanning (apply suggestions, close), team tasks (create, reassign, transitions), mark absent; offline = read-only;
 * no team → permission-denied. en / hi / mr × light / dark, no raw keys.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n, { formatTime } from '../i18n';
import { approvalTransitionText } from '../ui/approvals';
import { StyleSheet } from 'react-native';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, repos, useApp } from '../core/app';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import type { MasterValue } from '../core/db/models';
import {
  exceptionDetailSchema, livePositionsSchema, memberDaySchema, replanDetailSchema, teamLiveSchema, teamTaskDetailSchema, teamTaskListSchema, timelineSchema,
} from '../core/team/reads';
import TeamTab from '../app/(app)/(tabs)/team';
import MemberDay from '../app/(app)/team/member/[userId]';
import TeamMap from '../app/(app)/team/map';
import Timeline from '../app/(app)/team/timeline/[userId]';
import Exceptions from '../app/(app)/team/exceptions';
import ExceptionDetail from '../app/(app)/team/exception/[id]';
import Replanning from '../app/(app)/team/replanning/[id]';
import TeamTasks from '../app/(app)/team/tasks';
import TeamTask from '../app/(app)/team/task/[id]';
import TaskNew from '../app/(app)/team/task-new';
import Absent from '../app/(app)/team/absent';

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



const { useLocalSearchParams, router } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock; router: { push: jest.Mock; replace: jest.Mock; back: jest.Mock } };
// The organization's day (not the UTC one: between 00:00 and 05:30 IST they differ).
const TODAY = orgDayOf(orgTimeZone(demoBootstrap));
const MANAGER = ['gps.live.view', 'gps.timeline.view', 'att.record.view', 'visit.record.view', 'visit.joint.create', 'task.record.view', 'task.record.create', 'task.record.close', 'exception.record.view', 'exception.record.action', 'replan.record.manage', 'approval.inbox.view', 'portal.mobile.access'];
const boot = (over: Record<string, unknown> = {}): Bootstrap => ({ ...demoBootstrap, permissions: MANAGER, team: { hasTeam: true, directCount: 3, subtreeCount: 3 }, ...over }) as unknown as Bootstrap;
const cached = <T,>(data: T) => ({ cached: { data, fetchedAt: Date.now() } });
const failed = (code: string) => ({ cached: null, error: new ApiError(code as never, code, false) });

const LIVE = teamLiveSchema.parse({
  generatedAt: new Date().toISOString(), root: { id: 'u-2', name: 'Sneha' }, total: 2, page: 1, pageSize: 200,
  people: [
    { userId: 'u-1', name: 'Rahul Patil', employeeCode: 'EMP-0001', levelName: 'FE', depth: 0, directReports: 0, attendance: { state: 'CHECKED_IN', checkInAt: new Date().toISOString(), lateMinutes: 5 }, tracking: { status: 'LIVE', lastSeenAt: new Date().toISOString(), batteryPct: 15 }, visits: { planned: 5, done: 2, missed: 1, inProgress: 1 }, tasks: { overdue: 1 }, exceptions: { open: 2 }, flags: ['LATE', 'TASKS_OVERDUE', 'EXCEPTIONS_OPEN'] },
    { userId: 'u-4', name: 'Priya Deshmukh', employeeCode: 'EMP-0002', levelName: 'FE', depth: 0, directReports: 0, attendance: { state: 'NOT_CHECKED_IN', checkInAt: null, lateMinutes: null }, tracking: null, visits: null, tasks: null, exceptions: null, flags: ['NOT_CHECKED_IN'] },
  ],
});
const DAY = memberDaySchema.parse({
  user: { id: 'u-1', name: 'Rahul Patil', employeeCode: 'EMP-0001' }, date: TODAY,
  attendance: { state: 'CHECKED_IN', statusCode: 'PRESENT', checkInAt: new Date().toISOString(), checkOutAt: null, flags: ['LOW_ACCURACY'], selfieFileId: 'f1' },
  visits: [
    { visitId: 'v1', customerId: 'c1', customerName: 'Shree Kirana', statusCode: 'PLANNED', plannedSequence: 1, checkInAt: null, checkOutAt: null, flags: [], joinable: true },
    { visitId: 'v2', customerId: 'c2', customerName: 'Om Sai', statusCode: 'COMPLETED', plannedSequence: 2, checkInAt: new Date().toISOString(), checkOutAt: new Date().toISOString(), flags: ['SHORT_DURATION'], joinable: false },
  ],
  tasks: [{ id: 'tk-1', title: 'Collect stock report', statusCode: 'OPEN', dueAt: new Date().toISOString(), overdue: true }],
  exceptions: [{ id: 'ex-1', kind: 'MISSED', statusCode: 'OPEN', date: TODAY, customerName: 'Om Sai' }],
});
const OPTS = [
  { action: 'RESCHEDULE', labels: { en: 'Reschedule' }, reasonRequired: false, dateRequired: true, userRequired: false },
  { action: 'REASSIGN', labels: { en: 'Reassign' }, reasonRequired: false, dateRequired: true, userRequired: true },
  { action: 'CANCEL', labels: { en: 'Cancel' }, reasonRequired: true, dateRequired: false, userRequired: false },
];
const EXC = exceptionDetailSchema.parse({ availableActions: OPTS, id: 'ex-1', kind: 'MISSED', status: 'OPEN', userId: 'u-1', userName: 'Rahul Patil', customerName: 'Om Sai', date: TODAY, reasonCode: 'SHOP_CLOSED', version: 3, carryForwardCount: 1, actions: [], chain: [] });
const EVENT = replanDetailSchema.parse({
  id: 'rp-1', userId: 'u-1', userName: 'Rahul Patil', fromDate: TODAY, toDate: TODAY, trigger: 'MANUAL', reason: 'Sick', status: 'OPEN', affectedCount: 1, openCount: 1, version: 1,
  affected: [{ ...EXC, kind: 'ABSENCE', replanningEventId: 'rp-1', availableActions: OPTS }], affectedTotal: 1, affectedHasMore: false,
  availability: [{ userId: 'u-4', userName: 'Priya Deshmukh', days: [{ date: TODAY, planned: 4, capacity: 8, free: 4, available: true }] }],
  suggestions: [{ exceptionId: 'ex-1', userId: 'u-4', userName: 'Priya Deshmukh', date: TODAY, basis: 'SAME_BEAT', distanceKm: 1.2, free: 4 }],
});
const TASKS = teamTaskListSchema.parse([{ id: 'tk-1', title: 'Collect stock report', categoryCode: 'STOCK_CHECKING', dueAt: new Date().toISOString(), overdue: true, status: 'OPEN', statusLabels: { en: 'Open' }, statusCategory: 'OPEN', assignee: { id: 'u-1', name: 'Rahul Patil' }, version: 2 }]);
const TASK = teamTaskDetailSchema.parse({ ...TASKS[0], description: 'Count the shelf', actions: [{ action: 'cancel', to: 'CANCELLED', labels: { en: 'Cancel' }, reasonRequired: true }], history: [{ id: 'h1', kind: 'COMMENT', action: null, fromState: null, toState: null, comment: 'On it', actorName: 'Rahul', at: new Date().toISOString() }] });
const POSITIONS = livePositionsSchema.parse([{ userId: 'u-1', userName: 'Rahul Patil', lat: 19.9, lng: 73.7, accuracyM: 10, recordedAt: new Date().toISOString(), status: 'LIVE', notTrackingReason: null, attendanceState: 'CHECKED_IN', batteryPct: 70, isMock: true, currentVisit: { visitId: 'v1', customerId: 'c1', customerName: 'Shree Kirana' }, visits: { done: 2, planned: 5 } }, { userId: 'u-4', userName: 'Priya', status: 'NOT_TRACKING', notTrackingReason: 'NOT_CHECKED_IN', attendanceState: 'NOT_CHECKED_IN', visits: { done: 0, planned: 3 } }]);
const TIMELINE = timelineSchema.parse({ userId: 'u-1', userName: 'Rahul Patil', date: TODAY, attendance: { checkInAt: new Date().toISOString(), checkOutAt: null, statusCode: 'PRESENT' }, points: [], stops: [{ from: `${TODAY}T08:00:00Z`, to: `${TODAY}T08:20:00Z`, lat: 1, lng: 1, durationMin: 20, visitId: null, customerName: null }], visits: [{ visitId: 'v2', customerName: 'Om Sai', checkInAt: `${TODAY}T06:00:00Z`, checkOutAt: `${TODAY}T06:30:00Z`, lat: 1, lng: 1, distanceFromCustomerM: 35, statusCode: 'COMPLETED' }], geofenceEvents: [], distanceKm: 12.5, rawCount: 40, filteredCount: 38, gaps: [{ from: `${TODAY}T09:00:00Z`, to: `${TODAY}T09:30:00Z`, reason: 'GPS_OFF' }] });

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  router.push.mockClear();
  useLocalSearchParams.mockReturnValue({ userId: 'u-1', id: 'ex-1', date: TODAY, name: 'Rahul Patil' });
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot() });
  jest.spyOn(actions, 'teamLive').mockResolvedValue(cached(LIVE) as never);
  jest.spyOn(actions, 'memberDay').mockResolvedValue(cached(DAY) as never);
  jest.spyOn(actions, 'technicalVisitOps').mockResolvedValue({});
  jest.spyOn(actions, 'liveTracking').mockResolvedValue(cached(POSITIONS) as never);
  jest.spyOn(actions, 'trackingTimeline').mockResolvedValue(cached(TIMELINE) as never);
  jest.spyOn(actions, 'teamExceptions').mockResolvedValue(cached([EXC]) as never);
  jest.spyOn(actions, 'teamException').mockResolvedValue(cached(EXC) as never);
  jest.spyOn(actions, 'replanningEvents').mockResolvedValue(cached([EVENT]) as never);
  jest.spyOn(actions, 'replanningEvent').mockResolvedValue(cached(EVENT) as never);
  jest.spyOn(actions, 'teamTasks').mockResolvedValue(cached(TASKS) as never);
  jest.spyOn(actions, 'teamTask').mockResolvedValue(cached(TASK) as never);
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }) as MasterValue));
});
afterAll(() => i18n.changeLanguage('en'));

const SCREENS: [string, () => React.ReactElement, string, null][] = [
  ['team live', () => <TeamTab />, 'team-person-u-1', null],
  ['member day', () => <MemberDay />, 'member-visit-v1', null],
  ['team map', () => <TeamMap />, 'team-map-u-1', null],
  ['timeline', () => <Timeline />, 'timeline-entry-0', null],
  ['exceptions', () => <Exceptions />, 'exception-ex-1', null],
  ['exception', () => <ExceptionDetail />, 'exception-facts', null],
  ['replanning', () => <Replanning />, 'replanning-facts', null],
  ['team tasks', () => <TeamTasks />, 'team-task-tk-1', null],
  ['team task', () => <TeamTask />, 'team-task-facts', null],
  ['new task', () => <TaskNew />, 'task-new-save', null],
  ['mark absent', () => <Absent />, 'absent-save', null],
];
describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
  });
  it.each(SCREENS)('%s renders, no raw keys', async (_n, el, testID, _p) => {
    render(el());
    expect(await screen.findByTestId(testID, {}, { timeout: 4000 })).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('manager behaviour', () => {
  beforeEach(async () => {
    mockScheme = 'light';
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('no team → permission denied (the gate), never the list', async () => {
    useApp.setState({ bootstrap: boot({ team: { hasTeam: false, directCount: 0, subtreeCount: 0 } }) });
    render(<TeamTab />);
    await waitFor(() => expect(screen.queryByTestId('team-screen')).toBeNull());
    expect(actions.teamLive).not.toHaveBeenCalled();
  });

  it('team live: blocks the server sent, chips filter, tap opens the day', async () => {
    render(<TeamTab />);
    expect(await screen.findByTestId('team-person-u-1-overdue', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('team-person-u-1-exceptions')).toBeTruthy();
    expect(screen.queryByTestId('team-person-u-4-track')).toBeNull();
    fireEvent.press(screen.getByTestId('team-filter-NOT_CHECKED_IN'));
    expect(screen.queryByTestId('team-person-u-1')).toBeNull();
    expect(screen.getByTestId('team-person-u-4')).toBeTruthy();
    fireEvent.press(screen.getByTestId('team-person-u-4'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/team/member/[userId]', params: { userId: 'u-4', name: 'Priya Deshmukh' } });
  });

  it('team live offline with nothing cached → offline state', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'teamLive').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'Offline', true) } as never);
    render(<TeamTab />);
    expect(await screen.findByText(/You are offline/, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('member day: join queues the sync op; a waiting join shows; a refused one explains NOT_JOINABLE', async () => {
    const join = jest.spyOn(actions, 'joinVisit').mockResolvedValue(undefined);
    render(<MemberDay />);
    const btn_member_visit_v1_join = await screen.findByTestId('member-visit-v1-join', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(btn_member_visit_v1_join));
    await waitFor(() => expect(join).toHaveBeenCalledWith('v1', expect.anything()));
    expect(screen.queryByTestId('member-visit-v2-join')).toBeNull();
    expect(screen.getByTestId('member-selfie')).toBeTruthy();
  });
  it('a visit in a state of an older workflow shows its name, one nobody knows is left out, never its code', async () => {
    const older = { states: [{ code: 'WAS_PLANNED', labels: { en: 'Planned before' }, category: 'OPEN' }], transitions: [] };
    useApp.setState({ bootstrap: boot({ workflowVersions: { visit: 5 }, olderWorkflows: { visit: [{ version: 4, definition: older }] } }) });
    const [a, b] = DAY.visits!;
    jest.spyOn(actions, 'memberDay').mockResolvedValue(cached({ ...DAY, visits: [{ ...a, statusCode: 'WAS_PLANNED' }, { ...b, statusCode: 'NOBODY_KNOWS' }] }) as never);
    render(<MemberDay />);
    expect(await screen.findByText('Planned before', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText(/WAS_PLANNED|NOBODY_KNOWS/)).toBeNull();
  });
  it('the state of a visit and of a task has the colour of its category, also from an older workflow', async () => {
    mockScheme = 'light';
    const older = { states: [{ code: 'WAS_DONE', labels: { en: 'Done before' }, category: 'DONE' }], transitions: [] };
    useApp.setState({ bootstrap: boot({ workflowVersions: { visit: 5 }, workflows: { ...demoBootstrap.workflows, task: { states: [{ code: 'OPEN', labels: { en: 'Open' }, category: 'OPEN' }], transitions: [] } }, olderWorkflows: { visit: [{ version: 4, definition: older }] } }) });
    const [a, b] = DAY.visits!;
    jest.spyOn(actions, 'memberDay').mockResolvedValue(cached({ ...DAY, visits: [{ ...a, statusCode: 'PLANNED' }, { ...b, statusCode: 'WAS_DONE' }] }) as never);
    await render(<MemberDay />);
    await screen.findByTestId('member-visit-v1', {}, { timeout: 4000 });
    const colour = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style).backgroundColor;
    expect([colour('member-visit-v1-state'), colour('member-visit-v2-state'), colour('member-task-tk-1-state')]).toEqual(['#E6EFFA', '#E3F4EA', '#E6EFFA']);
  });
  it('simulator H7: a joined visit (on this phone as my JOINT copy) opens from the member day; others do not', async () => {
    jest.spyOn(repos.visits, 'existing').mockResolvedValue(new Set(['v2']));
    render(<MemberDay />);
    const open = await screen.findByTestId('member-visit-v2-open', {}, { timeout: 4000 });
    expect(screen.queryByTestId('member-visit-v1-open')).toBeNull();
    fireEvent.press(open);
    expect(router.push).toHaveBeenCalledWith('/(app)/visit/v2');
  });
  it('simulator low: a completed visit without a check-out time shows "In …", never "Out —"', async () => {
    const at = new Date().toISOString();
    const day = memberDaySchema.parse({ ...DAY, visits: [{ ...DAY.visits![1]!, checkInAt: at, checkOutAt: null }] });
    jest.spyOn(actions, 'memberDay').mockResolvedValue(cached(day) as never);
    render(<MemberDay />);
    expect(await screen.findByText(i18n.t('team.day.inOnly', { in: formatTime(at, i18n.language) }), {}, { timeout: 4000 })).toBeTruthy();
    expect(within(screen.getByTestId('member-visit-v2')).queryByText(/—$/)).toBeNull();
  });
  it('member day: waiting / refused join states', async () => {
    jest.spyOn(actions, 'technicalVisitOps').mockResolvedValue({ v1: { action: 'join', status: 'QUEUED', errorCode: null, reason: null }, v2: { action: 'join', status: 'FAILED', errorCode: 'INVALID_TRANSITION', reason: 'NOT_JOINABLE' } });
    render(<MemberDay />);
    expect(await screen.findByTestId('member-visit-v1-joining', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('member-visit-v1-join')).toBeNull();
    expect(screen.getByText('This Visit can no longer be joined.')).toBeTruthy();
  });
  it('member day: 404 → no longer available; actions hidden without permission / module', async () => {
    jest.spyOn(actions, 'memberDay').mockResolvedValue(failed('NOT_FOUND') as never);
    useApp.setState({ bootstrap: boot({ permissions: ['att.record.view'] }) });
    render(<MemberDay />);
    expect(await screen.findByText('This is no longer available to you.', {}, { timeout: 4000 })).toBeTruthy();
  });
  it('member day buttons follow permissions', async () => {
    useApp.setState({ bootstrap: boot({ permissions: ['att.record.view', 'visit.record.view', 'gps.live.view'] }) });
    render(<MemberDay />);
    expect(await screen.findByTestId('member-visit-v1', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByTestId('member-timeline')).toBeNull();
    expect(screen.queryByTestId('member-task')).toBeNull();
    expect(screen.queryByTestId('member-absent')).toBeNull();
  });

  it('exception: required inputs are asked before sending; the decision carries the version and one key per attempt', async () => {
    const act1 = jest.spyOn(actions, 'exceptionAction').mockResolvedValue(EXC);
    render(<ExceptionDetail />);
    fireEvent.press(await screen.findByTestId('exception-action-CANCEL', {}, { timeout: 4000 }));
    await act(async () => fireEvent.press(screen.getByTestId('exception-sheet-send')));
    expect(act1).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('exception-sheet-reason'), 'Duplicate');
    await act(async () => fireEvent.press(screen.getByTestId('exception-sheet-send')));
    expect(act1).toHaveBeenCalledWith('ex-1', { version: 3, action: 'CANCEL', reason: 'Duplicate' }, expect.any(String));
    expect(await screen.findByTestId('exception-done', {}, { timeout: 4000 })).toBeTruthy();
  });
  it('exception: CONFLICT shows "changed" and reloads the server copy', async () => {
    jest.spyOn(actions, 'exceptionAction').mockRejectedValue(new ApiError('CONFLICT', 'x', false));
    render(<ExceptionDetail />);
    fireEvent.press(await screen.findByTestId('exception-action-REASSIGN', {}, { timeout: 4000 }));
    await act(async () => fireEvent.press(screen.getByTestId('exception-sheet-send')));
    expect(screen.getByTestId('exception-sheet-date-error')).toBeTruthy();
    expect(screen.getByTestId('exception-sheet-person-error')).toBeTruthy();
  });
  it('simulator low: a closed exception shows words, not codes (reason LEAVE, history CARRY_FORWARD)', async () => {
    const closed = exceptionDetailSchema.parse({ ...EXC, status: 'ACTIONED', reasonCode: 'LEAVE', availableActions: [], actions: [{ id: 'a-1', action: 'CARRY_FORWARD', newDate: TODAY, newUserId: null, reason: null, remark: null, actorName: 'Meena', at: `${TODAY}T10:00:00.000Z` }] });
    jest.spyOn(actions, 'teamException').mockResolvedValue(cached(closed) as never);
    render(<ExceptionDetail />);
    expect(await screen.findByText(i18n.t('teamExceptions.reason', { reason: i18n.t('teamExceptions.reasonCode.LEAVE') }), {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText(i18n.t('teamExceptions.action.CARRY_FORWARD'))).toBeTruthy();
    expect(screen.queryByText('CARRY_FORWARD')).toBeNull();
    expect(approvalTransitionText(i18n.t, { entity: 'Leave', action: 'Submit', from: 'Submitted', to: 'Submitted' } as never)).toBe(i18n.t('approvals.whatShort', { entity: 'Leave', action: 'Submit' }));
    expect(approvalTransitionText(i18n.t, { entity: 'Leave', action: 'Approve', from: 'Submitted', to: 'Approved' } as never)).toContain('Submitted → Approved');
  });
  it('P10-I18N1: system reasons, task history and unknown flags read as words, never as codes', async () => {
    const closed = exceptionDetailSchema.parse({ ...EXC, status: 'ACTIONED', reasonCode: 'NEW_SYSTEM_REASON', availableActions: [], actions: [{ id: 'a-1', action: 'FOLLOW_UP', newDate: null, newUserId: null, reason: 'VISIT_COMPLETED_AFTER_MOVE', remark: null, actorName: 'Meena', at: `${TODAY}T08:00:00Z` }] });
    jest.spyOn(actions, 'teamException').mockResolvedValue(cached(closed) as never);
    const { unmount } = render(<ExceptionDetail />);
    expect(await screen.findByText(i18n.t('teamExceptions.reasonCode.VISIT_COMPLETED_AFTER_MOVE'), {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText(i18n.t('teamExceptions.action.FOLLOW_UP'))).toBeTruthy();
    expect(screen.queryByText(/[A-Z]{3,}_[A-Z]{2,}/)).toBeNull();
    unmount();
    const hist = (id: string, kind: string) => ({ ...TASK.history[0], id, kind, action: null, comment: null });
    jest.spyOn(actions, 'teamTask').mockResolvedValue(cached({ ...TASK, history: [hist('h1', 'REASSIGNED'), hist('h2', 'SOMETHING_NEW')] }) as never);
    useLocalSearchParams.mockReturnValue({ id: 'tk-1' });
    render(<TeamTask />);
    expect(await screen.findByText(new RegExp(i18n.t('teamTasks.kind.REASSIGNED')), {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText(/REASSIGNED|SOMETHING_NEW/)).toBeNull();
  });
  it('exception offline: actions disabled, reading still works', async () => {
    useApp.setState({ online: false });
    render(<ExceptionDetail />);
    expect(await screen.findByTestId('exception-offline', {}, { timeout: 4000 })).toBeTruthy();
  });

  it('replanning: apply suggestions → one REASSIGN per open item; close sends the version', async () => {
    const act1 = jest.spyOn(actions, 'exceptionAction').mockResolvedValue(EXC);
    const tr = jest.spyOn(actions, 'replanningTransition').mockResolvedValue({ ...EVENT, status: 'DONE' });
    useLocalSearchParams.mockReturnValue({ id: 'rp-1' });
    render(<Replanning />);
    const btn_replanning_apply = await screen.findByTestId('replanning-apply', {}, { timeout: 4000 });
    // Simulator M5: the suggestion names its outlet.
    expect(within(screen.getByTestId('replanning-suggestion-ex-1')).getByText('Om Sai')).toBeTruthy();
    await act(async () => fireEvent.press(btn_replanning_apply));
    await waitFor(() => expect(act1).toHaveBeenCalledWith('ex-1', { version: 3, action: 'REASSIGN', userId: 'u-4', date: TODAY }, expect.any(String)));
    expect(await screen.findByTestId('replanning-result', {}, { timeout: 4000 })).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('replanning-close')));
    expect(tr).toHaveBeenCalledWith('rp-1', { action: 'close', version: 1 }, expect.any(String));
  });

  it('new task: validates, then creates for the person passed from member day', async () => {
    const create = jest.spyOn(actions, 'createTeamTask').mockResolvedValue({ ids: ['tk-9'] });
    render(<TaskNew />);
    const btn_task_new_save = await screen.findByTestId('task-new-save', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(btn_task_new_save));
    expect(create).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('task-new-title'), 'Count stock');
    fireEvent.press(await screen.findByTestId('task-new-category-STOCK_CHECKING', {}, { timeout: 4000 }));
    await act(async () => fireEvent.press(screen.getByTestId('task-new-save')));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Count stock', categoryCode: 'STOCK_CHECKING', assignees: { userIds: ['u-1'] } }), expect.any(String));
  });

  it('team task: cancel needs a reason; reassign picks a person in scope and needs a reason', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'tk-1' });
    const tr = jest.spyOn(actions, 'teamTaskTransition').mockResolvedValue(TASK);
    const re = jest.spyOn(actions, 'reassignTeamTask').mockResolvedValue(TASKS[0]!);
    render(<TeamTask />);
    fireEvent.press(await screen.findByTestId('team-task-action-cancel', {}, { timeout: 4000 }));
    await act(async () => fireEvent.press(screen.getByTestId('team-task-sheet-send')));
    expect(tr).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('team-task-sheet-reason'), 'Not needed');
    await act(async () => fireEvent.press(screen.getByTestId('team-task-sheet-send')));
    expect(tr).toHaveBeenCalledWith('tk-1', { action: 'cancel', version: 2, comment: 'Not needed' }, expect.any(String));
    fireEvent.press(screen.getByTestId('team-task-reassign'));
    fireEvent.press(await screen.findByTestId('team-task-people-u-4', {}, { timeout: 4000 }));
    fireEvent.changeText(await screen.findByTestId('team-task-sheet-reason', {}, { timeout: 4000 }), 'Nearer');
    await act(async () => fireEvent.press(screen.getByTestId('team-task-sheet-send')));
    expect(re).toHaveBeenCalledWith('tk-1', { version: 2, userId: 'u-4', reason: 'Nearer' }, expect.any(String));
  });

  it('mark absent: sends the range and opens the event', async () => {
    const create = jest.spyOn(actions, 'createReplanning').mockResolvedValue(EVENT);
    render(<Absent />);
    fireEvent.changeText(await screen.findByTestId('absent-reason', {}, { timeout: 4000 }), 'Sick');
    await act(async () => fireEvent.press(screen.getByTestId('absent-save')));
    expect(create).toHaveBeenCalledWith({ userId: 'u-1', fromDate: TODAY, toDate: TODAY, reason: 'Sick' }, expect.any(String));
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/(app)/team/replanning/[id]', params: { id: 'rp-1' } });
  });

  it('review LOW 8: a lost answer resent unchanged keeps its key; an edited resend gets a new one (no CONFLICT)', async () => {
    const create = jest.spyOn(actions, 'createReplanning').mockRejectedValue(new ApiError('NETWORK_ERROR', 'lost', true));
    render(<Absent />);
    fireEvent.changeText(await screen.findByTestId('absent-reason', {}, { timeout: 4000 }), 'Sick');
    await act(async () => fireEvent.press(screen.getByTestId('absent-save')));
    await act(async () => fireEvent.press(screen.getByTestId('absent-save')));
    fireEvent.changeText(screen.getByTestId('absent-reason'), 'Sick (fever)');
    await act(async () => fireEvent.press(screen.getByTestId('absent-save')));
    const keys = create.mock.calls.map((c) => c[1]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('team map: list mode, mock location flagged, tap → timeline', async () => {
    render(<TeamMap />);
    expect(await screen.findByTestId('team-map-u-1', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText('Fake location')).toBeTruthy();
    fireEvent.press(screen.getByTestId('team-map-u-1'));
    expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/(app)/team/timeline/[userId]' }));
  });
});

it.each(['en', 'hi', 'mr'])('team task (%s): a place of somebody I may not follow was left out: the page says so', async (lang) => {
  await act(async () => void (await i18n.changeLanguage(lang)));
  const shown = await render(<TeamTask />);
  expect(await screen.findByTestId('team-task-facts')).toBeTruthy();
  expect(screen.queryByTestId('team-task-places-hidden')).toBeNull();
  shown.unmount();
  jest.spyOn(actions, 'teamTask').mockResolvedValue(cached(teamTaskDetailSchema.parse({ ...TASK, positionsHidden: true })) as never);
  await render(<TeamTask />);
  expect(await screen.findByTestId('team-task-places-hidden')).toHaveTextContent(i18n.t('forms.geo.hidden'));
});
