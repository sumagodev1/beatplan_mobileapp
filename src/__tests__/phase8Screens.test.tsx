/**
 * PHASE8_CONTRACT §3 / §11 mobile screens: Beat tab visits with plan source badges + original history, the week plan view
 * (and the change-request entry gated by permission + policy, off while offline), missed visit remark by reason
 * metadata, My targets (cached copy with "as of" offline), issues (online-only list / raise) and the change request
 * form. en / hi / mr.
 */
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n, { setOrgFormat, setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, api, repos, useApp } from '../core/app';
import { demoBootstrap, demoCalendar, demoCustomers, demoMasters, demoOrgSettings, demoPlans } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { customerFromServer } from '../core/customers/record';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { shiftClockTo } from '../testing/fixedClock';
import { addDays, weekOf } from '../core/calendar';
import { itemsByVisit, parsePlan, type Plan } from '../core/plans';
import type { MasterValue } from '../core/db/models';
import { ApiError } from '../core/api/types';
import BeatScreen from '../app/(app)/(tabs)/beat';
import VisitScreen from '../app/(app)/visit/[id]';
import TargetsScreen from '../app/(app)/targets';
import IssuesScreen from '../app/(app)/issues';
import PlanChangeScreen from '../app/(app)/plan-change';
import IssueScreen from '../app/(app)/issues/[id]';
import HomeScreen from '../app/(app)/(tabs)/index';
import PlansScreen from '../app/(app)/plans';
import LocationDisclosureScreen from '../app/(app)/location-disclosure';
import { radiusRuleOf } from '../core/fieldwork/visitRequirements';
import { parseIssueDetail, type IssueDetail } from '../core/issues';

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
jest.mock('../core/location', () => ({
  locationPermission: jest.fn(async () => 'granted'),
  getLocation: jest.fn(async () => null),
  getFix: jest.fn(async () => null),
}));

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
// The week list renders its first rows only in Jest (FlatList initialNumToRender 14: Monday onwards); from Friday
// on today's day row is past them and tests that look at today failed by weekday (sim round 4, date matrix). This file
// runs on a fixed working Tuesday of its own.
shiftClockTo('2027-01-12T06:30:00Z');
const TODAY = orgDayOf(orgTimeZone(demoBootstrap));
const WEEK = weekOf(TODAY, 'MON');
const plans = demoPlans(TODAY, WEEK).map((p) => parsePlan(p)!) as Plan[];
const dayItems = plans.find((p) => p.kind === 'DAY')!.items;
const customers = demoCustomers().map((c) => ({ ...customerFromServer(c), syncStatus: 'SYNCED' as const }));
const visits = dayItems.map((it, i) => ({
  id: it.visitId!, customerId: it.customerId!, plannedDate: TODAY, sequence: i + 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
  checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED' as const,
  customerName: customers.find((c) => c.id === it.customerId)?.name ?? null, customerAddress: null,
  planItemId: it.id, flags: [], workflowVersion: null, statusCategory: null, serverStatus: 'PLANNED', source: null,
}));
const masterRows = (list: string): MasterValue[] => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }));
const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays] }, calendar: demoCalendar(TODAY), ...over });
const targets = {
  periodKind: 'MONTH' as const, periodId: 'per-month', periodStart: '2026-12-01', periodEnd: '2026-12-31', periodLabel: '2026-12', asOf: null,
  items: [{ typeCode: 'VISIT', typeLabels: null, unit: 'COUNT' as const, target: 400, planned: 380, actual: 300, gap: 100, achievementPct: 75 }],
};

function issueDetail(over: Record<string, unknown> = {}): IssueDetail {
  return parseIssueDetail({
    id: 'iss-1', typeCode: null, title: 'Stock', description: null, status: 'OPEN', statusLabels: null, statusCategory: 'OPEN', raisedBy: { id: 'u-1', name: 'Rahul' },
    owner: { id: 'u-2', name: 'Suresh' }, customerId: null, visitId: null, exceptionId: null, escalationLevel: 0, slaDueAt: null, overdue: false, resolvedAt: null,
    commentCount: 0, version: 1, createdAt: '2026-12-16T05:00:00Z', updatedAt: '2026-12-16T05:00:00Z', actions: [], comments: [], ...over,
  });
}

async function setLang(lng: string) {
  await act(async () => {
    await i18n.changeLanguage(lng);
  });
}

beforeAll(() => warmUpReactNative(), 30_000);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  setTenantTerminology({});
  await setLang('en');
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot(), me: null, counts: { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 } });
  jest.spyOn(repos.customers, 'list').mockResolvedValue(customers);
  jest.spyOn(repos.customers, 'get').mockImplementation(async (id: string) => customers.find((c) => c.id === id) ?? null);
  jest.spyOn(repos.customers, 'byIds').mockImplementation(async (ids: readonly string[]) => customers.filter((c) => ids.includes(c.id)));
  jest.spyOn(repos.masters, 'list').mockImplementation(async (list: string) => masterRows(list));
  jest.spyOn(repos.beats, 'list').mockResolvedValue([]);
  jest.spyOn(repos.visits, 'listForDate').mockResolvedValue(visits);
  jest.spyOn(repos.visits, 'get').mockImplementation(async (id: string) => visits.find((v) => v.id === id) ?? null);
  jest.spyOn(repos.plans, 'overlapping').mockResolvedValue(plans);
  jest.spyOn(repos.plans, 'itemsForVisits').mockImplementation(async (ids: readonly string[]) => {
    const all = itemsByVisit(plans);
    return new Map([...all].filter(([k]) => ids.includes(k)));
  });
});

describe('Beat tab: today in plan sequence with badges and history', () => {
  it('shows carry-forward / pending / reassigned badges and the original history', async () => {
    render(<BeatScreen />);
    expect(await screen.findByTestId('visit-source-1')).toBeTruthy();
    expect(screen.queryByTestId('visit-source-0')).toBeNull(); // generated: no badge
    expect(screen.getByText('Carried forward')).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.getByText('Reassigned')).toBeTruthy();
    expect(screen.getByTestId('visit-history-1')).toBeTruthy();
    expect(screen.getByText(/Carried from .*Shop closed/)).toBeTruthy();
    expect(screen.getByText(/Reassigned from Amit Deshmukh/)).toBeTruthy();
  });
  it('the week plan view lists every day; the change request opens online and is off offline', async () => {
    render(<BeatScreen />);
    fireEvent.press(await screen.findByTestId('beat-view-plan'));
    expect(await screen.findByTestId('week-plan')).toBeTruthy();
    expect(screen.getByTestId(`plan-day-${TODAY}`)).toBeTruthy();
    expect(screen.getByTestId('plan-change-open')).toBeTruthy();
    act(() => useApp.setState({ online: false }));
    await waitFor(() => expect(screen.getByText('Plan changes need a connection.')).toBeTruthy());
  });
  it('policy planning.fieldCanProposeChanges=false hides the change request', async () => {
    useApp.setState({ bootstrap: boot({ policy: { ...(demoBootstrap.policy ?? {}), planning: { fieldCanProposeChanges: false } } as Bootstrap['policy'] }) });
    render(<BeatScreen />);
    fireEvent.press(await screen.findByTestId('beat-view-plan'));
    await screen.findByTestId('week-plan');
    expect(screen.queryByTestId('plan-change-open')).toBeNull();
  });
  it('Hindi and Marathi badges', async () => {
    await setLang('hi');
    render(<BeatScreen />);
    expect(await screen.findByText('आगे लाया गया')).toBeTruthy();
    screen.unmount();
    await setLang('mr');
    render(<BeatScreen />);
    expect(await screen.findByText('पुढे आणलेले')).toBeTruthy();
  });
});

describe('visit: plan history and missed remark by reason metadata', () => {
  it('shows the source; OTHER (remarkRequired metadata) needs a remark before it is queued', async () => {
    useLocalSearchParams.mockReturnValue({ id: visits[1]!.id });
    const missed = jest.spyOn(actions, 'markVisitMissed').mockResolvedValue(undefined);
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-plan-source')).toBeTruthy();
    expect(screen.getByTestId('visit-plan-history')).toBeTruthy();
    fireEvent.press(screen.getByTestId('visit-missed'));
    expect(await screen.findByTestId('visit-missed-offline')).toBeTruthy();
    fireEvent.press(screen.getByTestId('reason-OTHER'));
    expect(await screen.findByText('Remark (required for this reason)')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(screen.getByText('Please add a remark for this reason.')).toBeTruthy();
    expect(missed).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('visit-notes'), 'Road blocked');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(missed).toHaveBeenCalledWith(visits[1]!.id, 'OTHER', 'Road blocked', null);
  });
});

