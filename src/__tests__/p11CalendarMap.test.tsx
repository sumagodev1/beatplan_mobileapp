/**
 * PHASE11 §7.1 / §7.2 / §10 / P3: the calendar and the map layers on the phone (B9 5828ac4). Pure helpers (month grid,
 * basis words, where an item opens, lenient reading with `truncated` / `stopsHidden`, shapes and lines), the mock
 * (S1: map 200 with every layer omitted before any id is looked up; calendar 403; L1 beats without stops), the requests,
 * and both screens: loading, empty, error, offline with the time of the last answer read, permission denied, "—"
 * never 0, basis and `mixed` in words, `at: 'CUSTOMER'` without any hint why, layers left out by name, more than the
 * server sent, the list with the same places as the map — en / hi / mr × light / dark without raw keys or banned words.
 */
import { StyleSheet, Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, api, useApp } from '../core/app';
import { sessionVault } from '../core/db/sessionVault';
import { demoBootstrap } from '../core/api/mockData';
import { createMockCalendar } from '../core/api/mockCalendar';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import {
  basisKey, calendarQuery, monthGrid, monthOf, parseCalendar, shiftMonth, targetOf, weekdayOrder, type CalendarAnswer,
} from '../core/insights/calendar';
import { canSeeLayerMap, DEFAULT_MAP_LAYERS, layerMapQuery, parseLayerMap, pinsOf, type LayerMapAnswer } from '../core/insights/layerMap';
import { linesOf, outlinesOf } from '../ui/map/LayerMap';
import { isNavScreenAllowed } from '../ui/navItems';
import CalendarRoute from '../app/(app)/calendar';
import LayerMapRoute from '../app/(app)/layer-map';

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
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random()}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));

const { router, useLocalSearchParams } = jest.requireMock('expo-router') as { router: { push: jest.Mock }; useLocalSearchParams: jest.Mock };
const NOW = Date.parse('2027-01-11T06:00:00Z');
const MODULES = ['beat_planning', 'visits', 'tasks', 'attendance', 'customers'];
const MANAGER = ['portal.mobile.access', 'plan.record.view', 'visit.record.view', 'task.record.view', 'att.record.view', 'customer.record.view', 'territory.node.view', 'beat.record.view', 'geofence.record.view'];
const boot = (perms: string[] = MANAGER): Bootstrap => ({ ...demoBootstrap, permissions: perms, authzVersion: 7 }) as unknown as Bootstrap;
const mock = (perms: string[] = MANAGER, modules: string[] = MODULES) =>
  createMockCalendar({ now: () => NOW, modules: async () => modules, user: async () => ({ id: 'u-2', name: 'Sneha Kulkarni', permissions: perms }) });
const ALL_LAYERS = ['customers', 'visits_planned', 'visits_completed', 'visits_pending', 'territories', 'beats', 'geofences'] as const;
const DAY = '2027-01-08';

let CAL: CalendarAnswer;
let MAP: LayerMapAnswer;
beforeAll(async () => {
  await warmUpReactNative();
  CAL = await mock().calendar(calendarQuery('2027-01', null));
  MAP = await mock().layerMap(layerMapQuery(ALL_LAYERS, DAY, 'u-1'));
}, 30_000);
const cached = <T,>(data: T, fetchedAt = NOW) => ({ cached: { data, fetchedAt } });
/** The phone's clock stands at NOW (the calendar's today is the organization's today of the clock, P3 review 2). */
const CLOCK_ONLY = ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance'];
beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: CLOCK_ONLY as never });
  jest.restoreAllMocks();
  router.push.mockClear();
  useLocalSearchParams.mockReturnValue({});
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot() });
  jest.spyOn(actions, 'calendar').mockResolvedValue(cached(CAL) as never);
  jest.spyOn(actions, 'placePeople').mockResolvedValue({ available: true, items: [{ id: 'u-1', code: 'EMP-0001', name: 'Rahul Patil' }], page: 1, hasMore: false });
  jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(MAP) as never);
});
afterEach(async () => {
  await act(async () => void (await i18n.changeLanguage('en')));
  jest.useRealTimers();
});

/** The calendar with one count not known on `date` (BUILDING). */
const unknownCell = (a: CalendarAnswer, date: string): CalendarAnswer => ({
  ...a,
  days: a.days.map((d) => (d.date === date ? { ...d, cells: d.cells.map((c) => (c.layer === 'completed_visits' ? { ...c, count: null, reason: 'BUILDING' as const } : c)) } : d)),
});

