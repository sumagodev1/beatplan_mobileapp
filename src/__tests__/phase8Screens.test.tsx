/**
 * PHASE8_CONTRACT §3 mobile screens: Beat tab visits with plan source badges + original history, the week plan view
 * (and the change-request entry gated by permission + policy, off while offline), missed visit remark by reason
 * metadata, My targets (cached copy with "as of" offline), issues (online-only list / raise) and the change request
 * form. en / hi / mr.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n, { setTenantTerminology } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, repos, useApp } from '../core/app';
import { demoBootstrap, demoCalendar, demoCustomers, demoMasters, demoOrgSettings, demoPlans } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { customerFromServer } from '../core/customers/record';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { weekOf } from '../core/calendar';
import { itemsByVisit, parsePlan, type Plan } from '../core/plans';
import type { MasterValue } from '../core/db/models';
import { ApiError } from '../core/api/types';
import BeatScreen from '../app/(app)/(tabs)/beat';
import VisitScreen from '../app/(app)/visit/[id]';
import TargetsScreen from '../app/(app)/targets';
import IssuesScreen from '../app/(app)/issues';
import PlanChangeScreen from '../app/(app)/plan-change';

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
const TODAY = orgDayOf(orgTimeZone(demoBootstrap));
const WEEK = weekOf(TODAY, 'MON');
const plans = demoPlans(TODAY, WEEK).map((p) => parsePlan(p)!) as Plan[];
const dayItems = plans.find((p) => p.kind === 'DAY')!.items;
const customers = demoCustomers().map((c) => ({ ...customerFromServer(c), syncStatus: 'SYNCED' as const }));
const visits = dayItems.map((it, i) => ({
  id: it.visitId!, customerId: it.customerId, plannedDate: TODAY, sequence: i + 1, status: 'PLANNED', outcome: null, notes: null, missedReason: null,
  checkInAt: null, checkInLat: null, checkInLng: null, completedAt: null, version: 1, syncStatus: 'SYNCED' as const,
  customerName: customers.find((c) => c.id === it.customerId)?.name ?? null, customerAddress: null,
}));
const masterRows = (list: string): MasterValue[] => demoMasters.filter((m) => m.listKey === list).map((m) => ({ ...m, active: true }));
const boot = (over: Partial<Bootstrap> = {}): Bootstrap => ({ ...demoBootstrap, orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays] }, calendar: demoCalendar(TODAY), ...over });
const targets = {
  periodKind: 'MONTH' as const, periodStart: '2026-12-01', periodEnd: '2026-12-31', computedAt: null,
  rows: [{ typeCode: 'VISIT', typeLabels: null, unit: 'COUNT' as const, target: 400, planned: 380, actual: 300, gap: 100, achievementPct: 75 }],
};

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
  it('policy planning.fieldChangeRequestAllowed=false hides the change request', async () => {
    useApp.setState({ bootstrap: boot({ policy: { ...(demoBootstrap.policy ?? {}), planning: { fieldChangeRequestAllowed: false } } as Bootstrap['policy'] }) });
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
    jest.spyOn(actions, 'myIssues').mockResolvedValue([]);
    const created = { id: 'iss-1', title: 'Stock', status: 'OPEN', statusLabels: null, statusCategory: 'OPEN', owner: { id: 'u-2', name: 'Suresh' }, raisedBy: null, commentCount: 0, createdAt: '2026-12-16T05:00:00Z', updatedAt: '2026-12-16T05:00:00Z' };
    const create = jest.spyOn(actions, 'createIssue').mockResolvedValue(created as never);
    render(<IssuesScreen />);
    expect(await screen.findByText('You have not raised any issue.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('issue-new'));
    await act(async () => fireEvent.press(await screen.findByTestId('issue-submit')));
    expect(screen.getByText('This field is required.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('issue-title'), 'Stock');
    await act(async () => fireEvent.press(screen.getByTestId('issue-submit')));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stock', operationId: expect.any(String) }));
    expect(await screen.findByTestId('issue-iss-1')).toBeTruthy();
  });
});

describe('plan change request', () => {
  it('without the permission → permission-denied state', async () => {
    useApp.setState({ bootstrap: boot({ permissions: [] }) });
    render(<PlanChangeScreen />);
    await waitFor(() => expect(screen.queryByTestId('plan-change-submit')).toBeNull());
  });
});