describe('My targets', () => {
  it('online: Target / Planned / Actual / Gap / Achievement', async () => {
    jest.spyOn(actions, 'myTargets').mockResolvedValue({ cached: { data: targets, fetchedAt: Date.parse('2026-12-16T05:00:00Z') }, });
    render(<TargetsScreen />);
    expect(await screen.findByTestId('target-row-VISIT')).toBeTruthy();
    expect(screen.getByText('75%')).toBeTruthy();
    expect(screen.getByText('Gap')).toBeTruthy();
    expect(screen.queryByTestId('targets-as-of')).toBeNull();
    // the card has no button: a screen reader hears it as one sentence
    const spoken = screen.getByTestId('target-row-VISIT-spoken');
    expect(spoken).toHaveProp('accessible', true);
    expect(spoken.props.accessibilityLabel).toMatch(/Target .+, Planned .+, Actual .+, Gap .+, Achievement 75%$/);
    expect(within(screen.getByTestId('target-row-VISIT')).queryAllByRole('button')).toEqual([]);
  });
  it('offline: the copy kept on the phone with its "as of" time; nothing cached → offline state', async () => {
    useApp.setState({ online: false });
    const spy = jest.spyOn(actions, 'myTargets').mockResolvedValue({ cached: { data: targets, fetchedAt: Date.parse('2026-12-16T05:00:00Z') }, error: new ApiError('NETWORK_ERROR', 'offline', true) });
    render(<TargetsScreen />);
    expect(await screen.findByTestId('targets-as-of')).toBeTruthy();
    screen.unmount();
    spy.mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'offline', true) });
    render(<TargetsScreen />);
    expect(await screen.findByText(/Your targets are not on this phone yet/)).toBeTruthy();
  });
  it('module targets off → On hold screen', async () => {
    useApp.setState({ bootstrap: boot({ modules: demoBootstrap.modules.filter((m) => m !== 'targets') }) });
    const spy = jest.spyOn(actions, 'myTargets');
    render(<TargetsScreen />);
    await waitFor(() => expect(screen.queryByTestId('targets-screen')).toBeNull());
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Issues (online only)', () => {
  it('offline shows a clear state and asks the server nothing', async () => {
    useApp.setState({ online: false });
    const list = jest.spyOn(actions, 'myIssues');
    render(<IssuesScreen />);
    expect(await screen.findByText(/Issues need a connection/)).toBeTruthy();
    expect(list).not.toHaveBeenCalled();
  });
  it('lists my issues and raises one to my manager', async () => {
    jest.spyOn(actions, 'myIssues').mockResolvedValue({ items: [], page: 1, hasMore: false, total: 0 });
    const create = jest.spyOn(actions, 'createIssue').mockResolvedValue(issueDetail());
    render(<IssuesScreen />);
    expect(await screen.findByText('No issue raised by you or sent to you.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('issue-new'));
    await act(async () => fireEvent.press(await screen.findByTestId('issue-submit')));
    expect(screen.getByText('This field is required.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('issue-title'), 'Stock');
    await act(async () => fireEvent.press(screen.getByTestId('issue-submit')));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stock', operationId: expect.any(String), typeCode: null }));
    expect(await screen.findByTestId('issue-iss-1')).toBeTruthy();
  });
});

describe('Issue detail (§11.5)', () => {
  it('thread events are not bubbles; the raiser closes / reopens a resolved issue from the actions sheet (reason from its comment box)', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'iss-1' });
    const resolved = issueDetail({
      status: 'RESOLVED', statusCategory: 'DONE', version: 4, typeCode: 'STOCK_ISSUE',
      actions: [{ action: 'reopen', to: 'OPEN', labels: { en: 'Reopen' }, reasonRequired: true }, { action: 'close', to: 'CLOSED', labels: { en: 'Close' }, reasonRequired: false }],
      comments: [
        { id: 'c1', kind: 'TRANSITION', author: { id: 'u-2', name: 'Sneha' }, body: '', createdAt: '2026-12-16T05:01:00Z' },
        { id: 'c2', kind: 'COMMENT', author: { id: 'u-2', name: 'Sneha' }, body: 'Sorted', createdAt: '2026-12-16T05:02:00Z' },
      ],
    });
    jest.spyOn(actions, 'issueDetail').mockResolvedValue(resolved);
    const move = jest.spyOn(actions, 'issueTransition').mockResolvedValue(issueDetail({ status: 'CLOSED', version: 5 }));
    render(<IssueScreen />);
    expect(await screen.findByTestId('issue-event-c1')).toBeTruthy();
    expect(screen.getByTestId('issue-comment-c2')).toBeTruthy();
    expect(screen.getByTestId('issue-type')).toBeTruthy();
    expect(screen.getByText('Stock issue')).toBeTruthy();
    // Review M12: the footer holds only the reply box and Send; actions open from the header in a sheet.
    expect(screen.queryByTestId('issue-action-reopen')).toBeNull();
    fireEvent.press(screen.getByTestId('issue-actions-open'));
    await act(async () => fireEvent.press(await screen.findByTestId('issue-action-reopen')));
    expect(screen.getByTestId('issue-action-error')).toBeTruthy();
    expect(screen.getByText('Write a reason in the comment box first.')).toBeTruthy();
    expect(move).not.toHaveBeenCalled();
    await act(async () => fireEvent.press(screen.getByTestId('issue-action-close')));
    expect(move).toHaveBeenCalledWith('iss-1', { action: 'close', version: 4, comment: null });
  });
});

describe('plan change request', () => {
  it('sends the diff with the plan version; APPROVED at once reads as applied', async () => {
    const send = jest.spyOn(actions, 'requestPlanChange').mockResolvedValue({ id: 'pcr-1', planId: 'p', status: 'APPROVED', reason: 'x', approvalRequestId: null, appliedVersion: 3, createdAt: '' });
    render(<PlanChangeScreen />);
    const first = dayItems[0]!;
    fireEvent.press(await screen.findByTestId(`plan-change-choice-${first.id}-REMOVE`));
    fireEvent.changeText(screen.getByTestId('plan-change-reason'), 'Shop closed');
    await act(async () => fireEvent.press(screen.getByTestId('plan-change-submit')));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: `pl-day-${TODAY}`, version: 2 }), expect.objectContaining({ reason: 'Shop closed', changes: [{ action: 'REMOVE', itemId: first.id }] }));
    expect(await screen.findByText('Change applied')).toBeTruthy();
  });

  it('review of 840fb3e A3: a reason but no change → what is missing stands beside the button, nothing is sent', async () => {
    const send = jest.spyOn(actions, 'requestPlanChange');
    render(<PlanChangeScreen />);
    fireEvent.changeText(await screen.findByTestId('plan-change-reason'), 'Shop closed');
    await act(async () => fireEvent.press(screen.getByTestId('plan-change-submit')));
    const text = screen.getByTestId('plan-change-changes-error').props.children as string;
    await waitFor(() => expect(screen.getByTestId('plan-change-screen-first-error')).toHaveTextContent(text));
    expect(send).not.toHaveBeenCalled();
  });

  it('without the permission → permission-denied state', async () => {
    useApp.setState({ bootstrap: boot({ permissions: [] }) });
    render(<PlanChangeScreen />);
    await waitFor(() => expect(screen.queryByTestId('plan-change-submit')).toBeNull());
  });
});

