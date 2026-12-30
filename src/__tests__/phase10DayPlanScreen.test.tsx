/** PHASE10 §11.9.1 (audit P10-S5): the "Plan my day" screen and the list of my own plans. */
import { View } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n, { formatClock, setOrgFormat } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen, smallTouchTargets, unlabelledButtons } from '../testing/screenMatrix';
import { actions, repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { parseBeat } from '../core/beats';
import { addDays } from '../core/calendar';
import { orgDayOf, orgTimeZone } from '../core/orgTime';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import { parsePlan, type Plan } from '../core/plans';
import { OwnDayPlans } from '../ui/ownPlans';
import DayPlanRoute from '../app/(app)/day-plan';
import PlansRoute from '../app/(app)/plans';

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

jest.setTimeout(20_000);
const { router, useLocalSearchParams } = jest.requireMock('expo-router') as { router: { push: jest.Mock; replace: jest.Mock }; useLocalSearchParams: jest.Mock };
const t = (k: string, p?: Record<string, unknown>) => String(i18n.t(k, p));
const DAY = '2099-01-06';
const plan = (over: Record<string, unknown> = {}): Plan =>
  parsePlan({
    id: 'p1', kind: 'DAY', periodStart: DAY, periodEnd: DAY, ownerUserId: 'u-1', status: 'DRAFT', statusLabels: { en: 'Draft', hi: 'ड्राफ़्ट', mr: 'मसुदा' }, statusCategory: 'OPEN', locked: false, ownPlan: true, version: 1,
    items: [{ id: 'i1', date: DAY, customerId: 'c1', customerName: 'Shop One', sequence: 1 }, { id: 'i2', date: DAY, customerId: 'c2', customerName: 'Shop Two', sequence: 2 }], ...over,
  })!;
const SENT = { status: 'SUBMITTED', statusLabels: { en: 'Submitted', hi: 'जमा किया', mr: 'सादर केले' }, locked: true, lockedReason: 'SUBMITTED', version: 2 };
let plans: Plan[] = [];
let draft: Record<string, unknown> | null = null;
let saved: Record<string, unknown>[] = [];
const addShop = async () => {
  fireEvent.changeText(await screen.findByTestId('day-plan-search'), 'shop');
  fireEvent.press(await screen.findByTestId('day-plan-add-c9'));
};

beforeAll(async () => {
  await warmUpReactNative();
  await i18n.changeLanguage('en');
});
beforeEach(() => {
  jest.restoreAllMocks();
  router.push.mockClear();
  router.replace.mockClear();
  useLocalSearchParams.mockReturnValue({});
  [plans, draft, saved] = [[], null, []];
  useApp.setState({ bootstrap: { ...demoBootstrap, permissions: ['plan.own.create', 'plan.record.view', 'visit.record.create'] } as unknown as Bootstrap, online: true, session: 'signedIn' });
  jest.spyOn(repos.plans, 'overlapping').mockImplementation(async () => plans);
  jest.spyOn(repos.customers, 'search').mockResolvedValue([{ id: 'c9', name: 'Shop Nine', code: null }]);
  jest.spyOn(repos.beats, 'list').mockResolvedValue([]);
  jest.spyOn(repos.masters, 'list').mockImplementation(async (k) => (k === 'visit_purpose' ? [{ listKey: k, code: 'ORDER', labels: { en: 'Order', hi: 'ऑर्डर', mr: 'ऑर्डर' }, active: true, sortOrder: 1 }] : []) as never);
  jest.spyOn(actions, 'ownDayPlan').mockRejectedValue(new ApiError('NOT_FOUND', '', false)); // older server: the state decides
  jest.spyOn(actions, 'plansOn').mockResolvedValue(null); // older server: no first plannable day
  jest.spyOn(repos.fieldRecords, 'list').mockResolvedValue([]);
  jest.spyOn(actions, 'loadDraft').mockImplementation(async () => (draft ? { values: draft, files: [], savedAt: 1, base: null } : null));
  jest.spyOn(actions, 'saveDraft').mockImplementation(async (_k, v) => void saved.push(v));
  jest.spyOn(actions, 'discardDraft').mockResolvedValue(undefined);
});

describe('new plan', () => {
  it('simulator part 2: after the lock time today is not offered; the server\'s first day is the default, the horizon the end', async () => {
    const today = orgDayOf(orgTimeZone(useApp.getState().bootstrap), new Date());
    const firstDay = addDays(today, 2);
    jest.mocked(actions.plansOn).mockResolvedValue({ closedWeek: null, closedDay: null, ownDay: { firstDay, lockTime: '09:00', todayLocked: true, horizonEnd: addDays(today, 7) } });
    const create = jest.spyOn(actions, 'createOwnDayPlan').mockResolvedValue(plan(SENT));
    render(<DayPlanRoute />);
    await addShop();
    fireEvent.press(screen.getByTestId('day-plan-send'));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toMatchObject({ date: firstDay });
    // the calendar: today and days after the horizon cannot be picked
    fireEvent.press(screen.getByTestId('day-plan-date'));
    expect(screen.getByTestId('day-plan-date-sheet-today')).toBeDisabled();
  });

  it('a draft for today made before the lock time moves to the first day I may plan', async () => {
    const today = orgDayOf(orgTimeZone(useApp.getState().bootstrap), new Date());
    draft = { date: today, lines: [] };
    jest.mocked(actions.plansOn).mockResolvedValue({ closedWeek: null, closedDay: null, ownDay: { firstDay: addDays(today, 1), lockTime: '09:00', todayLocked: true, horizonEnd: addDays(today, 7) } });
    const create = jest.spyOn(actions, 'createOwnDayPlan').mockResolvedValue(plan(SENT));
    render(<DayPlanRoute />);
    await addShop();
    fireEvent.press(screen.getByTestId('day-plan-send'));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toMatchObject({ date: addDays(today, 1) });
  });

  it('asks for a stop, then sends the plan and opens it', async () => {
    const create = jest.spyOn(actions, 'createOwnDayPlan').mockResolvedValue(plan(SENT));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-send'));
    expect(await screen.findByTestId('day-plan-lines-error')).toBeTruthy();
    expect(await screen.findByTestId('day-plan-screen-first-error')).toHaveTextContent(i18n.t('forms.firstError', { field: i18n.t('plan.change.stops') }));
    expect(create).not.toHaveBeenCalled();
    await addShop();
    fireEvent.press(await screen.findByTestId('day-plan-details-0'));
    fireEvent.press(await screen.findByText('Order'));
    fireEvent.press(screen.getByTestId('day-plan-send'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith({ pathname: '/(app)/day-plan', params: { id: 'p1' } }));
    expect(create.mock.calls[0]![0]).toMatchObject({ submit: true, items: [{ itemType: 'VISIT', customerId: 'c9', purposeCode: 'ORDER' }] });
    expect(actions.discardDraft).toHaveBeenCalled();
  });

  it('§11.9.7 offers only my customers: assigned to me, or on a beat that is mine on the chosen day', async () => {
    const beat = (id: string, effectiveTo: string | null) => parseBeat({ id, name: id, active: true, customerIds: [`c-${id}`], customers: [], assignments: [{ effectiveFrom: '2020-01-01', effectiveTo, via: 'EMPLOYEE' }] })!;
    jest.mocked(repos.beats.list).mockResolvedValue([beat('now', null), beat('past', '2020-02-01')]);
    render(<DayPlanRoute />);
    await addShop();
    expect(jest.mocked(repos.customers.search).mock.lastCall).toEqual(['shop', 5, [], { userId: demoBootstrap.user.id, beatIds: ['c-now'] }]);
  });

  it('a retry of the same plan keeps its key (also saved with the draft); a changed plan gets a new one', async () => {
    const create = jest.spyOn(actions, 'createOwnDayPlan').mockRejectedValue(new ApiError('TIMEOUT', '', true));
    render(<DayPlanRoute />);
    await addShop();
    const send = async (n: number) => {
      fireEvent.press(screen.getByTestId('day-plan-save'));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(n));
      expect(await screen.findByText(t('errors.TIMEOUT'))).toBeTruthy();
    };
    await send(1);
    await send(2);
    fireEvent.changeText(screen.getByTestId('day-plan-notes'), 'Bring samples');
    await send(3);
    const keys = create.mock.calls.map((c) => c[1]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect((saved[0] as { op: { key: string } }).op.key).toBe(keys[0]);
  });

  it('a day that has a plan: says so and opens it; a covered day leads to the change request', async () => {
    const create = jest.spyOn(actions, 'createOwnDayPlan').mockRejectedValue(new ApiError('DUPLICATE', '', false, { reason: 'PLAN_EXISTS', existingId: 'p7' }));
    render(<DayPlanRoute />);
    await addShop();
    fireEvent.press(screen.getByTestId('day-plan-send'));
    fireEvent.press(await screen.findByTestId('day-plan-error-existing'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/day-plan', params: { id: 'p7' } });
    create.mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'WEEK_PLAN_COVERS', weekPlanId: 'w' }));
    fireEvent.press(screen.getByTestId('day-plan-send'));
    expect(await screen.findByText(t('fieldScreens.plan.refused.WEEK_PLAN_COVERS'))).toBeTruthy();
    fireEvent.press(screen.getByTestId('day-plan-error-week'));
    expect(router.push).toHaveBeenLastCalledWith('/(app)/plan-change');
  });

  it('a covered day of another week opens that week (a change can be asked for in this week only)', async () => {
    plans = [plan()];
    useLocalSearchParams.mockReturnValue({ id: 'p1' });
    jest.spyOn(actions, 'ownPlanStep').mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'WEEK_PLAN_COVERS', weekPlanId: 'w' }));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-send'));
    fireEvent.press(await screen.findByTestId('day-plan-error-week'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(app)/plans', params: { week: DAY } });
  });

  it('offline: says so, keeps what was typed and does not send; it comes back later', async () => {
    useApp.setState({ online: false });
    const create = jest.spyOn(actions, 'createOwnDayPlan');
    const view = render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-offline')).toHaveTextContent(t('fieldScreens.plan.offline'));
    // simulator part 2: one offline message, never also "will sync automatically" (nothing here is queued)
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.queryByText(t('network.offline'))).toBeNull();
    await addShop();
    await screen.findByTestId('day-plan-line-0');
    fireEvent.press(screen.getByTestId('day-plan-send'));
    view.unmount();
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(create).not.toHaveBeenCalled();
    draft = saved[0]!;
    render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-restored')).toBeTruthy();
    expect(screen.getByText('1. Shop Nine')).toBeTruthy();
  });

  it('without the permission there is no screen and no entry', () => {
    useApp.setState({ bootstrap: { ...demoBootstrap, permissions: ['plan.record.view'] } as unknown as Bootstrap });
    render(<View><DayPlanRoute /><OwnDayPlans /></View>);
    expect(screen.queryByTestId('day-plan-screen')).toBeNull();
    expect(screen.queryByTestId('own-day-plan-new')).toBeNull();
  });
});

