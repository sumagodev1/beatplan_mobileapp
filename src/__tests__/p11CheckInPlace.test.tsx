/**
 * PHASE11 §4.2d (B6d): the place of other people at check-in. The server sends limited values to whoever may not see
 * positions; the visit page words them, and a reload takes the exact ones loaded before off the phone.
 */
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { actions, repos, todayStr, useApp } from '../core/app';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';
import { getDb } from '../core/db/database';
import { checkInPlace } from '../core/fieldwork/checkInPlace';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
import i18n, { formatDistance } from '../i18n';
import VisitScreen from '../app/(app)/visit/[id]';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
jest.mock('react-native-maps', () => ({ __esModule: true, default: () => null, Marker: () => null, Polyline: () => null, UrlTile: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const AT = '2026-12-30T05:00:00.000Z';
const PLACE = { lat: 19.98765, lng: 73.12345 };
let customerId = '';
/** Another person's visit as the pull sends it. */
const visit = (id: string, extra: Record<string, unknown>) => ({
  id, customerId, plannedDate: todayStr(), sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: null, missedReason: null, checkInAt: AT,
  checkInLat: null, checkInLng: null, completedAt: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, userId: 'someone-else',
  radiusResult: 'OUTSIDE', noFixReason: null, ...extra,
});
const exact = { checkInLat: PLACE.lat, checkInLng: PLACE.lng, checkInAccuracyM: 9, checkInDistanceM: 7420 };
const limited = { checkInAccuracyM: null, checkInDistanceM: 1000, checkInDistanceOver: true, checkInDistanceRounded: true, positionsHidden: true };
const pull = (dataset: 'visits' | 'attendance', record: Record<string, unknown> & { id: string }) =>
  repos.applier.applyChanges(dataset, [{ entity: dataset === 'visits' ? 'visit' : 'attendance', id: record.id, version: 1, deleted: false, record } as never]);
const row = async (table: 'visits' | 'attendance', id: string) => JSON.stringify(await (await getDb()).getFirstAsync(`SELECT * FROM ${table} WHERE id = ?`, [id]));

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
  useApp.setState({ online: false });
  customerId = (await repos.customers.list())[0]!.id;
}, 60_000);
afterEach(async () => {
  await act(async () => void (await i18n.changeLanguage('en')));
});
afterAll(stopApp);

describe('what came from the server, in words', () => {
  const of = (x: Record<string, unknown>, at: string | null = AT) => checkInPlace(at, x);
  it('the table of §4.2d', () => {
    expect(of({ checkInDistanceM: 180 }).distance).toEqual({ kind: 'exact', meters: 180 });
    expect(of({ checkInDistanceM: 300, checkInDistanceRounded: true }).distance).toEqual({ kind: 'about', meters: 300 });
    expect(of({ checkInDistanceM: 1000, checkInDistanceRounded: true }).distance).toEqual({ kind: 'about', meters: 1000 });
    expect(of({ checkInDistanceM: 1000, checkInDistanceRounded: true, checkInDistanceOver: true }).distance).toEqual({ kind: 'over', meters: 1000 });
    expect(of({ checkInDistanceM: 7420 }).distance).toEqual({ kind: 'exact', meters: 7420 });
  });
  it('nothing where nothing came', () => {
    for (const x of [{}, { checkInDistanceM: null }, { checkInDistanceM: '180' }, { checkInDistanceM: Number.NaN }]) expect(of(x)).toEqual({ distance: null, hidden: false });
    expect(of(limited, null)).toEqual({ distance: null, hidden: false });
    expect(checkInPlace(AT, null)).toEqual({ distance: null, hidden: false });
  });
  it('a check-in without a position keeps its own words, also when the check-out was left out', () => {
    expect(of({ positionsHidden: true, noFixReason: 'TIMEOUT' }).hidden).toBe(false);
    expect(of({ positionsHidden: true, noFixReason: null }).hidden).toBe(true);
  });
  it('a photo that may not be opened says why', () => {
    const e = new ApiError('CONFLICT', 'x', false, { reason: 'POSITION_NOT_REMOVABLE' });
    expect(describeError(e).key).toBe('errors.field.POSITION_NOT_REMOVABLE');
  });
});

describe('the visit page', () => {
  const open = async (id: string, params: Record<string, unknown>) => {
    await pull('visits', { ...visit(id, params) });
    useLocalSearchParams.mockReturnValue({ id });
    render(<VisitScreen />);
    await waitFor(() => expect(screen.getByTestId('visit-status')).toBeTruthy());
  };
  it.each(['en', 'hi', 'mr'])('limited: "more than", and that the place is hidden (%s)', async (lang) => {
    await act(async () => void (await i18n.changeLanguage(lang)));
    await open(`v-over-${lang}`, limited);
    const text = i18n.t('visit.place.over', { distance: formatDistance(1000, lang) });
    expect(text).not.toMatch(/\{\{|visit\.place/);
    expect(screen.getByTestId('visit-distance')).toHaveTextContent(text);
    expect(screen.getByTestId('visit-place-hidden')).toHaveTextContent(i18n.t('visit.place.hidden'));
  });
  it('limited below the limit: "about"', async () => {
    await open('v-about', { checkInDistanceM: 300, checkInDistanceRounded: true, positionsHidden: true });
    expect(screen.getByTestId('visit-distance')).toHaveTextContent(i18n.t('visit.place.about', { distance: formatDistance(300, 'en') }));
  });
  it('with the right to positions, and from a server before B6d: the exact distance and no sentence', async () => {
    await open('v-exact', exact);
    expect(screen.getByTestId('visit-distance')).toHaveTextContent(i18n.t('visit.place.exact', { distance: formatDistance(7420, 'en') }));
    expect(screen.queryByTestId('visit-place-hidden')).toBeNull();
  });
  it('no distance stored: no line', async () => {
    await open('v-none', { checkInDistanceM: null });
    expect(screen.queryByTestId('visit-distance')).toBeNull();
    expect(screen.queryByTestId('visit-place-hidden')).toBeNull();
  });
});

describe('the reload takes exact values off the phone', () => {
  const nothingExact = (stored: string) => {
    for (const gone of ['19.98765', '73.12345', '7420']) expect(stored).not.toContain(gone);
  };
  it('a visit: no coordinate, no exact distance is left in its row; exact again when the right comes back', async () => {
    await pull('visits', visit('v-load', { ...exact, checkOutAt: AT, checkOutLat: PLACE.lat, checkOutLng: PLACE.lng }));
    expect(await row('visits', 'v-load')).toContain('19.98765');
    await repos.applier.beginReset!('visits');
    await pull('visits', visit('v-load', { ...limited, checkOutAt: AT }));
    nothingExact(await row('visits', 'v-load'));
    await pull('visits', visit('v-load', exact));
    expect(checkInPlace(AT, await repos.visits.extras('v-load'))).toEqual({ distance: { kind: 'exact', meters: 7420 }, hidden: false });
  });
  it('an attendance day', async () => {
    const day = { id: 'a-load', userId: 'someone-else', date: '2026-12-29', checkInAt: AT, checkOutAt: AT, version: 1 };
    const far = (distanceM: number, more = {}) => ({ result: 'OUTSIDE', distanceM, radiusM: 200, ...more });
    await pull('attendance', { ...day, checkInLat: PLACE.lat, checkInLng: PLACE.lng, checkOutLat: PLACE.lat, checkOutLng: PLACE.lng, checkInGeofence: far(7420) });
    expect(await row('attendance', 'a-load')).toContain('19.98765');
    await pull('attendance', { ...day, checkInLat: null, checkInLng: null, checkOutLat: null, checkOutLng: null, positionsHidden: true, checkInGeofence: far(1000, { distanceOver: true, distanceRounded: true }) });
    nothingExact(await row('attendance', 'a-load'));
  });
});