describe('Phase 8 review fixes on screens', () => {
  const monthTargets = (start: string, end: string) => ({
    ...targets, periodStart: start, periodEnd: end,
    items: [
      { typeCode: 'SALES', typeLabels: { en: 'Sales' }, unit: 'CURRENCY' as const, target: 1000, planned: null, actual: 400, gap: 600, achievementPct: 40 },
      { typeCode: 'VISIT', typeLabels: { en: 'Visits' }, unit: 'COUNT' as const, target: 20, planned: 20, actual: 20, gap: 0, achievementPct: 100 },
    ],
  });
  beforeEach(() => {
    jest.spyOn(repos.attendance, 'forDate').mockResolvedValue(null);
  });

  it('review 2 #8: Home shows the open day carried past midnight as checked in (not "Not checked in")', async () => {
    const yesterday = addDays(TODAY, -1);
    jest.spyOn(repos.attendance, 'openDay').mockResolvedValue({ id: 'a-night', date: yesterday, userId: demoBootstrap.user.id, checkInAt: `${yesterday}T14:00:00.000Z`, checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, syncStatus: 'SYNCED' } as never);
    render(<HomeScreen />);
    const card = await screen.findByTestId('home-attendance');
    await waitFor(() => expect(card.props.accessibilityHint).toBeUndefined()); // checked in: no "open attendance" hint
    expect(screen.queryByText(i18n.t('home.openAttendance'))).toBeNull();
  });

  it('Home targets: one figure per type (no invented average), with "as of" (client review M10)', async () => {
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue({ data: monthTargets(addDays(TODAY, -3), addDays(TODAY, 3)), fetchedAt: Date.parse('2026-12-16T05:00:00Z') });
    render(<HomeScreen />);
    expect(await screen.findByTestId('home-target-SALES')).toBeTruthy();
    expect(screen.getByTestId('home-target-VISIT')).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();
    expect(screen.queryByText('70%')).toBeNull(); // the old mean of 40 and 100
    expect(screen.getByTestId('home-targets-caption').props.children).toMatch(/^As of /);
  });
  it('Home targets: last period\'s kept copy is never shown as current', async () => {
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue({ data: monthTargets(addDays(TODAY, -40), addDays(TODAY, -1)), fetchedAt: 1 });
    render(<HomeScreen />);
    expect(await screen.findByText("Last period's figures. Open to see this month.")).toBeTruthy();
    expect(screen.queryByTestId('home-target-SALES')).toBeNull();
  });
  it('Home asks for the organization\'s day, not the device date (client review L12)', async () => {
    const forDate = jest.spyOn(repos.visits, 'listForDate');
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue(null);
    render(<HomeScreen />);
    await waitFor(() => expect(forDate).toHaveBeenCalledWith(TODAY, { mine: demoBootstrap.user.id }));
  });
  it('target bar is a progressbar with its value (UI review L14); a stale copy is labelled', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'myTargets').mockResolvedValue({ cached: { data: monthTargets(addDays(TODAY, -40), addDays(TODAY, -1)), fetchedAt: 1 }, error: new ApiError('NETWORK_ERROR', 'offline', true) });
    render(<TargetsScreen />);
    const bar = await screen.findByTestId('target-row-SALES-bar');
    expect(bar.props.accessibilityRole).toBe('progressbar');
    expect(bar.props.accessibilityValue).toMatchObject({ min: 0, max: 100, now: 40 });
    expect(screen.getByTestId('targets-stale')).toBeTruthy();
  });

  it('week plan: one IN query for the visits, unknown state pill, week summary from the server (L10 / L7 / L13)', async () => {
    const odd = plans.map((p) => (p.kind === 'DAY' ? { ...p, items: [...p.items, { ...p.items[0]!, id: 'odd', state: 'UNKNOWN' as const, visitId: null }] } : p));
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue(odd);
    const existing = jest.spyOn(repos.visits, 'existing').mockResolvedValue(new Set(visits.map((v) => v.id)));
    const get = jest.spyOn(repos.visits, 'get');
    const summary = jest.spyOn(actions, 'myWeekSummary').mockResolvedValue({ periodStart: WEEK[0]!, periodEnd: WEEK[6]!, periodLabel: 'W', frozen: false,
      figures: { planned: 1234, completed: 12, missed: 1, pending: 2, carriedForward: 3, adherencePct: null, coveragePct: null, achievementPct: null } });
    render(<PlansScreen />);
    expect(await screen.findByTestId('week-plan')).toBeTruthy();
    expect(existing).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
    expect(summary).toHaveBeenCalledWith(TODAY);
    expect(await screen.findByTestId('week-summary')).toBeTruthy();
    expect(screen.getByText('1,234')).toBeTruthy(); // locale count
    expect(screen.getByTestId('week-summary-adherencePct')).toBeTruthy();
    expect(screen.getByTestId('week-summary-spoken')).toHaveProp('accessible', true);
    expect(screen.getByTestId('week-summary-spoken').props.accessibilityLabel).toMatch(/1,234.*12.*1.*2.*3.*—$/);
    expect(within(screen.getByTestId('week-summary')).queryAllByRole('button')).toEqual([]);
    expect(screen.getAllByText('—').length).toBeGreaterThan(0); // server null kept
    expect(screen.getByTestId('plan-state-odd')).toBeTruthy();
    expect(screen.getByText('Other status')).toBeTruthy();
  });
  describe('"My plan" at a named week (PHASE10 §11.9.7)', () => {
    const NEXT_WEEK = weekOf(addDays(TODAY, 7), 'MON');
    const next = { ...plans.find((p) => p.kind === 'WEEK')!, id: 'w-next', periodStart: NEXT_WEEK[0]!, periodEnd: NEXT_WEEK[6]!, items: [] };
    const open = async (params: Record<string, unknown>) => {
      useLocalSearchParams.mockReturnValue(params);
      jest.spyOn(repos.plans, 'overlapping').mockImplementation(async (from, to) => [...plans, next].filter((p) => p.periodStart <= to && p.periodEnd >= from));
      render(<PlansScreen />);
      await screen.findByTestId('week-plan');
    };
    afterEach(() => useLocalSearchParams.mockReturnValue({}));
    it.each([['a day of it', { week: NEXT_WEEK[3] }], ['the id of my weekly plan', { plan: 'w-next' }]])('opens the week by %s, and goes back to this week', async (_n, params) => {
      await open(params);
      expect(await screen.findByTestId(`plan-day-${NEXT_WEEK[0]}`)).toBeTruthy();
      expect(screen.queryByTestId('plan-change-open')).toBeNull();
      fireEvent.press(screen.getByTestId('week-plan-current'));
      expect(await screen.findByTestId(`plan-day-${WEEK[0]}`)).toBeTruthy();
      expect(screen.queryByTestId('week-plan-other')).toBeNull();
    });
    it.each([['not a day', { week: '2026-02-31' }], ['an unknown plan', { plan: 'nope' }], ['nothing', {}]])('%s: the current week', async (_n, params) => {
      await open(params);
      expect(await screen.findByTestId(`plan-day-${WEEK[0]}`)).toBeTruthy();
      expect(screen.queryByTestId('week-plan-other')).toBeNull();
    });
    it('a weekly plan that was not approved: its days and the reason, also without the own-plan permission', async () => {
      jest.spyOn(repos.fieldRecords, 'list').mockResolvedValue([{ id: 'w-gone', record: { kind: 'WEEK', date: addDays(TODAY, 21), end: addDays(TODAY, 27), at: 1, status: 'REJECTED', reason: 'Too few stops' } }] as never);
      await open({});
      expect(await screen.findByTestId('dropped-week-plan-w-gone')).toHaveTextContent(/This plan was not approved\. Reason: Too few stops/);
      expect(screen.queryByTestId('own-day-plan-dropped-w-gone')).toBeNull();
    });
  });
  it('"My plan" screen is denied without the plans gate', async () => {
    useApp.setState({ bootstrap: boot({ permissions: [] }) });
    render(<PlansScreen />);
    await waitFor(() => expect(screen.queryByTestId('week-plan')).toBeNull());
  });

  it('plan change: a draft week says so (UI review L12)', async () => {
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue(plans.map((p) => ({ ...p, locked: false, lockedReason: null })));
    render(<PlanChangeScreen />);
    expect(await screen.findByText('Your plan is still a draft: your Manager edits it.')).toBeTruthy();
  });
  it('plan change: customers come from the limited repository search, never the whole list (client review M15)', async () => {
    const list = jest.spyOn(repos.customers, 'list');
    const search = jest.spyOn(repos.customers, 'search').mockResolvedValue([{ id: customers[0]!.id, name: customers[0]!.name, code: null }]);
    render(<PlanChangeScreen />);
    fireEvent.press(await screen.findByTestId(`plan-change-add-date-${TODAY}`));
    fireEvent.changeText(screen.getByTestId('plan-change-add-search'), 'shr');
    expect(await screen.findByTestId(`plan-change-add-${customers[0]!.id}`, {}, { timeout: 2000 })).toBeTruthy();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenLastCalledWith('shr', 5, []);
    expect(list).not.toHaveBeenCalled();
  });

  it('issues: All / Raised by me / With me boxes, paged with "Show more" (client review M13)', async () => {
    const row = (id: string, over: Record<string, unknown> = {}) => ({ ...issueDetail({ id, title: id, ...over }) });
    const spy = jest.spyOn(actions, 'myIssues').mockImplementation(async (box = 'all', page = 1) => {
      if (box === 'assigned') return { items: [row('esc', { raisedBy: null, owner: { id: demoBootstrap.user.id, name: 'Me' } })], page: 1, hasMore: false, total: 1 };
      return page === 1 ? { items: [row('a'), row('b')], page: 1, hasMore: true, total: 3 } : { items: [row('b'), row('c')], page: 2, hasMore: false, total: 3 };
    });
    render(<IssuesScreen />);
    expect(await screen.findByTestId('issue-a')).toBeTruthy();
    expect(spy).toHaveBeenCalledWith('all', 1);
    await act(async () => fireEvent.press(screen.getByTestId('issues-more')));
    expect(spy).toHaveBeenCalledWith('all', 2);
    expect(screen.getByTestId('issue-c')).toBeTruthy();
    expect(screen.getAllByTestId(/^issue-b$/)).toHaveLength(1);
    expect(screen.queryByTestId('issues-more')).toBeNull();
    fireEvent.press(screen.getByTestId('issues-box-assigned'));
    expect(await screen.findByTestId('issue-esc')).toBeTruthy();
    expect(screen.getByText(/From System/)).toBeTruthy(); // a system escalation routed to me
  });
  it('issue detail: the reply error is in the footer, visible while typing (UI review M12)', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'iss-1' });
    jest.spyOn(actions, 'issueDetail').mockResolvedValue(issueDetail());
    jest.spyOn(actions, 'commentIssue').mockRejectedValue(new ApiError('NETWORK_ERROR', 'x', true));
    render(<IssueScreen />);
    fireEvent.changeText(await screen.findByTestId('issue-reply'), 'Any update?');
    await act(async () => fireEvent.press(screen.getByTestId('issue-reply-send')));
    const footer = screen.getByTestId('issue-screen-footer');
    expect(within(footer).getByTestId('issue-reply-error')).toBeTruthy();
    expect(within(footer).queryByTestId('issue-actions-open')).toBeNull();
  });
  it('issue detail: without canComment (§11.9) there is no reply footer; the thread stays readable', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'iss-1' });
    jest.spyOn(actions, 'issueDetail').mockResolvedValue(issueDetail({ canComment: false }));
    render(<IssueScreen />);
    expect(await screen.findByTestId('issue-status')).toBeTruthy();
    expect(screen.queryByTestId('issue-reply')).toBeNull();
    expect(screen.queryByTestId('issue-screen-footer')).toBeNull();
  });
  it('plan change without a plan version is refused and a sync starts (client review L8)', async () => {
    const sync = jest.spyOn(actions, 'syncNow').mockResolvedValue(undefined as never);
    await expect(actions.requestPlanChange({ id: 'p', version: null }, { operationId: 'o', reason: 'r', changes: [{ action: 'REMOVE', itemId: 'a' }] })).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'PLAN_VERSION_UNKNOWN' } });
    expect(sync).toHaveBeenCalled();
  });
});