describe('a plan I made', () => {
  beforeEach(() => useLocalSearchParams.mockReturnValue({ id: 'p1' }));

  it('draft: change it and send it in one step', async () => {
    plans = [plan()];
    const edit = jest.spyOn(actions, 'editOwnDayPlan').mockResolvedValue(plan({ version: 2 }));
    const step = jest.spyOn(actions, 'ownPlanStep').mockResolvedValue(plan({ ...SENT, version: 3 }));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-remove-0'));
    fireEvent.press(screen.getByTestId('day-plan-send'));
    expect(await screen.findByTestId('day-plan-withdraw')).toBeTruthy();
    expect(edit.mock.calls[0]!.slice(0, 2)).toEqual(['p1', expect.objectContaining({ version: 1, remove: ['i1'], reason: t('fieldScreens.plan.defaultReason') })]);
    expect(step.mock.calls[0]!.slice(0, 2)).toEqual([expect.objectContaining({ version: 2 }), 'submit']);
  });

  it('P10-I18N8: the lock time follows the organization 12 / 24 h setting', async () => {
    setOrgFormat({ timeFormat: 'hh:mm A' });
    try {
      expect(formatClock('18:30', 'en')).toMatch(/^0?6:30/);
      plans = [plan()];
      jest.spyOn(actions, 'editOwnDayPlan').mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'PLAN_LOCKED', lockedReason: 'LOCK_TIME', lockTime: '18:30' }));
      render(<DayPlanRoute />);
      fireEvent.press(await screen.findByTestId('day-plan-remove-0'));
      fireEvent.press(screen.getByTestId('day-plan-save'));
      expect(await screen.findByText(t('fieldScreens.plan.refused.LOCK_TIME_at', { time: formatClock('18:30', 'en') }))).toBeTruthy();
      expect(screen.queryByText(/18:30/)).toBeNull();
    } finally {
      setOrgFormat({} as never);
    }
  });

  it('changes saved but sending refused: the reason shows and the saved plan stays open', async () => {
    plans = [plan()];
    const edit = jest.spyOn(actions, 'editOwnDayPlan').mockResolvedValue(plan({ version: 2, items: [{ id: 'i2', date: DAY, customerId: 'c2', customerName: 'Shop Two' }] }));
    const step = jest.spyOn(actions, 'ownPlanStep').mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'PLAN_LOCKED', lockedReason: 'LOCK_TIME', lockTime: '09:00' }));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-remove-0'));
    fireEvent.press(screen.getByTestId('day-plan-send'));
    expect(await screen.findByText(t('fieldScreens.plan.refused.LOCK_TIME_at', { time: '09:00' }))).toBeTruthy();
    expect(screen.getByText('1. Shop Two')).toBeTruthy();
    fireEvent.press(screen.getByTestId('day-plan-send'));
    await waitFor(() => expect(step).toHaveBeenCalledTimes(2));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(step.mock.calls[1]![2]).toBe(step.mock.calls[0]![2]);
  });

  it('changed on the server meanwhile: the conflict shows and a fresh start drops my changes', async () => {
    plans = [plan({ version: 5 })];
    draft = { base: plan(), lines: [{ key: 'x', id: null, itemType: 'VISIT', customerId: 'c9', name: 'Shop Nine', purpose: null, priority: null }], date: DAY };
    jest.spyOn(actions, 'syncNow').mockResolvedValue(undefined as never);
    const edit = jest.spyOn(actions, 'editOwnDayPlan').mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'VERSION_CONFLICT', currentVersion: 5 }));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-save'));
    fireEvent.press(await screen.findByTestId('day-plan-error-fresh'));
    expect(edit.mock.calls[0]![1].version).toBe(1);
    expect(await screen.findByText('1. Shop One')).toBeTruthy();
    expect(screen.queryByText('1. Shop Nine')).toBeNull();
  });

  it.each([[false, SENT], [true, { ...SENT, pendingApproval: true, lockedReason: 'PENDING_APPROVAL' }]])('sent (approval request: %s): read-only with its state, and can be taken back when online', async (request, sent) => {
    plans = [plan(sent)];
    const step = jest.spyOn(actions, 'ownPlanStep').mockResolvedValue(plan({ version: 3 }));
    render(<DayPlanRoute />);
    expect(await screen.findByTestId('own-plan-status-p1')).toHaveTextContent('Submitted', { exact: false });
    // Who still has to decide shows only when the server says there is a request.
    expect(!!screen.queryByTestId('own-plan-waiting-p1')).toBe(request);
    expect(screen.queryByTestId('day-plan-send')).toBeNull();
    fireEvent.press(screen.getByTestId('day-plan-withdraw'));
    expect(await screen.findByTestId('day-plan-send')).toBeTruthy();
    expect(step.mock.calls[0]![1]).toBe('withdraw');
  });

  const today = () => orgDayOf(orgTimeZone(useApp.getState().bootstrap));
  const now = (over: Record<string, unknown>) => plan({ periodStart: today(), periodEnd: today(), items: [], ...over });
  const act1 = (action: string) => ({ action, to: 'X', labels: {}, reasonRequired: false });

  it('§11.9.6 sent, after the lock time: the server says withdraw — Take back shows, Send does not', async () => {
    plans = [now({ ...SENT, pendingApproval: false, lockedReason: 'LOCK_TIME' })]; // the synced copy cannot tell
    jest.mocked(actions.ownDayPlan).mockResolvedValue(now({ ...SENT, pendingApproval: true, lockedReason: 'LOCK_TIME', actions: [act1('withdraw')] }));
    const step = jest.spyOn(actions, 'ownPlanStep').mockResolvedValue(now({ version: 3, locked: true, lockedReason: 'LOCK_TIME', actions: [] }));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-withdraw'));
    expect(screen.queryByTestId('day-plan-send')).toBeNull();
    expect(screen.getByText(t('fieldScreens.plan.withdrawLateHint'))).toBeTruthy();
    expect(await screen.findByTestId('day-plan-time-locked')).toBeTruthy();
    expect(screen.queryByTestId('day-plan-withdraw')).toBeNull();
    expect(step.mock.calls[0]![1]).toBe('withdraw');
    expect(screen.queryByTestId('day-plan-send')).toBeNull();
  });

  it('§11.9.6 a draft the server no longer lets me send: the synced copy still looks open', async () => {
    plans = [now({})];
    jest.mocked(actions.ownDayPlan).mockResolvedValue(now({ locked: true, lockedReason: 'LOCK_TIME', actions: [] }));
    render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-time-locked')).toBeTruthy();
    expect(screen.queryByTestId('day-plan-send')).toBeNull();
  });

  it('§11.9.6 editable without submit: it can be saved, not sent', async () => {
    plans = [plan()];
    jest.mocked(actions.ownDayPlan).mockResolvedValue(plan({ actions: [] }));
    render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-save')).toBeTruthy();
    await waitFor(() => expect(!!screen.queryByTestId('day-plan-send')).toBe(false)); // a boolean: printing an element is slow
    expect(screen.getByTestId('day-plan-save')).toBeTruthy();
  });

  it('§11.9.6 the day passed: plain words and no steps, before and after the sync removed the plan', async () => {
    const day = addDays(today(), -1);
    plans = [plan({ ...SENT, pendingApproval: true, periodStart: day, periodEnd: day })];
    const view = render(<View><DayPlanRoute /><OwnDayPlans /></View>);
    expect(await screen.findByTestId('day-plan-dropped')).toHaveTextContent(t('fieldScreens.plan.dayPassed'), { exact: false });
    expect(await screen.findByTestId('own-day-plan-dropped-p1')).toBeTruthy();
    expect(screen.queryByTestId('day-plan-withdraw')).toBeNull();
    view.unmount();
    plans = [];
    jest.mocked(repos.fieldRecords.list).mockResolvedValue([{ id: 'p1', record: { date: day, at: Date.now() } }] as never);
    render(<View><DayPlanRoute /><OwnDayPlans /></View>);
    expect(await screen.findByTestId('day-plan-dropped')).toBeTruthy();
    expect(await screen.findByTestId('own-day-plan-dropped-p1')).toBeTruthy();
    expect(screen.queryByTestId('day-plan-sync')).toBeNull();
  });

  it('§11.9.7 cancelled because my weekly plan covers the day: says so and leads to the weekly plan', async () => {
    jest.mocked(repos.fieldRecords.list).mockResolvedValue([{ id: 'p1', record: { date: DAY, at: 1, status: 'CANCELLED', reason: 'WEEK_PLAN_COVERS', weekPlanId: 'w1' } }] as never);
    render(<View><DayPlanRoute /><OwnDayPlans /></View>);
    expect(await screen.findByTestId('day-plan-dropped')).toHaveTextContent(t('fieldScreens.plan.cancelled.WEEK_PLAN_COVERS'), { exact: false });
    expect(await screen.findByTestId('own-day-plan-dropped-p1')).toHaveTextContent(t('fieldScreens.plan.cancelled.WEEK_PLAN_COVERS'), { exact: false });
    fireEvent.press(screen.getByTestId('day-plan-dropped-week'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/plans', params: { week: DAY } });
  });

  it('§11.9.7 refused by a person: their words, no weekly plan button', async () => {
    jest.mocked(repos.fieldRecords.list).mockResolvedValue([{ id: 'p1', record: { date: DAY, at: 1, status: 'REJECTED', reason: 'Too far', weekPlanId: null } }] as never);
    render(<DayPlanRoute />);
    expect(await screen.findByText(t('fieldScreens.plan.cancelled.rejectedBecause', { reason: 'Too far' }))).toBeTruthy();
    expect(screen.queryByTestId('day-plan-dropped-week')).toBeNull();
  });

  it('§11.9.7 submit refuses stops: each says it on its own card, also one that was just added', async () => {
    plans = [plan()];
    const saved2 = plan({ version: 2, items: [...plan().items, { id: 'i9', date: DAY, customerId: 'c9', customerName: 'Shop Nine', sequence: 3 }] });
    jest.spyOn(actions, 'editOwnDayPlan').mockResolvedValue(saved2);
    jest.spyOn(actions, 'ownPlanStep').mockRejectedValue(new ApiError('VALIDATION_FAILED', '', false, [{ path: 'items.i2.customerId', code: 'INACTIVE' }, { path: 'items.i9.customerId', code: 'NOT_FOUND' }]));
    render(<DayPlanRoute />);
    await addShop();
    await screen.findByTestId('day-plan-line-2');
    fireEvent.press(screen.getByTestId('day-plan-send'));
    expect(await screen.findByTestId('day-plan-line-error-1')).toHaveTextContent(t('fieldScreens.plan.refused.CUSTOMER_INACTIVE', { name: 'Shop Two' }));
    expect(screen.getByTestId('day-plan-line-error-2')).toHaveTextContent(t('fieldScreens.plan.refused.CUSTOMER_NOT_FOUND', { name: 'Shop Nine' }));
    expect(screen.queryByTestId('day-plan-line-error-0')).toBeNull();
  });

  it('§11.9.7 canDecide: approve / reject on the request, only when the answer says so and I may see approvals', async () => {
    const waiting = { ...SENT, pendingApproval: true, approvalRequestId: 'r1' };
    const view = async (canDecide: boolean, permissions: string[]) => {
      useApp.setState({ bootstrap: { ...demoBootstrap, permissions } as unknown as Bootstrap });
      plans = [plan({ ...waiting, canDecide: true })]; // a kept copy never decides
      jest.mocked(actions.ownDayPlan).mockResolvedValue(plan({ ...waiting, canDecide, actions: [act1('withdraw')] }));
      const v = render(<DayPlanRoute />);
      await screen.findByTestId('day-plan-withdraw');
      await waitFor(() => expect(!!screen.queryByTestId('day-plan-decide')).toBe(canDecide && permissions.includes('approval.inbox.view')));
      return v;
    };
    (await view(false, ['plan.own.create', 'approval.inbox.view'])).unmount();
    (await view(true, ['plan.own.create'])).unmount();
    await view(true, ['plan.own.create', 'approval.inbox.view']);
    fireEvent.press(screen.getByTestId('day-plan-decide'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/approvals/[id]', params: { id: 'r1' } });
  });

  it('§11.9.7 in force without some customers: the ones left out are named', async () => {
    const [a, b] = [{ id: 'i1', date: DAY, customerName: 'Shop One', state: 'PLANNED' }, { id: 'i2', date: DAY, customerName: 'Shop Two', state: 'CANCELLED' }];
    plans = [plan({ statusCategory: 'IN_PROGRESS', locked: true, publishedAt: '2099-01-01T00:00:00Z', items: [a, b], versions: [{ reason: 'ITEMS_LEFT_OUT' }] })];
    render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-left-out-i2')).toHaveTextContent(t('fieldScreens.plan.leftOut', { name: 'Shop Two' }));
    expect(screen.queryByTestId('day-plan-left-out-i1')).toBeNull();
  });

  it('§11.9.6 nobody can approve: says so, the plan stays open to send later', async () => {
    plans = [plan()];
    jest.spyOn(actions, 'ownPlanStep').mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'NO_APPROVER' }));
    render(<DayPlanRoute />);
    fireEvent.press(await screen.findByTestId('day-plan-send'));
    expect(await screen.findByText(t('fieldScreens.plan.refused.NO_APPROVER'))).toBeTruthy();
    expect(screen.getByTestId('day-plan-send')).toBeTruthy();
  });

  it('not on this phone, or not mine: no way to change it', async () => {
    const view = render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-sync')).toBeTruthy();
    view.unmount();
    plans = [plan({ ownPlan: false, publishedAt: '2099-01-01T00:00:00Z', statusCategory: 'IN_PROGRESS', locked: true })];
    render(<DayPlanRoute />);
    expect(await screen.findByTestId('day-plan-stops')).toBeTruthy();
    expect(screen.queryByTestId('day-plan-withdraw')).toBeNull();
  });
});

