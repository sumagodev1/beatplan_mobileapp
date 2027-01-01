/**
 * P11-M139: a target that is missed never looks reached. "119.6 of 120 km" stood as "120 of 120", because distance and
 * time fell to whole counts; the same could happen to every unit by rounding. My targets, the Home card, team figures.
 */
import { act, render, screen, within } from '@testing-library/react-native';
import HomeScreen from '../app/(app)/(tabs)/index';
import TargetsScreen from '../app/(app)/targets';
import { actions, useApp } from '../core/app';
import { demoBootstrap, demoOrgSettings } from '../core/api/mockData';
import { lessDec } from '../core/insights/decimal';
import type { KpiValue } from '../core/insights/kpi';
import { baseText, fullValue, tileFigure, tileValue, type FigureCtx } from '../core/insights/tile';
import { barPercent, formatAchievement, parseMyTargets, rowTone, shownFigures, TARGET_UNITS } from '../core/targets';
import i18n, { LOCALE_TAG } from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { KpiTile } from '../ui/insights/kpiTile';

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
const KM = { en: 'km', hi: 'कि.मी.', mr: 'कि.मी.' };
/** The server's answer: 2 decimals for the percentage. */
const answer = (unit: string, actual: number, target: number, pct = Math.round((actual / target) * 10000) / 100) =>
  parseMyTargets({
    periodKind: 'MONTH', periodId: 'p', periodStart: '2020-01-01', periodEnd: '2099-12-31', periodLabel: '', asOf: null,
    items: [{ typeCode: 'T', type: { code: 'T', labels: { en: 'Type' }, unit }, target, planned: null, actual, gap: Number((target - actual).toFixed(3)), achievementPct: pct }],
  })!;
const plain = (s: string) => s.replace(/\s/g, ' ');
/** The card as the screen reader says it: "Type, Target 120 km, Planned —, Actual 119.6 km, Gap 0.4 km, Achievement 99.7%". */
async function card(unit: string, actual: number, target: number) {
  jest.spyOn(actions, 'myTargets').mockResolvedValue({ cached: { data: answer(unit, actual, target), fetchedAt: 1 } });
  const view = render(<TargetsScreen />);
  await act(async () => undefined);
  const said = plain(screen.getByTestId('target-row-T-spoken').props.accessibilityLabel as string);
  const bar = screen.getByTestId('target-row-T-bar').props.accessibilityValue as { now: number };
  view.unmount();
  const of = (k: string) => said.split(`${i18n.t(k)} `)[1]!.split(/, (?=\D)/)[0]!;
  return { target: of('targets.target'), actual: of('targets.actual'), gap: of('targets.gap'), pct: of('targets.achievement'), bar: bar.now };
}

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  useApp.setState({ session: 'signedIn', online: true, bootstrap: { ...demoBootstrap, orgSettings: { ...demoOrgSettings, workingDays: [...demoOrgSettings.workingDays] } } as never });
});