describe('Phase 8 simulator run fixes (2026-12-21)', () => {
  const summary = { periodStart: WEEK[0]!, periodEnd: WEEK[6]!, periodLabel: 'W', frozen: false,
    figures: { planned: 0, completed: 0, missed: 0, pending: 0, carriedForward: 0, adherencePct: null, coveragePct: null, achievementPct: null } };
  it('opening My targets online makes the Home card re-read the kept copy (dataVersion bump)', async () => {
    jest.spyOn(api, 'myTargets').mockResolvedValue(targets as never);
    const before = useApp.getState().dataVersion;
    const r = await actions.myTargets('MONTH');
    expect(r.cached?.data.items[0]?.typeCode).toBe('VISIT');
    expect(useApp.getState().dataVersion).toBe(before + 1);
  });
  it('a failed targets fetch does not bump dataVersion', async () => {
    jest.spyOn(api, 'myTargets').mockRejectedValue(new ApiError('INTERNAL_ERROR', 'x', true));
    const before = useApp.getState().dataVersion;
    await actions.myTargets('MONTH');
    expect(useApp.getState().dataVersion).toBe(before);
  });
  it('no weekly plan on the phone → no "This week so far" card of zeros above the empty state', async () => {
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue([]);
    const spy = jest.spyOn(actions, 'myWeekSummary').mockResolvedValue(summary);
    render(<PlansScreen />);
    expect(await screen.findByText(/No plan for this week on this phone yet/)).toBeTruthy();
    expect(screen.queryByTestId('week-summary')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
  it('a plain planned stop has no empty chip row; a carried / moved stop keeps its badge row', async () => {
    // The week list renders its first rows only (FlatList initialNumToRender 14 = Monday… onwards). With the demo's
    // earlier lives on TODAY's items, from Thursday on none of them was among those rows and the test failed by weekday
    // (sim round 4). The plan of this test puts that day first in the week: the same items, always rendered.
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue(demoPlans(WEEK[0]!, WEEK).map((p) => parsePlan(p)!) as Plan[]);
    jest.spyOn(repos.visits, 'existing').mockResolvedValue(new Set(visits.map((v) => v.id)));
    jest.spyOn(actions, 'myWeekSummary').mockResolvedValue(summary);
    render(<PlansScreen />);
    expect(await screen.findByTestId('week-plan')).toBeTruthy();
    const ids = screen.queryAllByTestId(/^plan-item-/).map((n) => String(n.props.testID).slice('plan-item-'.length));
    const withChips = ids.filter((id) => screen.queryByTestId(`plan-chips-${id}`));
    const badgedIds = ids.filter((id) => screen.queryByTestId(`plan-source-${id}`));
    expect(badgedIds.length).toBeGreaterThan(0);
    for (const id of badgedIds) expect(withChips).toContain(id); // badge row kept
    expect(withChips.length).toBeLessThan(ids.length); // plain stops: no empty row
    for (const id of ids.filter((x) => !withChips.includes(x))) expect(screen.queryByTestId(`plan-state-${id}`)).toBeNull();
  });
});

describe('Phase 8 simulator run fixes, second round (2026-12-21)', () => {
  const ME = demoBootstrap.user.id;
  it('Today: a missed visit shows its own state (no green tick) and is not counted as done', async () => {
    jest.spyOn(repos.visits, 'listForDate').mockResolvedValue(visits.map((v, i) => (i === 0 ? { ...v, status: 'MISSED' } : i === 1 ? { ...v, status: 'COMPLETED' } : v)));
    render(<BeatScreen />);
    expect(await screen.findByTestId('visit-mark-0-closed')).toBeTruthy();
    expect(screen.getByTestId('visit-mark-1-done')).toBeTruthy();
    expect(screen.getByText(new RegExp(`Done: 1 of ${visits.length} planned`))).toBeTruthy();
  });
  it('Home: the next visit skips a missed one; progress counts completed only; asks for my own visits', async () => {
    const list = jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([{ ...visits[0]!, status: 'MISSED' }, visits[1]!]);
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue(null);
    render(<HomeScreen />);
    expect(await screen.findByText(visits[1]!.customerName!)).toBeTruthy();
    expect(screen.getByText('Done: 0 of 2 planned')).toBeTruthy();
    expect(list).toHaveBeenCalledWith(TODAY, { mine: ME });
  });
  it('B4: a team member\'s visit is read-only — no check-in, no actions, and the action refuses it', async () => {
    const team = { ...visits[0]!, userId: 'someone-else' };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(team);
    useLocalSearchParams.mockReturnValue({ id: team.id });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-team')).toBeTruthy();
    expect(screen.queryByTestId('visit-check-in')).toBeNull();
    expect(screen.queryByTestId('visit-missed')).toBeNull();
    await expect(actions.checkInVisit(team.id, null)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'NOT_OWN_VISIT' } });
  });
  it('simulator H7: a visit I joined opens read-only with "Leave joint visit", which queues leave_joint', async () => {
    const joint = { ...visits[0]!, userId: 'someone-else', status: 'IN_PROGRESS' };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(joint);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({ role: 'JOINT' });
    const leave = jest.spyOn(actions, 'leaveJointVisit').mockResolvedValue(undefined);
    useLocalSearchParams.mockReturnValue({ id: joint.id });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-joint')).toBeTruthy();
    expect(screen.queryByTestId('visit-team')).toBeNull();
    expect(screen.queryByTestId('visit-check-in')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('visit-leave-joint')));
    await waitFor(() => expect(leave).toHaveBeenCalledWith(joint.id, null)); // no fix in the test (location is optional to leave)
  });
  describe('simulator H8: check-in without a position follows the radius policy', () => {
    const located = { ...customers[0]!, lat: 19.07, lng: 72.87 };
    const setup = (action: 'BLOCK' | 'FLAG', permission: 'granted' | 'denied') => {
      const loc = jest.requireMock('../core/location') as { locationPermission: jest.Mock; getLocation: jest.Mock };
      loc.locationPermission.mockResolvedValue(permission);
      loc.getLocation.mockResolvedValue(null);
      useApp.setState({ bootstrap: boot({ policy: { ...(demoBootstrap.policy ?? {}), visit: { ...(demoBootstrap.policy?.visit ?? {}), radiusM: 200, outOfRadiusAction: action } } as Bootstrap['policy'] }) });
      jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...visits[0]!, customerId: located.id, userId: ME });
      jest.spyOn(repos.customers, 'get').mockResolvedValue(located);
      jest.spyOn(repos.visits, 'extras').mockResolvedValue({});
      useLocalSearchParams.mockReturnValue({ id: visits[0]!.id });
      const fresh = jest.spyOn(actions, 'freshCustomer').mockResolvedValue(null); // offline / no answer in time
      return { loc, fresh, checkIn: jest.spyOn(actions, 'checkInVisit').mockResolvedValue(undefined as never) };
    };
    afterEach(() => (jest.requireMock('../core/location') as { locationPermission: jest.Mock }).locationPermission.mockResolvedValue('granted'));

    it('BLOCK + permission refused: no check-in; says why, offers settings and retry; asks for the permission', async () => {
      const { loc, checkIn } = setup('BLOCK', 'denied');
      render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      expect(await screen.findByTestId('visit-nofix-block')).toBeTruthy();
      expect(screen.getByTestId('visit-nofix-settings')).toBeTruthy();
      expect(screen.queryByTestId('visit-nofix-continue')).toBeNull();
      expect(loc.getLocation).toHaveBeenCalledWith(true);
      expect(checkIn).not.toHaveBeenCalled();
    });

    it('FLAG + no fix: a visible warning first; "Check in without location" then checks in without a position', async () => {
      const { checkIn } = setup('FLAG', 'granted');
      render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      expect(await screen.findByTestId('visit-nofix-flag')).toBeTruthy();
      expect(screen.getByText(/could not be found/)).toBeTruthy();
      expect(screen.queryByTestId('visit-nofix-settings')).toBeNull();
      expect(checkIn).not.toHaveBeenCalled();
      await act(async () => fireEvent.press(screen.getByTestId('visit-nofix-continue')));
      await waitFor(() => expect(checkIn).toHaveBeenCalledWith(visits[0]!.id, null, 'UNAVAILABLE'));
    });

    it('sim run 2 M1: BLOCK + a position outside the radius → refused at once with distance and limit; FLAG → asked first', async () => {
      const { loc, checkIn } = setup('BLOCK', 'granted');
      loc.getLocation.mockResolvedValue({ lat: 19.08, lng: 72.87, accuracyM: 8 }); // ~1.1 km north of the outlet
      const first = render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      expect(await screen.findByTestId('visit-error')).toHaveTextContent(i18n.t('errors.field.OUT_OF_RADIUS_m', { distance: 1112, radius: 200 }));
      expect(checkIn).not.toHaveBeenCalled();
      first.unmount();

      setup('FLAG', 'granted');
      loc.getLocation.mockResolvedValue({ lat: 19.08, lng: 72.87, accuracyM: 8 });
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
      render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      await waitFor(() => expect(alert).toHaveBeenCalled());
      expect(checkIn).not.toHaveBeenCalled();
      await act(async () => alert.mock.calls[0]![2]![1]!.onPress!());
      await waitFor(() => expect(checkIn).toHaveBeenCalledWith(visits[0]!.id, expect.objectContaining({ lat: 19.08 })));
    });

    it('code review 3 G: BLOCK refuses only after the customer\'s newest position (online); offline the phone\'s copy decides', async () => {
      const wasOnline = useApp.getState().online;
      const { loc, fresh, checkIn } = setup('BLOCK', 'granted');
      useApp.setState({ online: true });
      loc.getLocation.mockResolvedValue({ lat: 19.08, lng: 72.87, accuracyM: 8 }); // outside the phone's copy of the outlet
      fresh.mockResolvedValue({ ...located, lat: 19.0801, lng: 72.87 }); // moved on the web: next to the person
      const first = render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      await waitFor(() => expect(checkIn).toHaveBeenCalledWith(visits[0]!.id, expect.objectContaining({ lat: 19.08 })));
      expect(fresh).toHaveBeenCalledWith(located.id);
      first.unmount();

      const off = setup('BLOCK', 'granted');
      off.fresh.mockClear();
      off.checkIn.mockClear();
      useApp.setState({ online: false });
      loc.getLocation.mockResolvedValue({ lat: 19.08, lng: 72.87, accuracyM: 8 });
      render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      expect(await screen.findByTestId('visit-error')).toHaveTextContent(i18n.t('errors.field.OUT_OF_RADIUS_m', { distance: 1112, radius: 200 }));
      expect(off.fresh).not.toHaveBeenCalled();
      expect(off.checkIn).not.toHaveBeenCalled();
      useApp.setState({ online: wasOnline });
    });

    it('a position → straight check-in; a customer without coordinates → no radius rule (no question)', async () => {
      const { loc, checkIn } = setup('BLOCK', 'granted');
      loc.getLocation.mockResolvedValueOnce({ lat: 19.07, lng: 72.87, accuracyM: 8 });
      render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-check-in')[0]!));
      await waitFor(() => expect(checkIn).toHaveBeenCalledWith(visits[0]!.id, expect.objectContaining({ lat: 19.07 })));
      expect(radiusRuleOf({ radiusM: 200 }, null, { lat: null, lng: null })).toBeNull();
      expect(radiusRuleOf({}, 150, { lat: 1, lng: 2 })).toEqual({ radiusM: 150, action: 'FLAG' });
      expect(radiusRuleOf({ radiusM: 0, outOfRadiusAction: 'BLOCK' }, 200, { lat: 1, lng: 2 })).toBeNull();
    });
  });
  it('my own visit (owner = me) keeps check-in', async () => {
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...visits[0]!, userId: ME });
    useLocalSearchParams.mockReturnValue({ id: visits[0]!.id });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-check-in')).toBeTruthy();
    expect(screen.queryByTestId('visit-team')).toBeNull();
  });
  it('a missed visit whose work was carried forward says where it went', async () => {
    const v = { ...visits[0]!, status: 'MISSED' };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    const dayItem = { ...dayItems[0]!, id: 'day-1', sourceItemId: 'week-1', state: 'CARRIED_FORWARD' as const, visitId: v.id };
    jest.spyOn(repos.plans, 'itemsForVisits').mockResolvedValue(new Map([[v.id, dayItem]]));
    const next = { ...dayItems[0]!, id: 'next-1', date: addDays(TODAY, 1), source: 'CARRY_FORWARD' as const, state: 'PLANNED' as const, visitId: null, originItemId: null,
      origin: { itemId: 'week-1', date: TODAY, userId: null, userName: null, reasonCode: 'SHOP_CLOSED', remark: null, carryCount: 1, moves: [] } };
    jest.spyOn(repos.plans, 'overlapping').mockResolvedValue([{ ...plans[0]!, items: [dayItem, next] }]);
    useLocalSearchParams.mockReturnValue({ id: v.id });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-follow-up')).toBeTruthy();
    expect(screen.getByText(/^Carried forward to /)).toBeTruthy();
  });
  it('issue detail routed to me says "To you" and who raised it, never my own name', async () => {
    useLocalSearchParams.mockReturnValue({ id: 'iss-1' });
    jest.spyOn(actions, 'issueDetail').mockResolvedValue(issueDetail({ owner: { id: ME, name: 'Rahul Patil' }, raisedBy: { id: 'u-9', name: 'Amit' } }));
    render(<IssueScreen />);
    const line = await screen.findByTestId('issue-direction');
    expect(String(line.props.children)).toMatch(/^From Amit · To you · /);
    expect(String(line.props.children)).not.toMatch(/To Rahul/);
  });
});