it('my plans are listed with state and stops, and open', async () => {
  plans = [plan(SENT), plan({ id: 'm', ownPlan: false })];
  render(<OwnDayPlans />);
  fireEvent.press(await screen.findByTestId('own-day-plan-p1'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/day-plan', params: { id: 'p1' } });
  expect(screen.queryByTestId('own-day-plan-m')).toBeNull();
});

it.each(MATRIX)('%s / %s: no raw keys, labelled, large enough targets', async (lng, scheme) => {
  mockScheme = scheme;
  await act(async () => void (await i18n.changeLanguage(lng)));
  plans = [plan()];
  useLocalSearchParams.mockReturnValue({ id: 'p1' });
  jest.spyOn(actions, 'ownPlanStep').mockRejectedValue(new ApiError('CONFLICT', '', false, { reason: 'WEEK_PLAN_COVERS' }));
  render(<View><DayPlanRoute /><OwnDayPlans /></View>);
  fireEvent.press(await screen.findByTestId('day-plan-details-0'));
  fireEvent.press(screen.getByTestId('day-plan-send'));
  await screen.findByTestId('day-plan-error');
  expect(rawKeysOnScreen()).toEqual([]);
  expect(unlabelledButtons()).toEqual([]);
  expect(smallTouchTargets()).toEqual([]);
  await act(async () => void (await i18n.changeLanguage('en')));
  mockScheme = 'light';
});

describe('simulator part 2 N6: a rejected or cancelled plan opened from its notification', () => {
  const closed = (kind: 'WEEK' | 'DAY', status: string, reason: string | null) => ({
    id: `x-${kind}`, kind, status, workflowVersion: 1, action: 'reject', periodStart: '2027-01-18', periodEnd: kind === 'WEEK' ? '2027-01-24' : '2027-01-18', reason,
    decidedBy: { id: 'u-2', name: 'Sneha Kulkarni' }, decidedAt: '2027-01-15T10:00:00Z',
  });
  it.each(MATRIX)('%s / %s: the week shows the rejected weekly plan with its reason and who decided', async (lang, scheme) => {
    mockScheme = scheme;
    await act(async () => {
      await i18n.changeLanguage(lang);
    });
    useLocalSearchParams.mockReturnValue({ week: '2027-01-18', plan: 'x-WEEK' });
    const on = jest.mocked(actions.plansOn).mockResolvedValue({ closedWeek: closed('WEEK', 'REJECTED', 'Too few outlets on Monday'), closedDay: closed('DAY', 'CANCELLED', null), ownDay: null });
    render(<PlansRoute />);
    expect(await screen.findByTestId('plans-closed-week')).toBeTruthy();
    expect(on).toHaveBeenCalledWith('2027-01-18');
    expect(screen.getByTestId('plans-closed-week-why')).toHaveTextContent(t('fieldScreens.plan.cancelled.rejectedBecause', { reason: 'Too few outlets on Monday' }));
    expect(screen.getAllByText(/Sneha Kulkarni/)).toHaveLength(2);
    expect(screen.getByTestId('plans-closed-day-why')).toHaveTextContent(t('fieldScreens.plan.cancelled.other'));
    expect(rawKeysOnScreen()).toEqual([]);
    mockScheme = 'light';
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });
  it('nothing closed, offline, or opened without a day: no card', async () => {
    useLocalSearchParams.mockReturnValue({ week: '2027-01-18' });
    const first = render(<PlansRoute />);
    expect(await screen.findByTestId('plans-screen')).toBeTruthy();
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(screen.queryByTestId('plans-closed')).toBeNull();
    first.unmount();
    useLocalSearchParams.mockReturnValue({});
    const on = jest.mocked(actions.plansOn);
    on.mockClear();
    render(<PlansRoute />);
    expect(await screen.findByTestId('plans-screen')).toBeTruthy();
    expect(on).not.toHaveBeenCalled();
  });
});
