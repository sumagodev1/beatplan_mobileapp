/**
 * PHASE11 §10 / P2 Team figures: the requests (codes, period, team filter, people sorted by name and paged), lenient
 * reading (a bad row / option is left out, never a crash), the mock (either surface key, 403 without, an unknown team
 * 404, `hiddenPeople` for a person who left the team without ORG scope), the copy key (never across a scope change),
 * the navigation entry, and the screen: tiles, people (tap → member page), total with its sentences, the team picker
 * only when offered, loading / empty / error / offline with the time of the last answer / permission denied —
 * en / hi / mr × light / dark without raw keys.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { MATRIX, rawKeysOnScreen } from '../testing/screenMatrix';
import { actions, api, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { createMockInsights } from '../core/api/mockInsights';
import { ApiError } from '../core/api/types';
import type { Bootstrap } from '../core/api/contracts';
import {
  parseBreakdown, parseFilterOptions, parseTeamFigures, peopleRequest, TEAM_FIGURE_CODES_FALLBACK, teamOptionsQuery, valuesRequest, type TeamFigures,
} from '../core/insights/teamFigures';
import { isNavScreenAllowed } from '../ui/navItems';
import TeamFiguresRoute from '../app/(app)/team-figures';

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

const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const MANAGER = ['dashboard.team.view', 'portal.mobile.access'];
const boot = (perms: string[] = MANAGER, over: Record<string, unknown> = {}): Bootstrap => ({ ...demoBootstrap, permissions: perms, authzVersion: 7, channels: ['WEB', 'MOBILE'], ...over }) as unknown as Bootstrap;
const NOW = Date.parse('2026-12-29T06:00:00Z');
const insights = (perms: string[], id = 'u-2') => createMockInsights({ now: () => NOW, user: async () => ({ id, permissions: perms }) });
const Q = { period: 'THIS_WEEK' as const, teamId: null };

let FIGURES: TeamFigures;
beforeAll(async () => {
  await warmUpReactNative();
  const m = insights(MANAGER);
  FIGURES = { values: await m.kpiValues(valuesRequest(Q, TEAM_FIGURE_CODES_FALLBACK)), people: await m.kpiBreakdown(peopleRequest(Q, TEAM_FIGURE_CODES_FALLBACK)) };
}, 30_000);
const cached = (data: TeamFigures, fetchedAt = Date.now()) => ({ cached: { data, fetchedAt } });
beforeEach(() => {
  jest.restoreAllMocks();
  router.push.mockClear();
  useApp.setState({ session: 'signedIn', online: true, bootstrap: boot() });
  jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached(FIGURES) as never);
  jest.spyOn(actions, 'teamFilterOptions').mockResolvedValue({ available: true, items: [{ id: 'team-east', code: 'EAST', name: 'Nashik East' }], page: 1, hasMore: false });
});
afterEach(() => act(async () => void (await i18n.changeLanguage('en'))));

describe('requests', () => {
  it('values: the codes, the preset and the previous period; the team only when chosen', () => {
    expect(valuesRequest(Q, ['a'])).toEqual({ codes: ['a'], period: { preset: 'THIS_WEEK' }, compare: 'PREVIOUS' });
    expect(valuesRequest({ period: 'TODAY', teamId: 't' }, ['a'])).toMatchObject({ filters: { teamId: 't' }, period: { preset: 'TODAY' } });
  });
  it('people: by PEOPLE, sorted by name, paged by 25, at most 10 codes (§8.2a)', () => {
    const r = peopleRequest(Q, Array.from({ length: 12 }, (_, i) => `c${i}`), 3);
    expect(r).toMatchObject({ by: 'PEOPLE', sort: { by: 'NAME', dir: 'ASC' }, page: 3, pageSize: 25 });
    expect(r.codes).toHaveLength(10);
  });
  it('team options: kind TEAM for the KPIs on screen', () => {
    expect(teamOptionsQuery(['a', 'b'], 'nas')).toEqual({ for: 'KPI', key: 'a,b', kind: 'TEAM', q: 'nas', page: 1, pageSize: 20 });
    expect(teamOptionsQuery(['a'])).not.toHaveProperty('q');
  });
});

describe('lenient reading', () => {
  it('a bad option is left out; without `available` the answer does not read', () => {
    expect(parseFilterOptions({ available: true, items: [{ id: 't', name: 'T', code: null }, { name: 'no id' }, 5], page: 1, hasMore: false })?.items.map((i) => i.id)).toEqual(['t']);
    expect(parseFilterOptions({ items: [] })).toBeNull();
  });
  it('a people list that does not read leaves the tiles standing; values that do not read → null', () => {
    const p = parseTeamFigures({ values: FIGURES.values, people: { nonsense: true } });
    expect(p?.people).toBeNull();
    expect(p?.values.items.length).toBeGreaterThan(0);
    expect(parseTeamFigures({ values: null, people: null })).toBeNull();
    expect(parseBreakdown(FIGURES.people)?.rows.length).toBe(3);
  });
});

describe('mock server', () => {
  it('without either surface key: 403', async () => {
    await expect(insights(['portal.mobile.access'], 'u-1').kpiValues(valuesRequest(Q, ['planned_visits']))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('an unknown code is refused; an unknown team is 404', async () => {
    await expect(insights(MANAGER).kpiValues(valuesRequest(Q, ['nope']))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(insights(MANAGER).kpiValues(valuesRequest({ ...Q, teamId: 'x' }, ['planned_visits']))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('the manager sees the own team: three people by name, figures as Dec strings, the distance says somebody was left out', async () => {
    expect(FIGURES.people!.rows.map((r) => r.key.kind === 'USER' && r.key.name)).toEqual(['Amit Shinde', 'Priya Deshmukh', 'Rahul Patil']);
    expect(FIGURES.values.items.find((i) => i.code === 'planned_visits')?.value).toMatch(/^\d+\.\d\d$/);
    expect(FIGURES.values.items.find((i) => i.code === 'distance_travelled')?.hiddenPeople).toBe(true);
    expect(FIGURES.values.hiddenPeople).toBe(true);
  });
  it('with ORG scope nobody is left out', async () => {
    const v = await insights(['dashboard.org.view'], 'u-3').kpiValues(valuesRequest(Q, ['distance_travelled']));
    expect(v.items[0]!.hiddenPeople).toBeUndefined();
    expect(v.hiddenPeople).toBeUndefined();
  });
  it('through the app: without either key nothing is asked', async () => {
    jest.restoreAllMocks();
    useApp.setState({ bootstrap: boot(['portal.mobile.access']) });
    const spy = jest.spyOn(api, 'kpiValues');
    const r = await actions.teamFigures({ period: 'THIS_MONTH', teamId: 'nobody' });
    expect(r.cached).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('copy key and navigation', () => {
  it('the copy is kept per authz version, period and team (never shown after a scope change)', async () => {
    jest.restoreAllMocks();
    const spy = jest.spyOn(api, 'kpiValues').mockRejectedValue(new ApiError('NETWORK_ERROR', 'x', true));
    const a = await actions.teamFigures({ period: 'TODAY', teamId: null });
    expect(spy).toHaveBeenCalled();
    expect(a.cached).toBeNull();
  });
  it('the drawer entry follows either key', () => {
    expect(isNavScreenAllowed('team-figures', boot())).toBe(true);
    expect(isNavScreenAllowed('team-figures', boot(['dashboard.org.view']))).toBe(true);
    expect(isNavScreenAllowed('team-figures', boot(['portal.mobile.access']))).toBe(false);
  });
});

describe('screen', () => {
  it('tiles, people sorted by name, tap → the member page; the total with its sentences', async () => {
    render(<TeamFiguresRoute />);
    expect(await screen.findByTestId('kpi-planned_visits')).toBeTruthy();
    expect(screen.getByTestId('kpi-distance_travelled-hidden')).toBeTruthy();
    fireEvent.press(screen.getByTestId('team-figures-person-u-4'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/(app)/team/member/[userId]', params: { userId: 'u-4' } });
    expect(screen.getByTestId('team-figures-total')).toBeTruthy();
    expect(screen.getByTestId('team-figures-total-partial')).toBeTruthy();
    // §8.2a: the list misses the one who left and only the distance total says so → the sentence below the list
    expect(screen.getByTestId('team-figures-hidden-people')).toBeTruthy();
  });
  it('the team picker only when the server offers teams; choosing one asks again with it', async () => {
    render(<TeamFiguresRoute />);
    fireEvent.press(await screen.findByTestId('team-figures-team-team-east'));
    expect(actions.teamFigures).toHaveBeenLastCalledWith({ period: 'THIS_WEEK', teamId: 'team-east' });
    fireEvent.press(screen.getByTestId('team-figures-period-THIS_MONTH'));
    expect(actions.teamFigures).toHaveBeenLastCalledWith({ period: 'THIS_MONTH', teamId: 'team-east' });
  });
  it('no picker when not available', async () => {
    jest.spyOn(actions, 'teamFilterOptions').mockResolvedValue({ available: false, items: [], page: 1, hasMore: false });
    render(<TeamFiguresRoute />);
    await screen.findByTestId('kpi-planned_visits');
    expect(screen.queryByTestId('team-figures-team')).toBeNull();
  });
  it('offline without a copy: needs internet', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'teamFigures').mockResolvedValue({ cached: null, error: new ApiError('NETWORK_ERROR', 'x', true) } as never);
    render(<TeamFiguresRoute />);
    expect(await screen.findByText(i18n.t('insights.offlineTeam'))).toBeTruthy();
  });
  it('offline with the last copy: shown with its time', async () => {
    useApp.setState({ online: false });
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached(FIGURES, NOW) as never);
    render(<TeamFiguresRoute />);
    expect(await screen.findByTestId('team-figures-stale')).toBeTruthy();
    expect(screen.getByTestId('kpi-planned_visits')).toBeTruthy();
    expect(screen.queryByTestId('team-figures-team')).toBeNull();
  });
  it('an error without a copy: the message and Retry', async () => {
    jest.spyOn(actions, 'teamFigures').mockResolvedValue({ cached: null, error: new ApiError('INTERNAL_ERROR', 'x', true) } as never);
    render(<TeamFiguresRoute />);
    expect(await screen.findByText(i18n.t('common.retry'))).toBeTruthy();
  });
  it('nothing for the period: empty', async () => {
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached({ values: { ...FIGURES.values, items: [] }, people: null }) as never);
    render(<TeamFiguresRoute />);
    expect(await screen.findByText(i18n.t('insights.emptyPeriod'))).toBeTruthy();
  });
  it('§10 openReports: only who can open reports on the web is told where they are, also offline', async () => {
    const reports = [...MANAGER, 'report.standard.view'];
    for (const [bootstrap, told] of [
      [boot(reports), true],
      [boot(MANAGER), false],
      [boot(reports, { modules: [] }), false],
      // signs in on the phone only: not sent to the web; an older server names no channels: as before
      [boot(reports, { channels: ['MOBILE'] }), false],
      [boot(reports, { channels: ['WEB', 'MOBILE'] }), true],
      [boot(reports, { channels: undefined }), true],
    ] as const) {
      for (const online of [true, false]) {
        useApp.setState({ bootstrap, online });
        const r = render(<TeamFiguresRoute />);
        await screen.findByTestId('kpi-planned_visits');
        expect(screen.queryAllByText(i18n.t('insights.openReports'))).toHaveLength(told ? 1 : 0);
        r.unmount();
      }
    }
  });
  it('without either key: permission denied, nothing asked', async () => {
    useApp.setState({ bootstrap: boot(['portal.mobile.access']) });
    render(<TeamFiguresRoute />);
    expect(await screen.findByTestId('permission-denied')).toBeTruthy();
    expect(actions.teamFigures).not.toHaveBeenCalled();
  });
  it('every total already says it: no sentence below the list; nobody missing: none either', async () => {
    const all = { ...FIGURES.people!, totals: FIGURES.people!.totals.map((v) => ({ ...v, hiddenPeople: true as const })) };
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached({ ...FIGURES, people: all }) as never);
    const r = render(<TeamFiguresRoute />);
    await screen.findByTestId('team-figures-people');
    expect(screen.queryByTestId('team-figures-hidden-people')).toBeNull();
    r.unmount();
    const { hiddenPeople: _h, ...none } = FIGURES.people!;
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached({ ...FIGURES, people: none }) as never);
    render(<TeamFiguresRoute />);
    await screen.findByTestId('team-figures-people');
    expect(screen.queryByTestId('team-figures-hidden-people')).toBeNull();
  });
});

describe.each(MATRIX)('%s / %s', (lang, scheme) => {
  beforeEach(async () => {
    mockScheme = scheme;
    await act(async () => void (await i18n.changeLanguage(lang)));
  });
  it('renders, no raw keys', async () => {
    useApp.setState({ bootstrap: boot([...MANAGER, 'report.standard.view']) });
    render(<TeamFiguresRoute />);
    expect(await screen.findByTestId('team-figures-people')).toBeTruthy();
    expect(screen.getByTestId('team-figures-reports-on-web')).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
  });
});