describe('Phase 8 close-out on the phone (§11.10, 2026-12-21 round 3)', () => {
  const summary = { periodStart: WEEK[0]!, periodEnd: WEEK[6]!, periodLabel: 'W', frozen: false,
    figures: { planned: 0, completed: 0, missed: 0, pending: 0, carriedForward: 0, adherencePct: null, coveragePct: null, achievementPct: null } };
  const nextStart = addDays(WEEK[0]!, 7);
  const base = plans.find((p) => p.kind === 'WEEK')!;
  const draft: Plan = {
    ...base, id: 'w-next', periodStart: nextStart, periodEnd: addDays(nextStart, 6), status: 'DRAFT', statusLabels: { en: 'Draft', hi: 'ड्राफ़्ट', mr: 'मसुदा' },
    statusCategory: 'OPEN', locked: false, pendingApproval: false, version: 2, changeRequests: [],
    items: base.items.slice(0, 3).map((i, k) => ({ ...i, id: `n-${k}`, planId: 'w-next', date: addDays(nextStart, k === 2 ? 1 : 0), state: 'PLANNED', visitId: null })),
  };
  const withSubmit = () => boot({ permissions: [...demoBootstrap.permissions, 'plan.record.submit'] });
  beforeEach(() => {
    jest.spyOn(actions, 'myWeekSummary').mockResolvedValue(summary);
    jest.spyOn(repos.visits, 'existing').mockResolvedValue(new Set());
    jest.spyOn(repos.plans, 'overlapping').mockImplementation(async (from: string, to: string) => (to > WEEK[6]! ? [...plans, draft] : plans).filter((p) => p.periodEnd >= from && p.periodStart <= to));
  });
  it('my next plan shows its range, status and stops per day; "Send for approval" sends it once per attempt', async () => {
    useApp.setState({ bootstrap: withSubmit() });
    const send = jest.spyOn(actions, 'submitMyPlan').mockResolvedValue({ ...draft, status: 'SUBMITTED', pendingApproval: true });
    render(<PlansScreen />);
    expect(await screen.findByTestId('upcoming-plan-w-next')).toBeTruthy();
    expect(screen.getByText('Draft')).toBeTruthy();
    expect(screen.getByTestId(`upcoming-plan-day-w-next-${nextStart}`)).toBeTruthy();
    expect(screen.getByTestId(`upcoming-plan-day-w-next-${addDays(nextStart, 1)}`)).toBeTruthy();
    fireEvent.press(screen.getByTestId('upcoming-plan-send-w-next'));
    expect(await screen.findByText('Sent to your Manager for Approval.')).toBeTruthy();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 'w-next', version: 2 }), 'id-1');
  });
  describe('backend e1311b2: an empty weekly plan (PLAN_EMPTY)', () => {
    const empty: Plan = { ...draft, items: draft.items.map((i) => ({ ...i, state: 'REMOVED' as never })) };
    const onlyActivity: Plan = { ...draft, items: [{ ...draft.items[0]!, itemType: 'ACTIVITY', customerId: null }] };
    const show = (p: Plan) => jest.spyOn(repos.plans, 'overlapping').mockImplementation(async (from: string, to: string) => (to > WEEK[6]! ? [...plans, p] : plans).filter((x) => x.periodEnd >= from && x.periodStart <= to));
    it('the phone sees it is empty: no "Send", it says why and what to do; the plan stays a draft', async () => {
      useApp.setState({ bootstrap: withSubmit() });
      show(empty);
      const send = jest.spyOn(actions, 'submitMyPlan');
      render(<PlansScreen />);
      expect(await screen.findByTestId('upcoming-plan-empty-w-next')).toBeTruthy();
      // the demo employee signs in on the phone only: asks the manager, isn't sent to the web portal
      expect(screen.getByText(i18n.t('plan.upcoming.empty', { context: 'phoneOnly' }))).toBeTruthy();
      act(() => useApp.setState({ bootstrap: { ...withSubmit(), channels: ['WEB', 'MOBILE'] } }));
      expect(await screen.findByText(i18n.t('plan.upcoming.empty'))).toBeTruthy();
      expect(screen.queryByTestId('upcoming-plan-send-w-next')).toBeNull();
      expect(screen.getByText('Draft')).toBeTruthy();
      expect(send).not.toHaveBeenCalled();
    });
    it('an activity alone counts: "Send" is there', async () => {
      useApp.setState({ bootstrap: withSubmit() });
      show(onlyActivity);
      render(<PlansScreen />);
      expect(await screen.findByTestId('upcoming-plan-send-w-next')).toBeTruthy();
      expect(screen.queryByTestId('upcoming-plan-empty-w-next')).toBeNull();
    });
    it('the server answers 409 PLAN_EMPTY: its own words, not "changed by someone else" (en, hi, mr)', async () => {
      useApp.setState({ bootstrap: withSubmit() });
      jest.spyOn(actions, 'submitMyPlan').mockRejectedValue(new ApiError('CONFLICT', 'An empty plan cannot be submitted', false, { reason: 'PLAN_EMPTY' }, 409));
      render(<PlansScreen />);
      fireEvent.press(await screen.findByTestId('upcoming-plan-send-w-next'));
      expect(await screen.findByText(i18n.t('errors.planning.PLAN_EMPTY', { context: 'phoneOnly' }))).toBeTruthy();
      for (const lng of ['en', 'hi', 'mr']) {
        const text = i18n.t('errors.planning.PLAN_EMPTY', { lng });
        expect(text).not.toBe('errors.planning.PLAN_EMPTY');
        expect(text).not.toBe(i18n.t('errors.CONFLICT', { lng }));
      }
    });
    it('submitMyPlan refuses an empty weekly plan before sending (nothing goes to the server)', async () => {
      useApp.setState({ bootstrap: withSubmit(), online: true });
      const transition = jest.spyOn(api, 'planTransition');
      await expect(actions.submitMyPlan(empty, 'op-1')).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'PLAN_EMPTY' } });
      expect(transition).not.toHaveBeenCalled();
    });
  });
  it('without plan.record.submit there is no send button', async () => {
    render(<PlansScreen />);
    expect(await screen.findByTestId('upcoming-plan-w-next')).toBeTruthy();
    expect(screen.queryByTestId('upcoming-plan-send-w-next')).toBeNull();
  });
  it('offline the send button is off and says why', async () => {
    useApp.setState({ bootstrap: withSubmit(), online: false });
    render(<PlansScreen />);
    expect(await screen.findByTestId('upcoming-plan-send-w-next')).toBeTruthy();
    expect(screen.getByText('Connect to the internet to send the plan.')).toBeTruthy();
  });
  it('a refusal is shown in the card (translated error)', async () => {
    useApp.setState({ bootstrap: withSubmit() });
    jest.spyOn(actions, 'submitMyPlan').mockRejectedValue(new ApiError('INVALID_TRANSITION', 'x', false, undefined, 409));
    render(<PlansScreen />);
    fireEvent.press(await screen.findByTestId('upcoming-plan-send-w-next'));
    expect(await screen.findByText('This action is not allowed now.')).toBeTruthy();
  });
  it('waiting / decided: the waiting pill, and the latest change request with the manager note (hi)', async () => {
    const waiting: Plan = { ...draft, status: 'SUBMITTED', pendingApproval: true, locked: true,
      changeRequests: [{ id: 'c1', status: 'REJECTED', reason: 'r', decisionComment: 'Keep Navkar', decidedAt: null, createdAt: '2026-12-21T06:00:00Z' }] };
    jest.spyOn(repos.plans, 'overlapping').mockImplementation(async (_f: string, to: string) => (to > WEEK[6]! ? [...plans, waiting] : plans));
    useApp.setState({ bootstrap: withSubmit() });
    render(<PlansScreen />);
    expect(await screen.findByTestId('upcoming-plan-waiting-w-next')).toBeTruthy();
    expect(screen.queryByTestId('upcoming-plan-send-w-next')).toBeNull();
    expect(screen.getByText('Change request rejected')).toBeTruthy();
    expect(screen.getByText("Note from your Manager: Keep Navkar")).toBeTruthy();
    await setLang('hi');
    expect(await screen.findByText('बदलाव अनुरोध अस्वीकार हुआ')).toBeTruthy();
  });
  it('the app prunes plans with the bootstrap policy planning.syncPullWindowDays (35 when absent)', async () => {
    const prune = jest.spyOn(repos.plans, 'pruneEndedBefore').mockResolvedValue(0);
    const b = boot();
    useApp.setState({ bootstrap: { ...b, policy: { ...b.policy, planning: { ...(b.policy?.planning ?? {}), syncPullWindowDays: 10 } } } as Bootstrap });
    await repos.applier.afterPull!('plans');
    expect(prune).toHaveBeenLastCalledWith(addDays(TODAY, -10));
    useApp.setState({ bootstrap: { ...b, policy: { ...b.policy, planning: {} } } as Bootstrap });
    await repos.applier.afterPull!('plans');
    expect(prune).toHaveBeenLastCalledWith(addDays(TODAY, -35));
  });
  it('submitMyPlan: permission, online and version checks; the server answer is kept when the pull was older', async () => {
    useApp.setState({ bootstrap: boot() });
    await expect(actions.submitMyPlan(draft, 'o')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    useApp.setState({ bootstrap: withSubmit(), online: false });
    await expect(actions.submitMyPlan(draft, 'o')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    useApp.setState({ online: true });
    jest.spyOn(actions, 'syncNow').mockResolvedValue(undefined as never);
    await expect(actions.submitMyPlan({ ...draft, version: null }, 'o')).rejects.toMatchObject({ details: { reason: 'PLAN_VERSION_UNKNOWN' } });
    const record = { id: 'w-next', version: 3 };
    jest.spyOn(api, 'planTransition').mockResolvedValue({ plan: { ...draft, version: 3, status: 'SUBMITTED' }, record });
    const apply = jest.spyOn(repos.applier, 'applyChanges').mockResolvedValue(undefined as never);
    const before = useApp.getState().dataVersion;
    const res = await actions.submitMyPlan(draft, 'op-9');
    expect(res.status).toBe('SUBMITTED');
    expect(api.planTransition).toHaveBeenCalledWith('w-next', { action: 'submit', version: 2 }, 'op-9');
    expect(apply).toHaveBeenCalledWith('plans', [expect.objectContaining({ id: 'w-next', record })]);
    expect(useApp.getState().dataVersion).toBe(before + 1);
  });
});

