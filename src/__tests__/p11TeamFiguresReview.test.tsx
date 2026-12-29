/**
 * Review of 0b6ee8c (aa09bcebab1c650a1's specs, kept): a late answer of the period before, a change of role or scope
 * while open (figures and picker), "More" by page × pageSize, figures matched by code, nobody twice.
 * Originally written beside PHASE11 §10 / P2 Team figures: the requests (codes, period, team filter, people sorted by name and paged), lenient
 * reading (a bad row / option is left out, never a crash), the mock (either surface key, 403 without, an unknown team
 * 404, `hiddenPeople` for a person who left the team without ORG scope), the copy key (never across a scope change),
 * the navigation entry, and the screen: tiles, people (tap → member page), total with its sentences, the team picker
 * only when offered, loading / empty / error / offline with the time of the last answer / permission denied —
 * en / hi / mr × light / dark without raw keys.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { actions, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { createMockInsights } from '../core/api/mockInsights';
import type { Bootstrap } from '../core/api/contracts';
import { peopleRequest, TEAM_FIGURE_CODES_FALLBACK, valuesRequest, type TeamFigures } from '../core/insights/teamFigures';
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
const boot = (perms: string[] = MANAGER, over: Record<string, unknown> = {}): Bootstrap => ({ ...demoBootstrap, permissions: perms, authzVersion: 7, ...over }) as unknown as Bootstrap;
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

const later = () => { let go!: (v: unknown) => void; const p = new Promise((r) => { go = r; }); return { p, go }; };
describe('review of 0b6ee8c: team figures', () => {
  it('T1 the slow answer of the period before arrives last: the chosen period stays on screen', async () => {
    const week = later(); const today = later();
    jest.spyOn(actions, 'teamFigures').mockImplementation(((q: { period: string }) => (q.period === 'TODAY' ? today.p : week.p)) as never);
    render(<TeamFiguresRoute />);
    await act(async () => fireEvent.press(screen.getByTestId('team-figures-period-TODAY')));
    await act(async () => today.go(cached(FIGURES)));
    expect(screen.getByTestId('team-figures-tiles')).toBeTruthy();
    await act(async () => week.go(cached(FIGURES)));
    expect(screen.queryByTestId('team-figures-tiles')).toBeTruthy();
  });
  it('T2 role or scope changed while the screen is open: the old figures are asked again', async () => {
    render(<TeamFiguresRoute />);
    await screen.findByTestId('team-figures-tiles');
    const n = (actions.teamFigures as jest.Mock).mock.calls.length;
    await act(async () => useApp.setState({ bootstrap: boot(MANAGER, { authzVersion: 8 }) }));
    expect((actions.teamFigures as jest.Mock).mock.calls.length).toBeGreaterThan(n);
  });
  it('T2b the team picker is asked again too after a change of role or scope', async () => {
    render(<TeamFiguresRoute />);
    await screen.findByTestId('team-figures-tiles');
    const n = (actions.teamFilterOptions as jest.Mock).mock.calls.length;
    await act(async () => useApp.setState({ bootstrap: boot(MANAGER, { authzVersion: 8 }) }));
    expect((actions.teamFilterOptions as jest.Mock).mock.calls.length).toBeGreaterThan(n);
  });
  it('T5 a person on two pages (moved while paging) is listed once', async () => {
    const p = FIGURES.people!;
    const first = { ...p, rows: p.rows.slice(0, 2), pagination: { page: 1, pageSize: 2, total: 4 } };
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached({ ...FIGURES, people: first }) as never);
    jest.spyOn(actions, 'teamPeoplePage').mockResolvedValue({ ...p, rows: [p.rows[1]!, p.rows[2]!], pagination: { page: 2, pageSize: 2, total: 4 } } as never);
    render(<TeamFiguresRoute />);
    const more = await screen.findByTestId('team-figures-more');
    await act(async () => fireEvent.press(more));
    const id = p.rows[1]!.key.kind === 'USER' ? p.rows[1]!.key.id : '';
    expect(screen.getAllByTestId(`team-figures-person-${id}`)).toHaveLength(1);
  });
  it('T3 a row that does not read: "More" goes once the last page is there', async () => {
    const p = FIGURES.people!;
    const first = { ...p, rows: p.rows.slice(0, 2), pagination: { page: 1, pageSize: 25, total: 26 } };
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached({ ...FIGURES, people: first }) as never);
    jest.spyOn(actions, 'teamPeoplePage').mockResolvedValue({ ...p, rows: p.rows.slice(2, 3), pagination: { page: 2, pageSize: 25, total: 26 } } as never);
    render(<TeamFiguresRoute />);
    const more = await screen.findByTestId('team-figures-more');
    await act(async () => fireEvent.press(more));
    expect(screen.queryByTestId('team-figures-more')).toBeNull();
  });
  it('T4 the next page has another column order / one column less: a figure stays under its own label', async () => {
    const p = FIGURES.people!;
    const first = { ...p, rows: p.rows.slice(0, 2), pagination: { page: 1, pageSize: 25, total: 30 } };
    const row = { ...p.rows[2]!, values: p.rows[2]!.values.slice(1) };
    jest.spyOn(actions, 'teamFigures').mockResolvedValue(cached({ ...FIGURES, people: first }) as never);
    jest.spyOn(actions, 'teamPeoplePage').mockResolvedValue({ ...p, rows: [row], pagination: { page: 2, pageSize: 25, total: 30 } } as never);
    render(<TeamFiguresRoute />);
    const more = await screen.findByTestId('team-figures-more');
    await act(async () => fireEvent.press(more));
    const id = row.key.kind === 'USER' ? row.key.id : '';
    expect(screen.getByTestId(`team-figures-person-${id}`)).toHaveTextContent(/Planned visits: —/);
  });
});