describe.each(LANGS)('My targets, %s', (lng) => {
  beforeEach(() => act(async () => void (await i18n.changeLanguage(lng))));
  it('distance', async () => {
    expect(await card('DISTANCE', 119.6, 120)).toEqual({ target: `120 ${KM[lng]}`, actual: `119.6 ${KM[lng]}`, gap: `0.4 ${KM[lng]}`, pct: '99.7%', bar: 99 });
    expect(await card('DISTANCE', 119.996, 120)).toEqual({ target: `120 ${KM[lng]}`, actual: `119.99 ${KM[lng]}`, gap: `0.01 ${KM[lng]}`, pct: '99.99%', bar: 99 });
    expect(await card('DISTANCE', 120, 120)).toEqual({ target: `120 ${KM[lng]}`, actual: `120 ${KM[lng]}`, gap: `0 ${KM[lng]}`, pct: '100%', bar: 100 });
  });
  it('time: hours and minutes in the words of the app', async () => {
    const c = await card('DURATION', 2399.6, 2400);
    const said = (h: number, m: number) => i18n.t('insights.unit.duration', { h, m });
    expect([c.target, c.actual, c.gap]).toEqual([said(40, 0), said(39, 59), i18n.t('insights.unit.underMinute')]);
    expect(c.pct).toBe('99.98%');
    expect((await card('DURATION', 45, 60)).actual).toBe(i18n.t('insights.unit.minutes', { m: 45 }));
  });
  it('the same words as the notice (server 6697402, formatFigure) for the same numbers', async () => {
    const said = { en: ['119.99 km', '39 h 59 min', '45 min'], hi: ['119.99 कि.मी.', '39 घंटे 59 मिनट', '45 मिनट'], mr: ['119.99 कि.मी.', '39 तास 59 मिनिटे', '45 मिनिटे'] }[lng];
    expect([(await card('DISTANCE', 119.99, 120)).actual, (await card('DURATION', 2399.6, 2400)).actual, (await card('DURATION', 45, 60)).actual]).toEqual(said);
  });
  it('percent, money, count, and a unit the phone does not know', async () => {
    expect(await card('CURRENCY', 999.6, 1000)).toEqual({ target: '₹1,000', actual: '₹999.60', gap: '₹0.40', pct: '99.96%', bar: 99 });
    expect(await card('PERCENT', 59.6, 60)).toMatchObject({ target: '60%', actual: '59.6%', gap: '0.4%', pct: '99.3%' });
    expect(await card('PERCENT', 59.96, 60)).toMatchObject({ target: '60%', actual: '59.96%', gap: '0.04%', pct: '99.9%' });
    expect(await card('CURRENCY', 4999999.99, 5000000)).toEqual({ target: '₹50,00,000', actual: '₹49,99,999.99', gap: '₹0.01', pct: '99.99%', bar: 99 });
    expect(await card('CURRENCY', 400, 1000)).toMatchObject({ target: '₹1,000', actual: '₹400', gap: '₹600', pct: '40%' });
    expect(await card('COUNT', 119.6, 120)).toMatchObject({ target: '120', actual: '119.6', gap: '0.4', pct: '99.7%' });
    expect(await card('SOMETHING', 30, 100)).toMatchObject({ target: '100', actual: '30', gap: '70', pct: '30%' });
  });
  it('the Home card', async () => {
    const data = answer('CURRENCY', 4999999.99, 5000000);
    jest.spyOn(actions, 'cachedTargets').mockResolvedValue({ data, fetchedAt: 1 });
    render(<HomeScreen />);
    expect(await within(await screen.findByTestId('home-targets')).findByText('99.99%')).toBeTruthy();
    expect(screen.getByTestId('home-targets').props.accessibilityLabel).not.toMatch(/100\s?%/);
  });
  it('team figures: the achievement and what it stands on', () => {
    const ctx: FigureCtx = { t: (k, o) => i18n.t(k, o), tag: LOCALE_TAG[lng], currency: 'INR' };
    const v = (value: string, numerator: string, denominator: string, unit: KpiValue['unit'] = 'PERCENT') => ({ value, unit, numerator, denominator });
    const near = v('99.97', '119.96', '120.00');
    expect(tileValue(near, ctx)).toBe('99.97 %');
    expect(baseText(near, ctx)).toBe(i18n.t('insights.base', { part: '119.96', total: '120' }));
    const rounded = v('100.00', '4999999.99', '5000000.00');
    expect([tileValue(rounded, ctx), fullValue(rounded, ctx)]).toEqual(['99.99 %', '99.99 %']);
    expect(tileValue(v('0.04', '119.96', '120.00', 'DISTANCE'), ctx)).toBe(`0.04 ${KM[lng]}`);
    // as before: reached, far away, without a base
    expect(tileValue(v('100.00', '120.00', '120.00'), ctx)).toBe('100.0 %');
    expect(tileValue(v('63.15', '12.00', '19.00'), ctx)).toBe('63.2 %');
    // "Before" and "changed after closure" have no base: one decimal, below 100 rounded down
    expect(['99.96', '99.95', '99.94', '100.00', '100.04', '-99.96'].map((n) => tileFigure(n, 'PERCENT', ctx))).toEqual(['99.9 %', '99.9 %', '99.9 %', '100.0 %', '100.0 %', '-100.0 %']);
    const min = (value: string) => tileValue(v(value, '2399.60', '2400.00', 'DURATION'), ctx);
    expect(['0.40', '0.49', '0.50', '0.00'].map(min)).toEqual([i18n.t('insights.unit.underMinute'), i18n.t('insights.unit.underMinute'), i18n.t('insights.unit.minutes', { m: '1' }), i18n.t('insights.unit.minutes', { m: '0' })]);
    expect(baseText(v('63.15', '12.00', '19.00'), ctx)).toBe(i18n.t('insights.base', { part: '12', total: '19' }));
    render(<KpiTile web kpi={{ code: 'k', label: 'K', direction: 'UP', definitionVersion: 1, ...near }} currency="INR" />);
    expect(screen.getByTestId('kpi-k-value')).toHaveTextContent('99.97 %');
  });
});

it('any two values the server can send, in every unit: below the target never reads like it, nor 100 %, and a gap never 0', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const unit of TARGET_UNITS) {
    for (let i = 0; i < 3000; i++) {
      const target = Number((rnd() < 0.5 ? 1 + Math.floor(rnd() * 200) : rnd() * 5_000_000).toFixed(rnd() < 0.7 ? 0 : 2)) + 1;
      const actual = Number((rnd() < 0.7 ? target - Math.max(0.01, rnd() * 1.2) : rnd() * target * 1.3).toFixed(2));
      const gap = Number((target - actual).toFixed(2));
      const s = shownFigures({ target, planned: actual, actual, gap }, unit);
      const what = JSON.stringify([unit, actual, target, s]);
      if (actual < target) expect([what, s.actual! < s.target!, s.planned! < s.target!]).toEqual([what, true, true]);
      if (gap) expect([what, !!s.gap && Math.sign(s.gap) === Math.sign(gap)]).toEqual([what, true]);
      expect(Math.abs(s.actual! - actual)).toBeLessThanOrEqual(1);
      const pct = answer(unit, actual, target).items[0]!.achievementPct;
      if (actual < target) expect([what, formatAchievement(pct, 'en-IN').startsWith('100')]).toEqual([what, false]);
    }
  }
});

it('a gap under half a minute reads as on the team figures, not as one minute', async () => {
  expect((await card('DURATION', 2399.7, 2400)).gap).toBe(i18n.t('insights.unit.underMinute'));
  expect((await card('DURATION', 2399.4, 2400)).gap).toBe(i18n.t('insights.unit.minutes', { m: 1 }));
});

it('the bar is full and the colour green only when reached; digits are compared exactly', () => {
  expect([barPercent(0.996), barPercent(1), barPercent(0), barPercent(0.29)]).toEqual([99, 100, 0, 29]);
  expect(rowTone(answer('CURRENCY', 4999999.99, 5000000).items[0]!, null)).toBe('warning');
  expect(formatAchievement(null, 'en-IN')).toBe('—');
  expect([lessDec('9007199254740993.01', '9007199254740993.02'), lessDec('-1', '0.5'), lessDec('100', '100.00'), lessDec('x', '1')]).toEqual([true, true, false, false]);
});