describe('PHASE9 review L10: tracking hours on the consent screen', () => {
  it('start / end follow the organization 12 / 24 h clock', async () => {
    jest.spyOn(actions, 'lastAcceptedConsent').mockResolvedValue(null);
    setOrgFormat({ ...demoOrgSettings, timeFormat: 'hh:mm A' });
    useApp.setState({
      trackingConfig: {
        mode: 'PERIODIC', periodicMinutes: 10, liveSeconds: null, accuracyThresholdM: 100, trackingDays: null, trackingStart: '09:00', trackingEnd: '19:00',
        workWindowOnly: false, mockLocationAction: null, active: true, inactiveReason: null, uploadEveryMinutes: 15, batchMaxSamples: 100, serverTime: null,
        consent: { required: true, disclosureVersion: 'v1', policyHash: 'h', accepted: false, acceptedAt: null },
      },
    });
    try {
      render(<LocationDisclosureScreen />);
      const line = await screen.findByTestId('tracking-hours');
      expect(line.props.children).toMatch(/9:00\s?AM/i);
      expect(line.props.children).toMatch(/7:00\s?PM/i);
    } finally {
      setOrgFormat(demoOrgSettings);
    }
  });
});

describe('Phase 9 simulator run H3: completion before the server took it', () => {
  it('Today and Home: a completed visit still in the outbox waits; a refused one asks for action; never "all done"', async () => {
    const two = visits.slice(0, 2);
    jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([{ ...two[0]!, status: 'COMPLETED', syncStatus: 'QUEUED' }, { ...two[1]!, status: 'COMPLETED', syncStatus: 'FAILED' }]);
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue(null);
    const { unmount } = render(<BeatScreen />);
    expect(await screen.findByTestId('visit-mark-0-waiting')).toBeTruthy();
    expect(screen.getByTestId('visit-mark-1-refused')).toBeTruthy();
    expect(screen.getByText(/Done: 0 of 2 planned/)).toBeTruthy();
    unmount();
    render(<HomeScreen />);
    expect(await screen.findByText(i18n.t('home.visitsRefused', { count: 1 }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('home.allDone'))).toBeNull();
  });
  it('Visit: the status pill says waiting / refused from the local operation; the server copy (SYNCED) says Completed', async () => {
    useLocalSearchParams.mockReturnValue({ id: visits[0]!.id });
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...visits[0]!, userId: demoBootstrap.user.id, status: 'COMPLETED', syncStatus: 'FAILED' });
    const { unmount } = render(<VisitScreen />);
    await screen.findByTestId('visit-status');
    expect(screen.getAllByText(i18n.t('visit.phaseRefused')).length).toBeGreaterThan(0);
    unmount();
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...visits[0]!, userId: demoBootstrap.user.id, status: 'COMPLETED', syncStatus: 'QUEUED' });
    render(<VisitScreen />);
    await screen.findByTestId('visit-status');
    expect(screen.getAllByText(i18n.t('visit.phaseWaiting', { status: 'Completed' })).length).toBeGreaterThan(0);
  });
  it('Complete form warns before submitting: too short (policy from the bootstrap) and evidence', async () => {
    // backend 115cb33: bootstrap visitRules (policy visit.* is only the fallback for older servers)
    useApp.setState({ bootstrap: boot({ visitRules: { ...demoBootstrap.visitRules!, minDurationMin: 10, shortDurationAction: 'BLOCK', photoRequired: true }, policy: { ...demoBootstrap.policy, visit: { minDurationMin: 99 } } as never }) });
    const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 3 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    useLocalSearchParams.mockReturnValue({ id: v.id });
    render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    expect(await screen.findByTestId('visit-warn-short')).toBeTruthy();
    expect(screen.getByText(i18n.t('visit.warn.short', { minutes: 3, required: 10 }))).toBeTruthy();
    expect(screen.getByTestId('visit-warn-photo')).toBeTruthy();
  });
  it('sim run 2 L2: opening Complete scrolls to the start of the form, not to its end', async () => {
    const { ScrollView } = jest.requireActual('react-native') as typeof import('react-native');
    const toEnd = jest.spyOn(ScrollView.prototype as unknown as { scrollToEnd: () => void }, 'scrollToEnd').mockImplementation(() => undefined);
    const to = jest.spyOn(ScrollView.prototype as unknown as { scrollTo: (o: unknown) => void }, 'scrollTo').mockImplementation(() => undefined);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 30 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
      jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
      useLocalSearchParams.mockReturnValue({ id: v.id });
      render(<VisitScreen />);
      await act(async () => jest.advanceTimersByTimeAsync(500));
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
      await act(async () => fireEvent(screen.getByTestId('visit-form-panel'), 'layout', { nativeEvent: { layout: { x: 0, y: 640, width: 300, height: 900 } } }));
      await act(async () => jest.advanceTimersByTimeAsync(200));
      expect(to).toHaveBeenCalledWith({ y: 640 - 12, animated: true });
      expect(toEnd).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      toEnd.mockRestore();
      to.mockRestore();
    }
  });
  it('Phase 11 (230ef76): Submit without notes for "Other" names the notes beside the button, not the end of the form', async () => {
    const { ScrollView } = jest.requireActual('react-native') as typeof import('react-native');
    const toEnd = jest.spyOn(ScrollView.prototype as unknown as { scrollToEnd: () => void }, 'scrollToEnd').mockImplementation(() => undefined);
    try {
      useApp.setState({ bootstrap: boot({ visitRules: { ...demoBootstrap.visitRules!, minDurationMin: 0, photoRequired: false, signatureRequired: false } }) });
      const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 30 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
      jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
      useLocalSearchParams.mockReturnValue({ id: v.id });
      render(<VisitScreen />);
      await screen.findByTestId('visit-status', {}, { timeout: 4000 });
      await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
      await act(async () => fireEvent.press(screen.getByTestId('outcome-OTHER')));
      await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
      expect(await screen.findByTestId('visit-screen-first-error', {}, { timeout: 2000 })).toHaveTextContent(i18n.t('forms.firstError', { field: i18n.t('visit.notes') }));
      await act(async () => fireEvent.changeText(screen.getByTestId('visit-notes'), 'Shop closed early'));
      await act(async () => fireEvent.press(screen.getByTestId('visit-cancel')));
    } finally {
      toEnd.mockRestore();
    }
  });
  it('PHASE10 N.9: BLOCK evidence — no photo, nothing queued; a captured photo + signature go with the completion', async () => {
    useApp.setState({ bootstrap: boot({ visitRules: { ...demoBootstrap.visitRules!, minDurationMin: 0, photoRequired: true, signatureRequired: true, evidenceMissingAction: 'BLOCK' } }) });
    const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 30 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    useLocalSearchParams.mockReturnValue({ id: v.id });
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    let k = 0;
    jest.spyOn(actions, 'captureMedia').mockImplementation(async (req) => ({ id: `00000000-0000-4000-8000-00000000000${++k}`, purpose: req.purpose, localUri: 'file:///x.jpg', mime: 'image/jpeg', sizeBytes: 5, sha256: 'h', parentType: req.parentType, parentId: req.parentId }) as never);
    render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(await screen.findByTestId('visit-evidence-error')).toBeTruthy();
    expect(complete).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('visit-photos-add-library'));
    expect(await screen.findByTestId('visit-photos-file-0')).toBeTruthy();
    fireEvent.press(screen.getByTestId('visit-signature-sign'));
    fireEvent.press(await screen.findByTestId('visit-signature-pad-done'));
    expect(await screen.findByTestId('visit-signature-done')).toBeTruthy();
    expect(screen.queryByTestId('visit-warn-photo')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    const [, outcome, , , extras, files] = complete.mock.calls[0]!;
    expect(outcome).toBe('ORDER');
    expect(extras).toEqual({ photoFileIds: ['00000000-0000-4000-8000-000000000001'], signatureFileId: '00000000-0000-4000-8000-000000000002' });
    expect((files ?? []).map((f) => [f.purpose, f.parentType, f.parentId])).toEqual([['VISIT_PHOTO', 'visit', v.id], ['VISIT_SIGNATURE', 'visit', v.id]]);
  });
  it('review M5: the completion form and its evidence survive an app kill (autosaved draft reopens the form)', async () => {
    useApp.setState({ bootstrap: boot({ visitRules: { ...demoBootstrap.visitRules!, minDurationMin: 0, photoRequired: false, evidenceMissingAction: 'FLAG' } }) });
    const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 30 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    useLocalSearchParams.mockReturnValue({ id: v.id });
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    jest.spyOn(actions, 'captureMedia').mockResolvedValue({ id: '00000000-0000-4000-8000-0000000000p1', purpose: 'VISIT_PHOTO', localUri: 'bp-doc://evidence/p1.jpg', mime: 'image/jpeg', sizeBytes: 5, sha256: 'h', parentType: 'visit', parentId: v.id } as never);
    const first = render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
    fireEvent.press(screen.getByTestId('visit-photos-add-library'));
    expect(await screen.findByTestId('visit-photos-file-0')).toBeTruthy();
    first.unmount(); // the app is killed: the unmount flush stands for the 2 s autosave tick
    await waitFor(() => expect(save).toHaveBeenCalled());
    const [key, values, files] = save.mock.calls.at(-1)!;
    expect(key).toBe(`visit:complete:${v.id}`);
    expect(values).toMatchObject({ choice: 'ORDER' });
    jest.spyOn(actions, 'loadDraft').mockImplementation(async (k) => (k === key ? { values, files: [...files], savedAt: 1, base: null } : null));
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined);
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-draft-restored', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('visit-photos-file-0')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({ photoFileIds: ['00000000-0000-4000-8000-0000000000p1'] });
    expect(complete.mock.calls[0]![5]![0]).not.toHaveProperty('slot');
    await waitFor(() => expect(discard).toHaveBeenCalledWith(key));
  });
  it('simulator H10: the duration is measured at Submit, not frozen when the form opened; a too-short refusal says so (not photos)', async () => {
    useApp.setState({ bootstrap: boot({ visitRules: { ...demoBootstrap.visitRules!, minDurationMin: 5, shortDurationAction: 'BLOCK', photoRequired: false, signatureRequired: false } }) });
    const t0 = Date.now();
    const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(t0 - 3 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    useLocalSearchParams.mockReturnValue({ id: v.id });
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(String(screen.getByTestId('visit-evidence-error').props.children)).toMatch(/minimum time/);
    expect(String(screen.getByTestId('visit-evidence-error').props.children)).not.toMatch(/photo/i);
    expect(complete).not.toHaveBeenCalled();
    // Three minutes later, with the SAME form still open:
    const now = jest.spyOn(Date, 'now').mockReturnValue(t0 + 3 * 60_000);
    try {
      await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
      await waitFor(() => expect(complete).toHaveBeenCalled());
    } finally {
      now.mockRestore();
    }
  });
});


