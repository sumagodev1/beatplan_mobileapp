/**
 * Review of 2140d11. M1: an answer that took long (the second try of a busy server) never replaces the answer to what
 * the person asked afterwards. W2: a kept answer shown because the server is busy says so; "offline" is said only to
 * somebody who is offline.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import IssuesRoute from '../app/(app)/issues/index';
import LayerMapRoute from '../app/(app)/layer-map';
import CalendarRoute from '../app/(app)/calendar';
import TargetsScreen from '../app/(app)/targets';
import TeamFiguresRoute from '../app/(app)/team-figures';
import { sessionVault } from '../core/db/sessionVault';
import { actions, api, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { ApiError } from '../core/api/types';
import { parseCalendar } from '../core/insights/calendar';
import { parseLayerMap } from '../core/insights/layerMap';
import type { IssueBox } from '../core/issues';
import { createMockInsights } from '../core/api/mockInsights';
import { TEAM_FIGURE_CODES_FALLBACK, valuesRequest } from '../core/insights/teamFigures';
import { parseMyTargets, TARGETS_CACHE_KEY, type TargetPeriodKind } from '../core/targets';
import i18n, { formatDateTime } from '../i18n';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { warmUpReactNative } from '../testing/warmUp';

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

const wire = (kind: TargetPeriodKind, type: Record<string, unknown> = { code: 'VISIT', labels: { en: 'Visit' }, unit: 'COUNT' }, actual = 30, target = 100) =>
  parseMyTargets({
    periodKind: kind, periodId: `per-${kind}`, periodStart: '2020-01-01', periodEnd: '2099-12-31', periodLabel: '', asOf: null,
    items: [{ typeCode: type.code, type, target, planned: null, actual, gap: null, achievementPct: 30 }],
  })!;
const kept = (kind: TargetPeriodKind) => ({ data: wire(kind), fetchedAt: 1 });
const LANGS = ['en', 'hi', 'mr'] as const;
const ALL = ['portal.mobile.access', 'plan.record.view', 'visit.record.view', 'task.record.view', 'att.record.view', 'customer.record.view', 'territory.node.view', 'beat.record.view', 'target.record.view', 'issue.record.create', 'dashboard.team.view'];
const busy = () => new ApiError('RATE_LIMITED', 'x', true, { reason: 'TOO_MANY_RUNNING', scope: 'PERSON', retryAfterSeconds: 5 }, 429);
const offline = () => new ApiError('NETWORK_ERROR', 'x', true);
/** Everything on the screen that is text, in order. */
const words = (n: unknown = screen.toJSON()): string => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(words).join('|') : n ? words((n as { children?: unknown }).children ?? '') : '');
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(async () => {
  await i18n.changeLanguage('en');
  useApp.setState({ online: true, session: 'signedIn', bootstrap: { ...demoBootstrap, channels: ['WEB', 'MOBILE'], permissions: [...new Set([...demoBootstrap.permissions, ...ALL])] } as Bootstrap });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => i18n.changeLanguage('en'));

describe('My targets: an overtaken answer', () => {
  it('while a slow answer is waited for, the kept figures stay with their time (they gave way to "Loading…")', async () => {
    jest.spyOn(actions, 'cachedTargets').mockImplementation((async (k: TargetPeriodKind) => kept(k)) as never);
    let end!: (v: unknown) => void;
    jest.spyOn(actions, 'myTargets').mockImplementation((() => new Promise((r) => { end = r; })) as never);
    render(<TargetsScreen />);
    await settle();
    expect(screen.getByTestId('target-row-VISIT')).toBeTruthy();
    expect(screen.getByTestId('targets-kept')).toHaveTextContent(i18n.t('targets.homeAsOf', { time: formatDateTime(kept('MONTH').fetchedAt, 'en') }));
    await act(async () => end({ cached: kept('MONTH') }));
    await settle();
    expect(screen.queryByTestId('targets-kept')).toBeNull();
    expect(screen.getByTestId('target-row-VISIT')).toBeTruthy();
  });
  it.each([['answers late', true], ['is refused again', false]])('the month waits, the person taps "This week", then the month %s: the week stays', async (_n, ok) => {
    let end!: (v: unknown) => void;
    jest.spyOn(actions, 'myTargets').mockImplementation(((k: TargetPeriodKind) => (k === 'MONTH' ? new Promise((r) => { end = r; }) : Promise.resolve({ cached: kept(k) }))) as never);
    render(<TargetsScreen />);
    await settle();
    await act(async () => void fireEvent.press(screen.getByTestId(/WEEK$/)));
    expect(screen.getByTestId('target-row-VISIT')).toBeTruthy();
    const before = words();
    await act(async () => end(ok ? { cached: kept('MONTH') } : { cached: null, error: busy() }));
    await settle();
    expect(words()).toBe(before);
  });
  it('the month waits, the network goes, then it is refused: still "not on this phone yet"', async () => {
    let end!: (v: unknown) => void;
    jest.spyOn(actions, 'myTargets').mockImplementation((() => (useApp.getState().online ? new Promise((r) => { end = r; }) : Promise.resolve({ cached: null, error: offline() }))) as never);
    render(<TargetsScreen />);
    await settle();
    await act(async () => useApp.setState({ online: false }));
    await settle();
    expect(words()).toContain(i18n.t('targets.offlineEmpty'));
    await act(async () => end({ cached: null, error: busy() }));
    await settle();
    expect(words()).toContain(i18n.t('targets.offlineEmpty'));
  });
  it('the late month leaves the week that was kept meanwhile; after another sign-in nothing is kept or shown', async () => {
    const vault = new Map<string, unknown>();
    jest.spyOn(sessionVault, 'getJSON').mockImplementation((async (k: string) => vault.get(k) ?? null) as never);
    jest.spyOn(sessionVault, 'setJSON').mockImplementation((async (k: string, v: unknown) => void vault.set(k, v)) as never);
    let end!: (v: unknown) => void;
    jest.spyOn(api, 'myTargets').mockImplementation(((k: TargetPeriodKind) => (k === 'MONTH' ? new Promise((r) => { end = r; }) : Promise.resolve(wire(k)))) as never);
    const month = actions.myTargets('MONTH');
    await settle();
    await actions.myTargets('WEEK');
    end(wire('MONTH'));
    await month;
    expect(Object.keys(vault.get(TARGETS_CACHE_KEY) as object).sort()).toEqual(['MONTH', 'WEEK']);
    vault.clear();
    const late = actions.myTargets('MONTH');
    await settle();
    useApp.setState({ session: 'signedOut' });
    end(wire('MONTH'));
    expect((await late).cached).toBeNull();
    expect(vault.size).toBe(0);
  });
});

it.each([['answers late', true], ['fails late', false]])('Issues: another box chosen while the first one loads, the first %s: the chosen box stays', async (_n, ok) => {
  let end!: (v: unknown) => void;
  let fail!: (e: unknown) => void;
  const page = (title: string) => ({ items: [{ id: title, title, status: 'OPEN', statusCategory: 'OPEN', commentCount: 0, createdAt: '2027-01-01T05:00:00.000Z', updatedAt: '2027-01-01T05:00:00.000Z' }], page: 1, hasMore: false });
  jest.spyOn(actions, 'myIssues').mockImplementation(((b: IssueBox) => (b === 'all' ? new Promise((r, x) => { end = r; fail = x; }) : Promise.resolve(page('Raised one')))) as never);
  render(<IssuesRoute />);
  await settle();
  await act(async () => void fireEvent.press(screen.getByTestId(/raised$/)));
  expect(screen.getByTestId('issue-Raised one')).toBeTruthy();
  const before = words();
  await act(async () => (ok ? end(page('From all')) : fail(offline())));
  await settle();
  expect(words()).toBe(before);
});

describe('a kept answer and a busy server', () => {
  const AT = Date.parse('2027-01-01T05:00:00.000Z');
  const DAY = '2027-01-01';
  let FIGURES: unknown;
  beforeAll(async () => {
    const m = createMockInsights({ now: () => AT, user: async () => ({ id: 'u-2', permissions: ['dashboard.team.view', 'portal.mobile.access'] }) });
    FIGURES = { values: await m.kpiValues(valuesRequest({ period: 'THIS_WEEK', teamId: null }, TEAM_FIGURE_CODES_FALLBACK)), people: null };
  });
  const MAP = parseLayerMap({ date: DAY, layers: [{ layer: 'customers', total: 0, truncated: false, items: [], withoutPosition: { count: 0, items: [] } }], omitted: [] });
  const CAL = parseCalendar({ from: '2027-01-01', to: '2027-01-31', today: DAY, subject: { kind: 'ME', id: 'u-1', name: 'A' }, layers: ['visits'], days: [{ date: DAY, off: [], cells: [] }], omitted: [], asOf: '' });
  const SCREENS = [
    ['My targets', 'targets-as-of', 'myTargets', () => <TargetsScreen />, () => kept('MONTH').data],
    ['Team figures', 'team-figures-stale', 'teamFigures', () => <TeamFiguresRoute />, () => FIGURES],
    ['Map', 'layer-map-as-of', 'layerMap', () => <LayerMapRoute />, () => MAP],
    ['Calendar', 'calendar-stale', 'calendar', () => <CalendarRoute />, () => CAL],
  ] as const;
  const show = async (i: number, online: boolean, error: ApiError) => {
    const [, id, method, ui, data] = SCREENS[i]!;
    useApp.setState({ online });
    jest.spyOn(actions, 'teamFilterOptions').mockResolvedValue({ available: false, items: [], page: 1, hasMore: false } as never);
    jest.spyOn(actions, method as 'myTargets').mockResolvedValue({ cached: { data: data(), fetchedAt: AT }, error } as never);
    const view = render(ui());
    const notice = words((await screen.findByTestId(id)) && within(id));
    expect(rawKeysOnScreen()).toEqual([]);
    view.unmount();
    return notice;
  };
  const within = (id: string) => {
    const find = (n: unknown): unknown => {
      if (!n || typeof n === 'string') return null;
      if (Array.isArray(n)) return n.map(find).find(Boolean) ?? null;
      const x = n as { props?: { testID?: string }; children?: unknown };
      return x.props?.testID === id ? x.children : find(x.children);
    };
    return find(screen.toJSON());
  };
  it.each(SCREENS.flatMap(([name], i) => LANGS.map((l) => [name, l, i] as const)))('%s, %s: the calm sentence with the time, no word of being offline', async (_n, lang, i) => {
    await i18n.changeLanguage(lang);
    const said = await show(i, true, busy());
    expect(said).toContain(i18n.t('errors.figuresBusyMine'));
    expect(said).toContain(formatDateTime(AT, lang));
    for (const k of ['targets.asOf', 'field.asOf']) expect(said).not.toContain(i18n.t(k, { time: formatDateTime(AT, lang) }));
    expect(said).not.toContain(i18n.t('insights.offlineTeam'));
  });
  // emulator round of build 12: the line to the server was cut while the phone was online
  it.each(SCREENS.flatMap(([name], i) => LANGS.map((l) => [name, l, i] as const)))('%s, %s: online, but the server is not reached: said as that, no word of being offline', async (_n, lang, i) => {
    await i18n.changeLanguage(lang);
    const said = await show(i, true, offline());
    expect(said).toContain(i18n.t('insights.serverNotReached'));
    expect(said).toContain(i18n.t('insights.lastAnswer', { time: formatDateTime(AT, lang) }));
    expect(said).not.toContain(i18n.t('errors.NETWORK_ERROR'));
    expect(said).not.toContain(i18n.t('targets.asOf', { time: formatDateTime(AT, lang) }));
  });
  it.each(SCREENS.map(([name], i) => [name, i] as const))('%s: offline as before', async (_n, i) => {
    const said = await show(i, false, offline());
    expect(said).not.toContain(i18n.t('errors.NETWORK_ERROR'));
    expect(said).toContain(formatDateTime(AT, 'en'));
  });
});