describe('pure helpers', () => {
  it('month, grid and week order follow the answer (no day added)', () => {
    expect(monthOf('2027-02-14')).toEqual({ month: '2027-02', from: '2027-02-01', to: '2027-02-28' });
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(calendarQuery('2027-01', null)).toEqual({ from: '2027-01-01', to: '2027-01-31', mine: '1' });
    expect(calendarQuery('2027-01', 'u-1')).toEqual({ from: '2027-01-01', to: '2027-01-31', userId: 'u-1' });
    const weeks = monthGrid('2027-01', 1);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
    expect(weeks[0]!.slice(0, 4)).toEqual([null, null, null, null]); // 1 January 2027 is a Friday
    expect(weekdayOrder(7)).toEqual([7, 1, 2, 3, 4, 5, 6]);
  });
  it('the basis is said in words that exist in every language', () => {
    const keys = [basisKey({ calendarBasis: 'ORG_DEFAULT', subject: CAL.subject }), basisKey({ calendarBasis: 'PERSON', subject: { ...CAL.subject, kind: 'USER' } }), basisKey(CAL)];
    expect(new Set(keys).size).toBe(3);
    for (const k of keys) {
      expect(k.startsWith('workCalendar.basis.')).toBe(true);
      for (const lng of ['en', 'hi', 'mr']) expect(i18n.exists(k, { lng })).toBe(true);
    }
  });
  it('an item opens the own screen, or the person’s day / the team task', () => {
    const visit = { id: 'v1', title: 'x', time: null, state: 'DONE', link: { kind: 'VISIT' as const, id: 'v1', date: DAY } };
    expect(targetOf(visit, null)).toEqual({ pathname: '/(app)/visit/[id]', params: { id: 'v1' } });
    expect(targetOf(visit, { id: 'u-1', name: 'Rahul' })).toEqual({ pathname: '/(app)/team/member/[userId]', params: { userId: 'u-1', name: 'Rahul', date: DAY } });
    expect(targetOf({ ...visit, link: { kind: 'TASK', id: 't1', date: DAY } }, { id: 'u-1', name: 'Rahul' })).toEqual({ pathname: '/(app)/team/task/[id]', params: { id: 't1' } });
  });
  it('the map reads leniently and keeps `truncated` and `stopsHidden`', () => {
    const raw = {
      date: DAY, bbox: null, omitted: [],
      layers: [
        { layer: 'customers', total: 2, points: [{ id: 'a', lat: 20, lng: 73, title: 'A', link: { kind: 'CUSTOMER', id: 'a' } }, { id: 'b', title: 'no position' }], withoutPosition: { count: 0, items: [] } },
        { layer: 'geofences', total: 2500, truncated: true, shapes: [{ id: 'g', title: 'G', kind: 'CIRCLE', center: { lat: 20, lng: 73 }, radiusM: 100, link: { kind: 'GEOFENCE', id: 'g' } }], withoutPosition: { count: 0, items: [] } },
        { layer: 'beats', total: 0, stopsHidden: true, paths: [], withoutPosition: { count: 1, items: [{ id: 'b1', title: 'Beat', link: { kind: 'BEAT', id: 'b1' } }] } },
      ],
    };
    const m = parseLayerMap(raw)!;
    expect(m.layers.map((l) => l.layer)).toEqual(['customers', 'geofences', 'beats']);
    expect(m.layers[0]!.points!.map((p) => p.id)).toEqual(['a']);
    expect(m.layers[1]).toMatchObject({ total: 2500, truncated: true });
    expect(m.layers[2]).toMatchObject({ stopsHidden: true });
    expect(outlinesOf(m)).toEqual([expect.objectContaining({ id: 'geofences:g', kind: 'CIRCLE', radiusM: 100 })]);
  });
  it('the map draws one outline per shape and one line per beat the list lists', () => {
    expect(outlinesOf(MAP)).toHaveLength(MAP.layers.flatMap((l) => l.shapes ?? []).length);
    expect(linesOf(MAP)).toHaveLength(MAP.layers.flatMap((l) => l.paths ?? []).length);
  });
  it('the calendar reads leniently: an unknown cell is left out, never the whole answer', () => {
    const raw = JSON.parse(JSON.stringify(CAL)) as { days: { cells: Record<string, unknown>[] }[] };
    raw.days[0]!.cells.push({ layer: 'weather', count: '3' });
    const c = parseCalendar(raw)!;
    expect(c.days).toHaveLength(CAL.days.length);
    expect(c.days[0]!.cells.map((x) => x.layer)).not.toContain('weather');
  });
});