describe('P10-B1: the visit purpose form inside Complete', () => {
  const { MOCK_VISIT_ORDER_FORM } = jest.requireActual('../core/api/mockEntities') as typeof import('../core/api/mockEntities');
  const form = { ...MOCK_VISIT_ORDER_FORM, description: MOCK_VISIT_ORDER_FORM.description } as never;
  const rulesWith = (required: boolean) => ({
    ...demoBootstrap.visitRules!, minDurationMin: 0, photoRequired: false, signatureRequired: false, evidenceMissingAction: 'FLAG' as const,
    purposes: [{ code: 'ORDER', photoMin: null, signatureRequired: null, formRequired: required, formKey: 'visit_order', outcomeRequired: false, minDurationMin: null }],
  });
  function openVisit(required: boolean) {
    useApp.setState({ bootstrap: boot({ visitRules: rulesWith(required) }) });
    const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 30 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    jest.spyOn(repos.visits, 'extras').mockResolvedValue({ purposeCode: 'ORDER' });
    useLocalSearchParams.mockReturnValue({ id: v.id });
    return v;
  }
  async function toComplete() {
    render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
  }

  it('says what Complete needs before it is opened; a required form is validated by the engine, then sent with its key + version', async () => {
    const v = openVisit(true);
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form, newer: false });
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-needs', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('visitForm.needs', { list: i18n.t('visitForm.needForm') }));
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
    expect(await screen.findByTestId('visit-form-section')).toBeTruthy();
    expect(screen.getByTestId('visit-form-schemeCode')).toBeTruthy(); // the QR field of the form
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(await screen.findByTestId('visit-evidence-error')).toHaveTextContent(i18n.t('visitForm.fixErrors', { count: 1 }));
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0); // the field shows its own error
    expect(complete).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('visit-form-orderValue'), '1200');
    fireEvent.changeText(screen.getByTestId('visit-form-collectionAmount'), '300');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    const [id, , , , extras, , formFiles] = complete.mock.calls[0]!;
    expect(id).toBe(v.id);
    // KPI fields orderValue / collectionAmount travel as the form's values (server KPI source VISIT_FORM_FIELD)
    expect(extras).toEqual({ form: { formKey: 'visit_order', formVersion: 1, values: expect.objectContaining({ orderValue: 1200, collectionAmount: 300 }) } });
    expect(formFiles).toEqual([]);
  });

  it('the needs line is there before check-in too (planned visit)', async () => {
    const v = openVisit(true);
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...v, status: 'PLANNED', checkInAt: null });
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form, newer: false });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-needs', {}, { timeout: 4000 })).toHaveTextContent(i18n.t('visitForm.needs', { list: i18n.t('visitForm.needForm') }));
  });

  it('an optional form left empty is not sent; one started must be valid', async () => {
    openVisit(false);
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form, newer: false });
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    await toComplete();
    expect(await screen.findByTestId('visit-form-section')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('visit-form-discount'), '400');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(await screen.findByTestId('visit-evidence-error')).toBeTruthy();
    expect(complete).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByTestId('visit-form-discount'), '');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({});
  });

  it('a required form not on the phone (offline) or not offered blocks Complete and says why; an optional one may be skipped', async () => {
    openVisit(true);
    useApp.setState({ online: false });
    const vf = jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'NOT_CACHED' });
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    await toComplete();
    expect(await screen.findByTestId('visit-form-not-cached')).toBeTruthy();
    expect(screen.getByText(new RegExp(i18n.t('visitForm.notCachedOffline').slice(0, 20)))).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(await screen.findByTestId('visit-evidence-error')).toHaveTextContent(i18n.t('visitForm.blockedNotCached'));
    expect(complete).not.toHaveBeenCalled();
    screen.unmount();

    vf.mockResolvedValue({ status: 'UNAVAILABLE' });
    await toComplete();
    expect(await screen.findByTestId('visit-form-unavailable')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(await screen.findByTestId('visit-evidence-error')).toHaveTextContent(i18n.t('visitForm.blockedUnavailable'));
    expect(complete).not.toHaveBeenCalled();
    screen.unmount();

    openVisit(false);
    useApp.setState({ online: false });
    vf.mockResolvedValue({ status: 'NOT_CACHED' });
    await toComplete();
    expect(await screen.findByTestId('visit-form-not-cached')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({});
  });

  it('the form draft is restored after a kill; a draft from an older form version says the form changed', async () => {
    const v = openVisit(true);
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form: { ...(form as object), version: 2 } as never, newer: false });
    const formKey = `visit:form:${v.id}`;
    jest.spyOn(actions, 'loadDraft').mockImplementation(async (k) => (k === formKey ? { values: { orderValue: 900 }, files: [], savedAt: 1, base: { version: 1, values: {} } } : null));
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    await toComplete();
    expect(await screen.findByTestId('visit-form-version-changed')).toBeTruthy();
    expect(screen.getByTestId('visit-form-orderValue').props.value).toBe('900');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({ form: { formKey: 'visit_order', formVersion: 2, values: expect.objectContaining({ orderValue: 900 }) } });
  });

  it('review 2 #4: a form still opening (required or optional) blocks Complete; nothing is queued', async () => {
    for (const required of [true, false]) {
      openVisit(required);
      jest.spyOn(actions, 'visitForm').mockImplementation(() => new Promise(() => undefined));
      const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
      await toComplete();
      expect(await screen.findByTestId('visit-form-loading')).toBeTruthy();
      await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
      expect(await screen.findByTestId('visit-evidence-error')).toHaveTextContent(i18n.t('visitForm.blockedLoading'));
      expect(complete).not.toHaveBeenCalled();
      screen.unmount();
    }
  });

  it('review 2 #4: an optional form that cannot be shown, with saved answers: asked first, then completed without them', async () => {
    const v = openVisit(false);
    useApp.setState({ online: false });
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'NOT_CACHED' });
    jest.spyOn(actions, 'loadDraft').mockImplementation(async (k) => (k === `visit:form:${v.id}` ? { values: { orderValue: 900 }, files: [], savedAt: 1, base: null } : null));
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await toComplete();
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0]![0]).toBe(i18n.t('visitForm.savedNotSentTitle'));
    expect(complete).not.toHaveBeenCalled();
    await act(async () => alert.mock.calls[0]![2]![1]!.onPress!());
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({});
  });

  it('review 2 #13: a version published while filling never replaces the opened form; the draft key names the form', async () => {
    const v = openVisit(true);
    const vf = jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form, newer: false });
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    await toComplete();
    expect(await screen.findByTestId('visit-form-section')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('visit-form-orderValue'), '700');
    // a new version without orderValue arrives and any data change re-reads the form
    vf.mockResolvedValue({ status: 'READY', form: { ...(form as object), version: 2, schema: { schemaVersion: 1, fields: [{ key: 'note', type: 'text', labels: { en: 'Note' } }] } } as never, newer: false });
    await act(async () => useApp.setState((st) => ({ dataVersion: st.dataVersion + 1 })));
    await act(async () => undefined);
    expect(screen.getByTestId('visit-form-orderValue').props.value).toBe('700');
    expect(screen.queryByTestId('visit-form-note')).toBeNull();
    fireEvent.changeText(screen.getByTestId('visit-form-collectionAmount'), '10');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toMatchObject({ form: { formKey: 'visit_order', formVersion: 1, values: expect.objectContaining({ orderValue: 700 }) } });
    expect(save.mock.calls.every(([k]) => k !== `visit:form:${v.id}`)).toBe(true);
    if (save.mock.calls.length) expect(save.mock.calls[0]![0]).toBe(`visit:form:${v.id}:visit_order`);
  });

  it('review 2 #16: Cancel in Complete asks before throwing away what was filled; nothing filled closes at once', async () => {
    openVisit(false);
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form, newer: false });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const discard = jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined as never);
    render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    await act(async () => fireEvent.press(await screen.findByTestId('visit-cancel')));
    expect(alert).not.toHaveBeenCalled();
    expect(screen.queryByTestId('visit-submit')).toBeNull();

    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
    await act(async () => fireEvent.press(screen.getByTestId('visit-cancel')));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe(i18n.t('visit.cancelCompleteTitle'));
    expect(screen.getByTestId('visit-submit')).toBeTruthy(); // still open
    discard.mockClear();
    await act(async () => alert.mock.calls[0]![2]![1]!.onPress!());
    expect(screen.queryByTestId('visit-submit')).toBeNull();
    expect(discard).toHaveBeenCalled();
  });

  it('review 2 #17: a refused Complete keeps autosaving the form answers', async () => {
    const v = openVisit(true);
    jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'READY', form, newer: false });
    jest.spyOn(actions, 'completeVisit').mockRejectedValue(new ApiError('VALIDATION_FAILED', 'nope', false));
    const save = jest.spyOn(actions, 'saveDraft').mockResolvedValue(undefined);
    await toComplete();
    expect(await screen.findByTestId('visit-form-section')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('visit-form-orderValue'), '1200');
    fireEvent.changeText(screen.getByTestId('visit-form-collectionAmount'), '300');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(screen.getByTestId('visit-submit')).toBeTruthy());
    save.mockClear();
    await act(async () => screen.unmount());
    await waitFor(() => expect(save.mock.calls.some(([k]) => k === `visit:form:${v.id}:visit_order`)).toBe(true));
  });

  it('hi / mr: the needs line and notices are translated', async () => {
    for (const lng of ['hi', 'mr']) {
      await setLang(lng);
      openVisit(true);
      useApp.setState({ online: false });
      jest.spyOn(actions, 'visitForm').mockResolvedValue({ status: 'NOT_CACHED' });
      await toComplete();
      expect(await screen.findByTestId('visit-form-not-cached')).toBeTruthy();
      expect(screen.getByTestId('visit-needs')).toHaveTextContent(i18n.t('visitForm.needs', { list: i18n.t('visitForm.needForm') }));
      screen.unmount();
    }
  });
});

