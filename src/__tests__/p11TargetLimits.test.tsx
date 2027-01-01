/**
 * P11-M148: the colours of an achievement come from the KPI settings of the organization (`GET /kpis?own=true`, kept with
 * the targets), not from 100 / 75 in the app; where lower is better the target is the most that is allowed and is judged
 * as the server does (`judgeOf`, P11-B220); the server's own `level` counts first.
 */
import { act, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import HomeScreen from '../app/(app)/(tabs)/index';
import TargetsScreen from '../app/(app)/targets';
import { actions, api, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import { ApiError } from '../core/api/types';
import { sessionVault } from '../core/db/sessionVault';
import { createLiveApi } from '../core/api/liveApi';
import { achievementRule, achievementTone, formatAchievement, parseKpiLimits, parseMyTargets, rowTone, shownFigures, type KpiLimits } from '../core/targets';
import i18n from '../i18n';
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


const LANGS = ['en', 'hi', 'mr'] as const;
const list = (good: number, warn: number, direction: 'UP' | 'DOWN' | 'NONE' = 'UP'): KpiLimits[] => [
  { code: 'target_achievement_pct', direction, thresholds: { good, warn } },
  { code: 'completed_visits', direction: 'UP', thresholds: null },
  { code: 'missed_visits', direction: 'DOWN', thresholds: { good: 5, warn: 10 } },
];
const answer = (items: { kpiKey?: string | null; actual: number; target: number; pct?: number; direction?: string; level?: string; unit?: string }[]) =>
  parseMyTargets({
    periodKind: 'MONTH', periodId: 'p', periodStart: '2020-01-01', periodEnd: '2099-12-31', periodLabel: '', asOf: null,
    items: items.map((x, i) => ({
      typeCode: `T${i}`, type: { code: `T${i}`, labels: { en: 'Type' }, unit: x.unit ?? 'COUNT', kpiKey: x.kpiKey ?? null }, target: x.target, planned: null, actual: x.actual,
      gap: Number((x.target - x.actual).toFixed(3)), achievementPct: x.pct ?? Math.round((x.actual / x.target) * 10000) / 100, ...(x.direction ? { direction: x.direction } : {}), ...(x.level ? { level: x.level } : {}),
    })),
  })!;
/** Backgrounds of the light theme. */
const BG = { success: '#E3F4EA', warning: '#FFF3DA' };
const colourOf = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style).backgroundColor;
const tones = (limits: KpiLimits[] | null, kpiKey: string | null, pcts: number[]) => pcts.map((p) => achievementTone(p, achievementRule(limits, kpiKey)));

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(async () => {
  await i18n.changeLanguage('en');
  useApp.setState({ online: true, session: 'signedIn', bootstrap: demoBootstrap });
});
afterEach(() => jest.restoreAllMocks());

describe('the rule', () => {
  it('the limits of the organization, 100 and 75 only when the server sent none', () => {
    expect(tones(list(80, 60), 'completed_visits', [80, 79.99, 60, 59.99])).toEqual(['success', 'warning', 'warning', 'danger']);
    for (const none of [null, [] as KpiLimits[]]) expect(tones(none, 'completed_visits', [100, 99.99, 75, 74.9])).toEqual(['success', 'warning', 'warning', 'danger']);
  });
  it('lower is better: mirrored at 100; 80 / 60 good to 100, warn to 140, above that low', () => {
    expect(tones(list(80, 60), 'missed_visits', [0, 50, 100, 100.01, 140, 140.01])).toEqual(['success', 'success', 'success', 'warning', 'warning', 'danger']);
    expect(tones(list(110, 90), 'missed_visits', [90, 90.01, 110, 111])).toEqual(['success', 'warning', 'warning', 'danger']);
    // the KPI "Target achievement" is switched off: 100 / 75, mirrored too
    expect(tones(list(80, 60).slice(1), 'missed_visits', [100, 101, 125, 126])).toEqual(['success', 'warning', 'warning', 'danger']);
  });
  it('limits saved for "lower is better" stay as they are; no limits or no direction: no colour', () => {
    expect(tones(list(90, 120, 'DOWN'), 'missed_visits', [90, 91, 120, 121])).toEqual(['success', 'warning', 'warning', 'danger']);
    expect(tones(list(80, 60, 'NONE'), 'completed_visits', [10, 120])).toEqual(['neutral', 'neutral']);
    expect(tones([{ code: 'target_achievement_pct', direction: 'UP', thresholds: null }], 'completed_visits', [10])).toEqual(['neutral']);
    expect(rowTone({ achievementPct: null }, null)).toBe('neutral');
  });
  it('the level of the server counts first; with a direction and no level there is no colour', () => {
    const rows = answer([{ actual: 10, target: 100, direction: 'UP', level: 'GOOD' }, { actual: 120, target: 100, direction: 'DOWN', level: 'LOW' }, { actual: 120, target: 100, direction: 'NONE' }]).items;
    expect(rows.map((r) => rowTone(r, list(80, 60)))).toEqual(['success', 'danger', 'neutral']);
  });
  it('the list of the server is read leniently', () => {
    expect(parseKpiLimits({ items: [{ code: 'target_achievement_pct', direction: 'UP', thresholds: { good: 80, warn: 60 }, label: 'x' }, { code: 'a', direction: 'SIDEWAYS', thresholds: null }, 7], omitted: [] }))
      .toEqual([{ code: 'target_achievement_pct', direction: 'UP', thresholds: { good: 80, warn: 60 } }]);
    expect(parseKpiLimits('x')).toBeNull();
  });
});

describe('a maximum that was exceeded never reads like one that was kept (P11-B210)', () => {
  it('100.00 of the server for 100.001 %, and figures that round to the same', () => {
    const [row] = answer([{ kpiKey: 'missed_visits', actual: 5000000.01, target: 5000000, pct: 100, unit: 'CURRENCY' }]).items;
    expect(formatAchievement(row!.achievementPct, 'en-IN')).toBe('100.01%');
    expect(rowTone(row!, list(80, 60))).toBe('warning');
    const s = shownFigures({ target: 120, planned: null, actual: 120.4, gap: -0.4 }, 'DURATION');
    expect(s.actual).toBeGreaterThan(s.target!);
  });
});

describe('the screens', () => {
  it.each(LANGS)('My targets (%s): a maximum is said in words, the colour comes from the limits kept with it', async (lang) => {
    await i18n.changeLanguage(lang);
    const data = answer([{ kpiKey: 'completed_visits', actual: 80, target: 100 }, { kpiKey: 'missed_visits', actual: 130, target: 100 }]);
    jest.spyOn(actions, 'myTargets').mockResolvedValue({ cached: { data, fetchedAt: 1, limits: list(80, 60) } });
    await render(<TargetsScreen />);
    await act(async () => undefined);
    expect(screen.queryByTestId('target-row-T0-most')).toBeNull();
    expect(screen.getByTestId('target-row-T1-most')).toHaveTextContent(i18n.t('targets.mostAllowed'));
    expect(screen.getByTestId('target-row-T1-spoken').props.accessibilityLabel).toContain(i18n.t('targets.mostAllowed'));
    expect(colourOf('target-row-T0-pct')).toBe(BG.success);
    expect(colourOf('target-row-T1-pct')).toBe(BG.warning);
  });
  it('the Home card takes the same colours', async () => {
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue({ data: answer([{ kpiKey: 'completed_visits', actual: 80, target: 100 }]), fetchedAt: 1, limits: list(80, 60) });
    await render(<HomeScreen />);
    await act(async () => undefined);
    expect(await screen.findByTestId('home-target-T0')).toBeTruthy();
    expect(colourOf('home-target-T0-pct')).toBe(BG.success);
  });
});

describe('asked with the targets and kept with them', () => {
  const vault = new Map<string, unknown>();
  beforeEach(() => {
    vault.clear();
    jest.spyOn(sessionVault, 'getJSON').mockImplementation((async (k: string) => vault.get(k) ?? null) as never);
    jest.spyOn(sessionVault, 'setJSON').mockImplementation((async (k: string, v: unknown) => void vault.set(k, JSON.parse(JSON.stringify(v)))) as never);
    jest.spyOn(api, 'myTargets').mockResolvedValue(answer([{ kpiKey: 'missed_visits', actual: 1, target: 2 }]));
  });
  it('kept for reading offline; a list that does not come leaves the last one, and the targets never wait long for it', async () => {
    const kpis = jest.spyOn(api, 'ownKpis').mockResolvedValue(list(80, 60));
    expect((await actions.myTargets('MONTH')).cached!.limits).toEqual(list(80, 60));
    useApp.setState({ online: false });
    const offline = await actions.myTargets('MONTH');
    expect([offline.cached!.limits, offline.cached!.data.items[0]!.kpiKey]).toEqual([list(80, 60), 'missed_visits']);
    expect((await actions.cachedTargets('MONTH'))!.limits).toEqual(list(80, 60));
    useApp.setState({ online: true });
    kpis.mockRejectedValue(new ApiError('FORBIDDEN', 'x', false, undefined, 403));
    expect((await actions.myTargets('WEEK')).cached!.limits).toEqual(list(80, 60)); // of the other period
    kpis.mockImplementation(() => new Promise(() => undefined));
    const at = Date.now();
    expect((await actions.myTargets('MONTH')).cached!.limits).toEqual(list(80, 60));
    expect(Date.now() - at).toBeLessThan(6_000);
  }, 15_000);
  it('the path and the question', async () => {
    const request = jest.fn(async () => ({ items: list(80, 60), omitted: [] }));
    expect(await createLiveApi({ request } as never, () => 'id').ownKpis()).toEqual(list(80, 60));
    expect(request).toHaveBeenCalledWith('/kpis', { query: { own: 'true' } });
  });
});