describe('mock server', () => {
  it('S1: without any layer’s key the map answers the same for a person who exists and one who does not', async () => {
    const m = mock(['portal.mobile.access']);
    const real = await m.layerMap(layerMapQuery(['customers'], DAY, 'u-1'));
    const unknown = await m.layerMap(layerMapQuery(['customers'], DAY, 'nobody'));
    expect(real).toEqual(unknown);
    expect(real.omitted).toEqual([{ layer: 'customers', reason: 'PERMISSION' }]);
  });
  it('the calendar of somebody else: 403 without any layer, 404 outside the team', async () => {
    await expect(mock(['portal.mobile.access']).calendar(calendarQuery('2027-01', 'u-1'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(mock().calendar(calendarQuery('2027-01', 'u-3'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('L1: beats without the customers’ key come without stops and say why', async () => {
    const m = await mock(MANAGER.filter((k) => k !== 'customer.record.view')).layerMap(layerMapQuery(['beats'], DAY, null));
    expect(m.layers[0]).toMatchObject({ layer: 'beats', stopsHidden: true, paths: [] });
    expect((await mock().layerMap(layerMapQuery(['beats'], DAY, null))).layers[0]!.stopsHidden).toBeUndefined();
  });
  it('a completed visit of somebody else without the timeline key is at the customer', () => {
    const done = MAP.layers.find((l) => l.layer === 'visits_completed')!;
    expect(done.points!.length).toBeGreaterThan(0);
    expect(done.points!.every((p) => p.at === 'CUSTOMER')).toBe(true);
  });
});

describe('requests and navigation', () => {
  beforeEach(() => {
    jest.mocked(actions.calendar).mockRestore();
    jest.mocked(actions.layerMap).mockRestore();
  });
  it('the calendar and the map are asked with the person, the month or the day and the layers', async () => {
    const cal = jest.spyOn(api, 'calendar').mockResolvedValue(CAL);
    const map = jest.spyOn(api, 'layerMap').mockResolvedValue(MAP);
    await actions.calendar('2027-01', 'u-1');
    await actions.layerMap(DEFAULT_MAP_LAYERS, DAY, null);
    expect(cal).toHaveBeenCalledWith({ from: '2027-01-01', to: '2027-01-31', userId: 'u-1' });
    expect(map).toHaveBeenCalledWith({ layers: DEFAULT_MAP_LAYERS.join(','), date: DAY });
  });
  it('offline nothing is asked, and the answer says why', async () => {
    useApp.setState({ online: false });
    const cal = jest.spyOn(api, 'calendar');
    const map = jest.spyOn(api, 'layerMap');
    expect((await actions.calendar('2027-01', null)).error).toMatchObject({ code: 'NETWORK_ERROR' });
    expect((await actions.layerMap(DEFAULT_MAP_LAYERS, DAY, 'u-1')).error).toMatchObject({ code: 'NETWORK_ERROR' });
    expect(cal).not.toHaveBeenCalled();
    expect(map).not.toHaveBeenCalled();
  });
  it('the calendar entry needs no key (own calendar)', () => {
    expect(isNavScreenAllowed('calendar', boot(['portal.mobile.access']))).toBe(true);
  });
});

describe('calendar screen', () => {
  it('month, basis in words, the chosen day; an unknown count is "—" with its reason, never 0', async () => {
    jest.spyOn(actions, 'calendar').mockResolvedValue(cached(unknownCell(CAL, CAL.today)) as never);
    render(<CalendarRoute />);
    expect(await screen.findByTestId('calendar-month-grid')).toBeTruthy();
    expect(screen.getByTestId('calendar-basis').props.children).toBe(i18n.t(basisKey(CAL), { name: CAL.subject.name }));
    expect(screen.getByTestId('calendar-cell-completed_visits-count').props.children).toBe('—');
    expect(screen.getByTestId('calendar-cell-completed_visits-reason')).toBeTruthy();
  });
  it('mixed is said in words, with the organization’s calendar as the basis', async () => {
    jest.spyOn(actions, 'calendar').mockResolvedValue(cached({ ...CAL, mixed: true, calendarBasis: 'ORG_DEFAULT' as const }) as never);
    render(<CalendarRoute />);
    expect(await screen.findByTestId('calendar-mixed')).toBeTruthy();
    expect(screen.getByTestId('calendar-basis').props.children).toBe(i18n.t('workCalendar.basis.org'));
  });
  it('layers left out are named', async () => {
    jest.spyOn(actions, 'calendar').mockResolvedValue(cached({ ...CAL, omitted: [{ layer: 'tasks' as const, reason: 'PERMISSION' as const }, { layer: 'leave' as const, reason: 'MODULE' as const }] }) as never);
    render(<CalendarRoute />);
    expect(await screen.findByTestId('calendar-omitted')).toBeTruthy();
    expect(screen.getByTestId('calendar-omitted-module')).toBeTruthy();
  });
  it('an item opens its screen; "Show on the map" opens the layers of that day', async () => {
    render(<CalendarRoute />);
    const items = await screen.findAllByTestId(/^calendar-item-/);
    fireEvent.press(items[0]!);
    expect(router.push).toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('calendar-show-map'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(app)/layer-map', params: { date: expect.any(String) } });
  });
  it('look on the simulator: somebody who may see no layer is not sent to an empty map', async () => {
    useApp.setState({ bootstrap: boot(['portal.mobile.access']) });
    render(<CalendarRoute />);
    await screen.findByTestId('calendar-day');
    expect(screen.queryByTestId('calendar-show-map')).toBeNull();
    act(() => useApp.setState({ bootstrap: boot(['portal.mobile.access', 'beat.record.view']) }));
    expect(screen.getByTestId('calendar-show-map')).toBeTruthy();
    // review of aa73a9e: the key alone is not enough, the module of the layer is needed too
    act(() => useApp.setState({ bootstrap: { ...boot(['portal.mobile.access', 'plan.record.view']), modules: ['visits', 'customers'] } as never }));
    expect(screen.queryByTestId('calendar-show-map')).toBeNull();
  });
  it('P5: from the own calendar the map is asked for the own places (never the whole scope as "mine")', async () => {
    useApp.setState({ me: { ...(useApp.getState().me ?? {}), user: { ...(useApp.getState().me?.user ?? {}), id: 'u-me' } } } as never);
    render(<CalendarRoute />);
    fireEvent.press(await screen.findByTestId('calendar-show-map'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(app)/layer-map', params: { date: expect.any(String), userId: 'u-me' } });
    useApp.setState({ me: null } as never);
  });
  it('offline with the last copy: shown with the time it was read', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'calendar').mockResolvedValue({ ...cached(CAL), error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    render(<CalendarRoute />);
    expect(await screen.findByTestId('calendar-stale')).toBeTruthy();
    expect(screen.getByTestId('calendar-month-grid')).toBeTruthy();
  });
  it('offline without a copy: says so', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'calendar').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    render(<CalendarRoute />);
    expect(await screen.findByText(i18n.t('workCalendar.offlineEmpty'))).toBeTruthy();
  });
  it('no access: says so', async () => {
    jest.spyOn(actions, 'calendar').mockResolvedValue({ cached: null, error: new ApiError('FORBIDDEN', 'x', false) } as never);
    render(<CalendarRoute />);
    expect(await screen.findByText(i18n.t('workCalendar.noAccess'))).toBeTruthy();
  });
  it('an error without a copy: Retry', async () => {
    jest.spyOn(actions, 'calendar').mockResolvedValue({ cached: null, error: new ApiError('INTERNAL_ERROR', 'x', true) } as never);
    render(<CalendarRoute />);
    expect(await screen.findByText(i18n.t('common.retry'))).toBeTruthy();
  });
});

describe('P3 review', () => {
  const item = (o: object) => ({ id: 'i1', title: 'Shop', time: null, state: 'PLANNED', link: { kind: 'PLAN_ITEM', id: 'i1', date: CAL.today }, ...o });
  const withDay = (day: object): CalendarAnswer => parseCalendar({ ...CAL, days: CAL.days.map((d) => (d.date === CAL.today ? { ...d, ...day } : d)) })!;
  const strings = () => screen.UNSAFE_root.findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string').map((n) => n.props.children as string);

  it('P2: an attendance entry without a title is named by its layer, the state label below; the mock sends it like the server', async () => {
    const att = (await mock().calendar(calendarQuery('2027-01', null))).days.flatMap((d) => d.cells).find((c) => c.layer === 'attendance' && c.items?.length)!;
    expect(att.items![0]).toMatchObject({ title: '', stateLabel: 'Present' });
    jest.spyOn(actions, 'calendar').mockResolvedValue(cached(withDay({ cells: [{ layer: 'attendance', count: '1', items: [item({ title: '', state: 'PRESENT', stateLabel: 'Present', link: { kind: 'ATTENDANCE', id: 'i1', date: CAL.today } })] }] })) as never);
    render(<CalendarRoute />);
    const row = await screen.findByTestId('calendar-item-i1');
    const lines = row.findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string').map((n) => n.props.children as string);
    expect(lines).toEqual([i18n.t('workCalendar.layer.attendance'), 'Present']);
  });
  it('holidays are read out: named, without a name, half and optional (grid and day alike)', async () => {
    const read = async (off: object) => {
      jest.spyOn(actions, 'calendar').mockResolvedValue(cached(withDay({ off: [off] })) as never);
      const r = render(<CalendarRoute />);
      await screen.findByTestId('calendar-month-grid');
      const a11y = screen.getByTestId('calendar-day-' + CAL.today).props.accessibilityLabel as string;
      const shown = screen.getByTestId('calendar-off-0').props.children as string;
      r.unmount();
      return { a11y, shown };
    };
    const unnamed = await read({ kind: 'HOLIDAY', name: null });
    expect(unnamed.shown).toBe(i18n.t('workCalendar.holiday'));
    expect(unnamed.a11y).toContain(i18n.t('workCalendar.holiday'));
    const holi = await read({ kind: 'HOLIDAY', name: 'Holi', half: true, optional: true });
    expect(holi.shown).toBe(['Holi', i18n.t('workCalendar.half'), i18n.t('workCalendar.optional')].join(' · '));
    expect(holi.a11y).toContain(holi.shown);
  });
  it('P3: another person’s calendar is online only and never kept; the own month (also asked with the own id) is kept', async () => {
    jest.mocked(actions.calendar).mockRestore();
    useApp.setState({ me: { user: { id: 'u-me' } } } as never);
    const cal = jest.spyOn(api, 'calendar').mockResolvedValue(CAL);
    const kept = jest.spyOn(sessionVault, 'setJSON').mockResolvedValue(undefined as never);
    expect((await actions.calendar('2027-01', 'u-1')).cached?.data).toEqual(CAL);
    expect(kept).not.toHaveBeenCalled();
    expect((await actions.calendar('2027-01', 'u-me')).cached?.data).toEqual(CAL);
    expect(kept).toHaveBeenCalledWith(expect.stringContaining('calendar:7:me:2027-01'), expect.anything());
    expect(cal.mock.calls.map((c) => c[0])).toEqual([{ from: '2027-01-01', to: '2027-01-31', userId: 'u-1' }, { from: '2027-01-01', to: '2027-01-31', mine: '1' }]);
    useApp.setState({ online: false });
    expect(await actions.calendar('2027-01', 'u-1')).toMatchObject({ cached: null, error: { code: 'NETWORK_ERROR' } });
    expect(cal).toHaveBeenCalledTimes(2);
    useApp.setState({ me: null } as never);
  });
  it('P4: the question follows the month shown (past midnight at a month’s end)', async () => {
    render(<CalendarRoute />);
    await screen.findByTestId('calendar-month-grid');
    const shown = jest.mocked(actions.calendar).mock.calls.at(-1)![0];
    fireEvent.press(screen.getByTestId('calendar-next'));
    await waitFor(() => expect(actions.calendar).toHaveBeenLastCalledWith(shiftMonth(shown, 1), null));
  });
  it('look on the simulator: the month has the room between two arrows named in words; the grid stops growing before a number breaks', async () => {
    render(<CalendarRoute />);
    await screen.findByTestId('calendar-month-grid');
    expect(screen.getByTestId('calendar-prev').props.accessibilityLabel).toBe(i18n.t('workCalendar.prevMonth'));
    expect(screen.getByTestId('calendar-next').props.accessibilityLabel).toBe(i18n.t('workCalendar.nextMonth'));
    expect(screen.queryByText(i18n.t('workCalendar.prevMonth'))).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId('calendar-month').props.style)).toMatchObject({ flex: 1 });
    const grid = screen.getByTestId('calendar-month-grid').findAllByType(Text).filter((x) => typeof x.props.children === 'number' || x.props.testID?.startsWith('calendar-marks-'));
    expect(grid.length).toBeGreaterThan(28);
    for (const x of grid) expect(x.props.maxFontSizeMultiplier).toBeLessThanOrEqual(1.3);
  });
  it('look on the simulator: an item without a time and a state has no empty second line', async () => {
    jest.spyOn(actions, 'calendar').mockResolvedValue(cached(withDay({ cells: [{ layer: 'planned_visits', count: '1', items: [item({ state: null })] }] })) as never);
    render(<CalendarRoute />);
    const it1 = await screen.findByTestId('calendar-item-i1');
    expect(it1.findAllByType(Text).map((x) => x.props.children)).toEqual(['Shop']);
  });
  it('a plan item opens the week of its day, not a new plan', () => {
    expect(targetOf(item({}) as never, null)).toEqual({ pathname: '/(app)/plans', params: { week: CAL.today } });
  });
  it('P1: the map list shows no raw state codes', async () => {
    const m = parseLayerMap({ date: DAY, omitted: [], layers: [{ layer: 'visits_planned', total: 1, points: [{ id: 'p', lat: 20, lng: 73, title: 'Shop p', state: 'PLANNED', link: { kind: 'VISIT', id: 'p' } }], withoutPosition: { count: 1, items: [{ id: 'w', title: 'Shop w', state: 'PENDING', link: { kind: 'VISIT', id: 'w' } }] } }] })!;
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(m) as never);
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-visits_planned');
    expect(strings().join(' | ')).not.toMatch(/PLANNED|PENDING/);
  });
  it('B9: the state stands in the organization’s words below the name, on the list and on the pin; the mock sends it', async () => {
    const m = parseLayerMap({ date: DAY, omitted: [], layers: [{ layer: 'visits_completed', total: 1, points: [{ id: 'p', lat: 20, lng: 73, title: 'Shop p', state: 'COMPLETED', stateLabel: 'Done and paid', at: 'CUSTOMER', link: { kind: 'VISIT', id: 'p' } }], withoutPosition: { count: 1, items: [{ id: 'w', title: 'Shop w', state: 'PENDING', stateLabel: 'Waiting', link: { kind: 'VISIT', id: 'w' } }] } }] })!;
    expect(pinsOf(m, (l) => l)[0]).toMatchObject({ title: 'Shop p', detail: 'visits_completed · Done and paid' });
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(m) as never);
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-visits_completed');
    const all = strings().join(' | ');
    expect(all).toMatch(/Done and paid · /);
    expect(all).toContain('Waiting');
    expect(all).not.toMatch(/COMPLETED|PENDING/);
    const served = await mock().layerMap(layerMapQuery(['visits_planned', 'visits_completed'], DAY, null));
    for (const l of served.layers) for (const p of l.points ?? []) expect(p.stateLabel).toEqual(expect.any(String));
  });
  it('an unreadable total or count without a position is "—", never 0', async () => {
    const m = parseLayerMap({ date: DAY, omitted: [], layers: [{ layer: 'customers', total: 'x', points: [], withoutPosition: { count: 'x', items: [{ id: 'w', title: 'Shop w', link: { kind: 'CUSTOMER', id: 'w' } }] } }] })!;
    expect(m.layers[0]).toMatchObject({ total: null, withoutPosition: { count: null } });
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(m) as never);
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-customers');
    expect(strings().join(' | ')).toContain(i18n.t('layerMap.totalUnknown'));
    expect(screen.getByTestId('layer-map-without-customers').props.children).toBe(i18n.t('layerMap.withoutUnknown'));
    expect(screen.queryByTestId('layer-map-empty')).toBeNull();
  });
  it('more people than one page: searched on the server; the chosen person stays offered', async () => {
    const people = jest.mocked(actions.placePeople);
    people.mockImplementation(async (_s, q) =>
      q ? { available: true, items: [{ id: 'u-77', code: 'EMP-0077', name: 'Sunil More' }], page: 1, hasMore: false } : { available: true, items: [{ id: 'u-1', code: 'EMP-0001', name: 'Rahul Patil' }], page: 1, hasMore: true },
    );
    render(<CalendarRoute />);
    fireEvent.changeText(await screen.findByTestId('calendar-person-search'), 'Sun');
    await waitFor(() => expect(people).toHaveBeenLastCalledWith('CALENDAR', 'Sun'), { timeout: 3000 });
    fireEvent.press(await screen.findByTestId('calendar-person-u-77'));
    await waitFor(() => expect(actions.calendar).toHaveBeenLastCalledWith(expect.any(String), 'u-77'));
    fireEvent.changeText(screen.getByTestId('calendar-person-search'), '');
    await waitFor(() => expect(people).toHaveBeenLastCalledWith('CALENDAR', null), { timeout: 3000 });
    expect(await screen.findByTestId('calendar-person-u-77')).toBeTruthy();
  });
  it('a people search without a hit says so; a failed one says so and can be tried again', async () => {
    const people = jest.mocked(actions.placePeople);
    let fail = false;
    people.mockImplementation(async (_s, q) => {
      if (!q) return { available: true, items: [{ id: 'u-1', code: 'EMP-0001', name: 'Rahul Patil' }], page: 1, hasMore: true };
      if (fail) throw new ApiError('NETWORK_ERROR', 'x', true);
      return { available: true, items: [], page: 1, hasMore: false };
    });
    render(<CalendarRoute />);
    fireEvent.changeText(await screen.findByTestId('calendar-person-search'), 'Zed');
    expect(await screen.findByTestId('calendar-person-search-none', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText(i18n.t('workCalendar.searchNone', { q: 'Zed' }))).toBeTruthy();
    fail = true;
    fireEvent.changeText(screen.getByTestId('calendar-person-search'), 'Zedd');
    expect(await screen.findByTestId('calendar-person-search-failed', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByTestId('calendar-person-search-none')).toBeNull();
    fail = false;
    fireEvent.press(screen.getByTestId('calendar-person-search-retry'));
    expect(await screen.findByTestId('calendar-person-search-none')).toBeTruthy();
    expect(screen.queryByTestId('calendar-person-search-failed')).toBeNull();
    // "Me" is still there to go back to
    expect(screen.getByTestId('calendar-person-')).toBeTruthy();
  });
  it('offline with another person chosen: says that needs internet; "Me" stays selectable', async () => {
    jest.mocked(actions.calendar).mockImplementation(async (_m, u) => (u ? { cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } : cached(CAL)) as never);
    render(<CalendarRoute />);
    fireEvent.press(await screen.findByTestId('calendar-person-u-1'));
    await waitFor(() => expect(actions.calendar).toHaveBeenLastCalledWith(expect.any(String), 'u-1'));
    act(() => useApp.setState({ online: false }));
    expect(await screen.findByText(i18n.t('workCalendar.offlineOther', { name: 'Rahul Patil' }))).toBeTruthy();
    expect(screen.queryByText(/once with internet/)).toBeNull();
    // offline: only "Me" and the person chosen before
    expect(screen.getByTestId('calendar-person-u-1')).toBeTruthy();
    fireEvent.press(screen.getByTestId('calendar-person-'));
    await waitFor(() => expect(actions.calendar).toHaveBeenLastCalledWith(expect.any(String), null));
    expect(await screen.findByTestId('calendar-month-grid')).toBeTruthy();
    expect(screen.queryByTestId('calendar-person-search')).toBeNull();
  });
  it('one page of people: no search', async () => {
    render(<CalendarRoute />);
    await screen.findByTestId('calendar-person-u-1');
    expect(screen.queryByTestId('calendar-person-search')).toBeNull();
  });
});

describe('map layers screen', () => {
  beforeEach(() => useLocalSearchParams.mockReturnValue({ date: DAY, userId: 'u-1', name: 'Rahul Patil' }));
  it('review of aa73a9e: a layer needs its key and its module, as on the server; territories and geofences have none', () => {
    const can = (key: string, modules: string[]) => canSeeLayerMap({ ...boot([key]), modules } as never);
    for (const [key, module] of [['customer.record.view', 'customers'], ['plan.record.view', 'beat_planning'], ['visit.record.view', 'visits'], ['beat.record.view', 'beat_planning']] as const) {
      expect([key, can(key, [module]), can(key, MODULES.filter((m) => m !== module))]).toEqual([key, true, false]);
    }
    for (const key of ['territory.node.view', 'geofence.record.view']) expect([key, can(key, [])]).toEqual([key, true]);
    expect(can('task.record.view', MODULES)).toBe(false);
  });
  it('opened without any layer to see: says so, and asks the server for nothing', async () => {
    useApp.setState({ bootstrap: { ...boot(['portal.mobile.access', 'plan.record.view']), modules: ['visits'] } as never });
    (actions.layerMap as jest.Mock).mockClear();
    render(<LayerMapRoute />);
    expect(screen.getByTestId('permission-denied')).toBeTruthy();
    expect(screen.queryByTestId('layer-map-screen')).toBeNull();
    expect(actions.layerMap).not.toHaveBeenCalled();
  });
  it('each layer as a list, asked for that person and day', async () => {
    render(<LayerMapRoute />);
    expect(await screen.findByTestId('layer-map-list-customers')).toBeTruthy();
    expect(actions.layerMap).toHaveBeenCalledWith(DEFAULT_MAP_LAYERS, DAY, 'u-1');
    for (const l of MAP.layers) if (DEFAULT_MAP_LAYERS.includes(l.layer)) for (const p of l.points ?? []) expect(screen.getByTestId(`layer-map-row-${l.layer}-${p.id}`)).toBeTruthy();
  });
  it('at CUSTOMER: only where it is shown, nothing about why', async () => {
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-visits_completed');
    const text = screen.UNSAFE_root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string).join(' | ');
    expect(text).toContain(i18n.t('layerMap.atCustomer'));
    for (const word of ['permission', 'hidden', 'access', 'privacy']) expect(text.toLowerCase()).not.toContain(word);
  });
  it('more than the server sent, and beats without stops, are said in words', async () => {
    const more: LayerMapAnswer = {
      ...MAP,
      layers: [
        { layer: 'geofences', total: 2500, truncated: true, shapes: [{ id: 'g', title: 'Fence', link: { kind: 'GEOFENCE', id: 'g' }, kind: 'CIRCLE', center: { lat: 20, lng: 73 }, radiusM: 100 }], withoutPosition: { count: 0, items: [] } },
        { layer: 'beats', total: 0, stopsHidden: true, paths: [], withoutPosition: { count: 1, items: [{ id: 'b1', title: 'Beat one', link: { kind: 'BEAT', id: 'b1' } }] } },
      ],
    };
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(more) as never);
    render(<LayerMapRoute />);
    expect(await screen.findByTestId('layer-map-truncated-geofences')).toBeTruthy();
    expect(screen.getByTestId('layer-map-stops-hidden-beats')).toBeTruthy();
    expect(screen.getByTestId('layer-map-row-beats-nopos-b1')).toBeTruthy();
  });
  it('layers left out are named; with every layer left out nothing is known, so no "nothing to show"', async () => {
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached({ ...MAP, layers: [], omitted: [{ layer: 'customers' as const, reason: 'PERMISSION' as const }, { layer: 'beats' as const, reason: 'MODULE' as const }] }) as never);
    render(<LayerMapRoute />);
    expect(await screen.findByTestId('layer-map-omitted')).toBeTruthy();
    expect(screen.getByTestId('layer-map-omitted-module')).toBeTruthy();
    expect(screen.queryByTestId('layer-map-empty')).toBeNull();
  });
  it('offline with the last copy: shown with the time it was read', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'layerMap').mockResolvedValue({ ...cached(MAP), error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    render(<LayerMapRoute />);
    expect(await screen.findByTestId('layer-map-as-of')).toBeTruthy();
    expect(screen.getByTestId('layer-map-list-customers')).toBeTruthy();
  });
  it('offline without a copy: says so and opens the own day’s map', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'layerMap').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    render(<LayerMapRoute />);
    expect(await screen.findByText(i18n.t('layerMap.offline'))).toBeTruthy();
    fireEvent.press(screen.getByText(i18n.t('map.title')));
    expect(router.push).toHaveBeenCalledWith('/(app)/map');
  });
  it('no access: says so', async () => {
    jest.spyOn(actions, 'layerMap').mockResolvedValue({ cached: null, error: new ApiError('NOT_FOUND', 'x', false) } as never);
    render(<LayerMapRoute />);
    expect(await screen.findByText(i18n.t('layerMap.noAccess'))).toBeTruthy();
  });
  it('no layer chosen: says so', async () => {
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-customers');
    for (const l of DEFAULT_MAP_LAYERS) fireEvent.press(screen.getByTestId(`layer-map-layer-${l}`));
    expect(await screen.findByTestId('layer-map-none')).toBeTruthy();
  });
});

const BANNED: Record<'hi' | 'mr', string[]> = {
  hi: ['सेव', 'नक्श', 'मंज़ूर', 'हाज़िर'],
  mr: ['सेव्ह', 'इंटरनेटशी जोडा', 'पाठपुराव', 'ड्राफ्ट', 'प्लान', 'परत घे'],
};
describe('texts', () => {
  it('no banned words, Latin digits, the plain word for a holiday', () => {
    for (const lng of ['hi', 'mr'] as const) {
      const all = JSON.stringify([i18n.getResource(lng, 'translation', 'workCalendar'), i18n.getResource(lng, 'translation', 'layerMap')]);
      for (const w of BANNED[lng]) expect(all).not.toContain(w);
      expect(all).not.toMatch(/[०-९]/);
    }
    expect(i18n.getResource('hi', 'translation', 'workCalendar.holiday')).toBe('छुट्टी');
  });
  it('tenant terms, never fixed words for them (en)', () => {
    const values = (o: unknown): string[] => (typeof o === 'string' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(values) : []);
    const en = values([i18n.getResource('en', 'translation', 'workCalendar'), i18n.getResource('en', 'translation', 'layerMap')]);
    expect(en.filter((v) => /\b(visits?|customers?|beats?|tasks?|territory|territories)\b/i.test(v.replace(/\{\{[a-z_]+\}\}/g, '')))).toEqual([]);
  });
});

describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await act(async () => void (await i18n.changeLanguage(lang)));
  });
  it('calendar renders, no raw keys', async () => {
    render(<CalendarRoute />);
    expect(await screen.findByTestId('calendar-day')).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
  it('map layers render, no raw keys', async () => {
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    expect(await screen.findByTestId('layer-map-list-customers')).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});

describe('P3 review 2 (aa09bceb: should 1–5)', () => {
  const offline = new ApiError('NETWORK_ERROR', 'Offline', true);
  /** The vault as a plain map, so that what is kept on the phone can be read back. */
  const vault = () => {
    const store = new Map<string, unknown>();
    jest.spyOn(sessionVault, 'getJSON').mockImplementation((async (k: string) => (store.has(k) ? structuredClone(store.get(k)) : null)) as never);
    jest.spyOn(sessionVault, 'setJSON').mockImplementation((async (k: string, v: unknown) => void store.set(k, structuredClone(v))) as never);
    jest.spyOn(sessionVault, 'remove').mockImplementation((async (k: string) => void store.delete(k)) as never);
    return store;
  };
  const mapKeys = (store: Map<string, unknown>) => [...store.keys()].filter((k) => k.includes('layerMap:') && !k.includes('index:')).map((k) => k.slice(k.indexOf('layerMap:')));

  it('1: a copy read yesterday, offline this morning: today is chosen and marked, not the day of the copy', async () => {
    const month = CAL.today.slice(0, 7);
    const now = `${month}-20`;
    jest.useFakeTimers({ now: Date.parse(`${now}T04:00:00Z`), doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'nextTick', 'queueMicrotask', 'performance'] as never });
    try {
      useApp.setState({ online: false });
      jest.spyOn(actions, 'calendar').mockResolvedValue({ ...cached({ ...CAL, today: `${month}-19` }), error: offline } as never);
      render(<CalendarRoute />);
      await screen.findByTestId('calendar-month-grid');
      const chosen = CAL.days.map((x) => x.date).filter((x) => screen.queryByTestId(`calendar-day-${x}`)?.props.accessibilityState?.selected);
      expect(chosen).toEqual([now]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('2: only the own map day is kept; another person’s and the team’s are online only, and copies kept before go', async () => {
    jest.mocked(actions.layerMap).mockRestore();
    const store = vault();
    useApp.setState({ me: { user: { id: 'u-me' } } } as never);
    // a copy of a colleague's day kept by the build before
    store.set('field.read.v1:layerMap:7:u-1:2027-01-08:customers', { data: MAP, fetchedAt: NOW });
    store.set('field.read.v1:index:layerMap:', ['layerMap:7:u-1:2027-01-08:customers']);
    const get = jest.spyOn(api, 'layerMap').mockResolvedValue(MAP);
    expect((await actions.layerMap(['customers'], DAY, 'u-1')).cached?.data).toEqual(MAP);
    expect((await actions.layerMap(['customers'], DAY, null)).cached?.data).toEqual(MAP);
    expect(mapKeys(store)).toEqual([]);
    expect((await actions.layerMap(['customers'], DAY, 'u-me')).cached?.data).toEqual(MAP);
    expect(mapKeys(store)).toEqual([`layerMap:7:me:${DAY}:customers`]);
    useApp.setState({ online: false });
    expect(await actions.layerMap(['customers'], DAY, 'u-1')).toMatchObject({ cached: null, error: { code: 'NETWORK_ERROR' } });
    expect(get).toHaveBeenCalledTimes(3);
    useApp.setState({ me: null } as never);
  });

  it('3: offline, the own day with one layer less comes from the copy that holds it, cut to the asked layers', async () => {
    jest.mocked(actions.layerMap).mockRestore();
    vault();
    useApp.setState({ me: { user: { id: 'u-me' } } } as never);
    jest.spyOn(api, 'layerMap').mockResolvedValue(MAP);
    await actions.layerMap(DEFAULT_MAP_LAYERS, DAY, 'u-me');
    useApp.setState({ online: false });
    const fewer = DEFAULT_MAP_LAYERS.filter((l) => l !== 'visits_pending');
    const r = await actions.layerMap(fewer, DAY, 'u-me');
    expect(r.cached?.data.layers.map((l) => l.layer)).toEqual(fewer.filter((l) => MAP.layers.some((x) => x.layer === l)));
    expect(r.error).toMatchObject({ code: 'NETWORK_ERROR' });
    // a layer the copy does not hold: nothing
    expect((await actions.layerMap(['geofences'], DAY, 'u-me')).cached).toBeNull();
    useApp.setState({ me: null } as never);
  });

  it('3 (screen): offline, a layer switched off keeps what the phone already shows of the others', async () => {
    useApp.setState({ online: false });
    jest
      .spyOn(actions, 'layerMap')
      .mockImplementation((async (l: readonly string[]) => (l.length === DEFAULT_MAP_LAYERS.length ? { ...cached(MAP), error: offline } : { cached: null, error: offline })) as never);
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-customers');
    await act(async () => void fireEvent.press(screen.getByTestId('layer-map-layer-visits_pending')));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(screen.queryByTestId('layer-map-list-customers')).not.toBeNull();
    expect(screen.queryByTestId('layer-map-list-visits_pending')).toBeNull();
    expect(screen.getByTestId('layer-map-as-of')).toBeTruthy();
  });

  it('4: every layer left out: not "nothing to show for this day"', async () => {
    const none = parseLayerMap({ date: DAY, layers: [], omitted: [{ layer: 'customers', reason: 'PERMISSION' }] })!;
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(none) as never);
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-omitted');
    expect(screen.queryByTestId('layer-map-empty')).toBeNull();
  });

  it('5: a layer with many objects lists 100 at first, then 100 more per "Show more"', async () => {
    const points = Array.from({ length: 230 }, (_, i) => ({ id: `p${i}`, lat: 20, lng: 73, title: `Shop ${i}`, link: { kind: 'CUSTOMER', id: `p${i}` } }));
    const big = parseLayerMap({ date: DAY, omitted: [], layers: [{ layer: 'customers', total: 230, points, withoutPosition: { count: 0, items: [] } }] })!;
    jest.spyOn(actions, 'layerMap').mockResolvedValue(cached(big) as never);
    useLocalSearchParams.mockReturnValue({ date: DAY });
    render(<LayerMapRoute />);
    await screen.findByTestId('layer-map-list-customers');
    const rows = () => screen.queryAllByTestId(/^layer-map-row-customers-p\d+$/).length;
    expect(rows()).toBe(100);
    expect(screen.getByTestId('layer-map-showing-customers')).toBeTruthy();
    await act(async () => void fireEvent.press(screen.getByTestId('layer-map-more-customers')));
    expect(rows()).toBe(200);
    await act(async () => void fireEvent.press(screen.getByTestId('layer-map-more-customers')));
    expect(rows()).toBe(230);
    expect(screen.queryByTestId('layer-map-more-customers')).toBeNull();
  });
});