describe('P10-B2: optional follow-up in Complete', () => {
  function openVisit(over: Record<string, unknown> = {}) {
    useApp.setState({ bootstrap: boot({ visitRules: { ...demoBootstrap.visitRules!, minDurationMin: 0, photoRequired: false, signatureRequired: false, evidenceMissingAction: 'FLAG', purposes: [] }, ...over }) });
    const v = { ...visits[0]!, userId: demoBootstrap.user.id, status: 'IN_PROGRESS', checkInAt: new Date(Date.now() - 30 * 60_000).toISOString(), syncStatus: 'SYNCED' as const };
    jest.spyOn(repos.visits, 'get').mockResolvedValue(v);
    useLocalSearchParams.mockReturnValue({ id: v.id });
    return v;
  }
  async function toComplete() {
    render(<VisitScreen />);
    await screen.findByTestId('visit-status', {}, { timeout: 4000 });
    await act(async () => fireEvent.press(screen.getAllByTestId('visit-complete')[0]!));
    fireEvent.press(await screen.findByTestId('outcome-ORDER'));
  }

  it('a follow-up task: needs a day, then goes with the completion (category + note from the tenant master)', async () => {
    openVisit();
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    await toComplete();
    expect(await screen.findByTestId('visit-follow-up-section')).toBeTruthy();
    fireEvent.press(screen.getByTestId('visit-follow-up-kind-TASK'));
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    expect(await screen.findByTestId('visit-follow-up-date-error')).toHaveTextContent(i18n.t('followUp.err.date'));
    expect(complete).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('visit-follow-up-date'));
    fireEvent.press(await screen.findByTestId('visit-follow-up-date-picker-today'));
    fireEvent.press(await screen.findByTestId('visit-follow-up-category-COLLECTION_FOLLOW_UP'));
    fireEvent.changeText(screen.getByTestId('visit-follow-up-note'), 'Collect the cheque');
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({ followUp: { kind: 'TASK', date: TODAY, note: 'Collect the cheque', taskCategoryCode: 'COLLECTION_FOLLOW_UP' } });
  });

  it('a follow-up visit with a purpose; the tasks module off offers no task follow-up', async () => {
    openVisit({ modules: demoBootstrap.modules!.filter((m) => m !== 'tasks') });
    const complete = jest.spyOn(actions, 'completeVisit').mockResolvedValue(undefined as never);
    await toComplete();
    expect(await screen.findByTestId('visit-follow-up-kind-VISIT')).toBeTruthy();
    expect(screen.queryByTestId('visit-follow-up-kind-TASK')).toBeNull();
    fireEvent.press(screen.getByTestId('visit-follow-up-kind-VISIT'));
    fireEvent.press(screen.getByTestId('visit-follow-up-date'));
    fireEvent.press(await screen.findByTestId('visit-follow-up-date-picker-today'));
    fireEvent.press(await screen.findByTestId('visit-follow-up-purpose-COLLECTION'));
    await act(async () => fireEvent.press(screen.getByTestId('visit-submit')));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(complete.mock.calls[0]![4]).toEqual({ followUp: { kind: 'VISIT', date: TODAY, purposeCode: 'COLLECTION' } });
  });

  it('after Complete the visit says what the server did: waiting, then the task it made and a moved date', async () => {
    const v = openVisit();
    const asked = { _followUpRequested: { kind: 'TASK', date: TODAY, at: 'x' } };
    jest.spyOn(repos.visits, 'extras').mockResolvedValue(asked);
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...v, status: 'COMPLETED', syncStatus: 'QUEUED' });
    const first = render(<VisitScreen />);
    expect(await screen.findByTestId('visit-follow-up-waiting', {}, { timeout: 4000 })).toBeTruthy();
    first.unmount();
    const next = addDays(TODAY, 1);
    jest.spyOn(repos.visits, 'get').mockResolvedValue({ ...v, status: 'COMPLETED', syncStatus: 'SYNCED' });
    jest.spyOn(repos.fieldRecords, 'list').mockResolvedValue([{ entity: 'task', id: 't-1', dataset: 'tasks', version: 1, updatedAt: 1, record: { id: 't-1', visitId: v.id, dueAt: `${next}T12:00:00.000Z` } }]);
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-follow-up-created', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByTestId('visit-follow-up-adjusted')).toBeTruthy();
  });
});
