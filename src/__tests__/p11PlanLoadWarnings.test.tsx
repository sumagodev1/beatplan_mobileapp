/**
 * Phase 11 P11-C50 (server 0cea94c): a plan is never refused at submission for work others put into it; the
 * submission notes it (`PlanVersionEntry.warnings`). The person's plan shows it: "On {{date}}: {{planned}} visits,
 * limit {{max}}; {{count}} were given by others", and a customer planned twice that day. en / hi / mr.
 */
import { render, renderHook, screen } from '@testing-library/react-native';
import { latestLoadWarnings, parsePlan } from '../core/plans';
import i18n, { formatDate, formatDay, formatMonth } from '../i18n';
import { ApiError } from '../core/api/types';
import { leaveYearLabel } from '../core/fieldwork/views';
import { useErrorText } from '../ui/hooks';
import { PlanLoadWarnings } from '../ui/weekPlan';
import { rawKeysOnScreen } from '../testing/screenMatrix';
import { warmUpReactNative } from '../testing/warmUp';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() }, useRouter: () => ({}), useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));

beforeAll(() => warmUpReactNative(), 30_000);
afterAll(() => i18n.changeLanguage('en'));

const CAP = { code: 'CAPACITY_EXCEEDED', date: '2027-01-04', planned: 14, max: 12, customers: [{ id: 'c1', name: 'Shree Traders' }, { id: 'c2', name: null }, { id: 'c3', name: 'Om Stores' }] };
const DUP = { code: 'DUPLICATE_VISIT', date: '2027-01-05', planned: null, max: null, customers: [{ id: 'c4', name: 'Patil & Sons "Main"' }] };
const MONTH = { code: 'EXCEEDS_PARENT', date: '2027-02-01', planned: 45, max: 40, customers: [] };
const entry = (version: number, action: string, warnings?: unknown[]) => ({ version, action, status: 'SUBMITTED', reason: null, actorUserId: null, actorName: null, at: '', itemCount: 3, ...(warnings ? { warnings } : {}) });

describe('the warnings of the latest submission', () => {
  it('newest first: the newest entry with warnings', () => {
    expect(latestLoadWarnings([entry(3, 'approve', []), entry(2, 'submit', [CAP, DUP]), entry(1, 'CREATED', [])]).map((w) => w.code)).toEqual(['CAPACITY_EXCEEDED', 'DUPLICATE_VISIT']);
  });
  it('a later submission without warnings replaces them; none / older server → none', () => {
    expect(latestLoadWarnings([entry(4, 'submit', []), entry(3, 'reject', []), entry(2, 'submit', [CAP])])).toEqual([]);
    expect(latestLoadWarnings([entry(2, 'submit'), entry(1, 'CREATED')])).toEqual([]);
    expect(latestLoadWarnings(null)).toEqual([]);
  });
  it('an unreadable warning goes, the others stay; the plan carries them', () => {
    expect(latestLoadWarnings([entry(2, 'submit', [CAP, { code: 'NEW_KIND', date: 'x' }, 7])])).toHaveLength(1);
    const plan = parsePlan({ id: 'p1', kind: 'WEEK', periodId: 'w', periodStart: '2027-01-04', periodEnd: '2027-01-10', status: 'SUBMITTED', items: [], versions: [entry(2, 'submit', [CAP])] });
    expect(plan?.loadWarnings).toEqual([CAP]);
  });
});

describe.each(['en', 'hi', 'mr'] as const)('%s: shown in words', (lang) => {
  beforeAll(() => i18n.changeLanguage(lang));
  it('over the limit: date, planned, limit, how many came from others; a duplicate names the customer', () => {
    render(<PlanLoadWarnings warnings={latestLoadWarnings([entry(2, 'submit', [CAP, DUP])])} testID="w" />);
    expect(screen.getByTestId('w-0')).toHaveTextContent(i18n.t('plan.loadWarning.capacity', { date: formatDay('2027-01-04', lang), planned: '14', max: '12', count: 3, n: '3' }));
    expect(screen.getByTestId('w-0')).toHaveTextContent(/14.*12.*3/);
    expect(screen.getByTestId('w-1')).toHaveTextContent('Patil & Sons "Main"', { exact: false });
    expect(screen.getByText(i18n.t('plan.loadWarning.title'))).toBeTruthy();
    expect(rawKeysOnScreen()).toEqual([]);
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/\{\{|[०-९]/);
  });
  it('a month beyond its approved commitment: the month in words, planned and approved', () => {
    render(<PlanLoadWarnings warnings={latestLoadWarnings([entry(2, 'submit', [MONTH])])} testID="w" />);
    expect(screen.getByTestId('w-0')).toHaveTextContent(formatMonth('2027-02', lang), { exact: false });
    expect(screen.getByTestId('w-0')).toHaveTextContent(/45.*40/);
    expect(rawKeysOnScreen()).toEqual([]);
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/\{\{|[०-९]/);
  });
  it('refused beyond the commitment: the month is named; without it (older server) the sentence as before', () => {
    const { result } = renderHook(() => useErrorText());
    const said = (details?: Record<string, unknown>) => result.current(new ApiError('EXCEEDS_PARENT', 'x', false, details));
    const other = { metricCode: 'VISITS', parentValue: 40, allocated: 45, remaining: -5 };
    expect(said({ ...other, periodStart: '2027-02-01', periodEnd: '2027-02-28' })).toBe(i18n.t('errors.EXCEEDS_PARENT_month', { month: formatMonth('2027-02', lang) }));
    expect(said({ ...other, periodStart: '2027-01-26', periodEnd: '2027-02-25' })).toBe(i18n.t('errors.EXCEEDS_PARENT_period', { from: formatDate('2027-01-26', lang), to: formatDate('2027-02-25', lang) }));
    for (const d of [undefined, other, { ...other, periodStart: '2027-02-01' }, { ...other, periodStart: 'x', periodEnd: 7 }]) expect(said(d)).toBe(i18n.t('errors.EXCEEDS_PARENT'));
    // a leave year is not a month
    expect(result.current(new ApiError('INSUFFICIENT_BALANCE', 'x', false, { reason: 'YEAR_NOT_OPENED', year: 2026, yearStartMonth: 4 }))).toContain(leaveYearLabel(2026, 4));
  });
  it('none: nothing shown', () => {
    render(<PlanLoadWarnings warnings={[]} testID="w" />);
    expect(screen.queryByTestId('w')).toBeNull();
  });
});
