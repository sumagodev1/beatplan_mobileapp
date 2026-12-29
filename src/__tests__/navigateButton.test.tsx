/** Navigate: the phone's own map app opens at the customer's saved position; only coordinates leave the app. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, Linking } from 'react-native';
import i18n from '../i18n';
import { warmUpReactNative } from '../testing/warmUp';
import { repos, useApp } from '../core/app';
import { demoBootstrap } from '../core/api/mockData';
import type { Bootstrap } from '../core/api/contracts';
import { directionsUrls, openDirections } from '../core/map/navigate';
import { NavigateButton } from '../ui/navigateButton';
import BeatScreen from '../app/(app)/(tabs)/beat';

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
jest.mock('react-native-maps', () => ({ __esModule: true, default: () => null, Marker: () => null, Polyline: () => null, UrlTile: () => null }));

const AT = { lat: 19.99, lng: 73.78 };
const today = new Date().toISOString().slice(0, 10);
const visit = (c: string, status = 'PLANNED') => ({ id: `v-${c}`, customerId: `c-${c}`, plannedDate: today, sequence: 1, status, customerName: `Shop ${c}`, customerAddress: null, syncStatus: 'SYNCED', version: 1 });

beforeAll(() => warmUpReactNative(), 30_000);
beforeEach(() => {
  jest.restoreAllMocks();
  (Linking.openURL as jest.Mock).mockClear?.();
  useApp.setState({ session: 'signedIn', online: false, me: null, bootstrap: { ...demoBootstrap, permissions: [...(demoBootstrap.permissions ?? []), 'visit.record.view', 'portal.mobile.access'] } as unknown as Bootstrap });
});
afterAll(() => i18n.changeLanguage('en'));

describe('directionsUrls', () => {
  it('Google Maps first, then the phone\u2019s map app, then the browser; coordinates only', () => {
    expect(directionsUrls(AT, 'android')).toEqual(['google.navigation:q=19.99,73.78', 'geo:19.99,73.78?q=19.99,73.78', 'https://www.google.com/maps/dir/?api=1&destination=19.99%2C73.78']);
    expect(directionsUrls(AT, 'ios')).toEqual(['comgooglemaps://?daddr=19.99,73.78', 'https://maps.apple.com/?daddr=19.99,73.78', 'https://www.google.com/maps/dir/?api=1&destination=19.99%2C73.78']);
  });
  it('stops at the first app that opens', async () => {
    const open = jest.fn().mockRejectedValueOnce(new Error('not installed')).mockResolvedValue(true);
    expect(await openDirections(AT, 'ios', open)).toBe(true);
    expect(open.mock.calls.map((c) => c[0])).toEqual(directionsUrls(AT, 'ios').slice(0, 2));
  });
  it('nothing opens: false; no position or 0,0: never asked', async () => {
    const open = jest.fn().mockRejectedValue(new Error('none'));
    expect(await openDirections(AT, 'android', open)).toBe(false);
    expect(open).toHaveBeenCalledTimes(3);
    open.mockClear();
    for (const p of [{ lat: null, lng: 73 }, { lat: 0, lng: 0 }, { lat: 95, lng: 1 }]) expect(await openDirections(p, 'android', open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('NavigateButton', () => {
  it('opens the map; says so when no app can', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    render(<NavigateButton to={AT} />);
    fireEvent.press(screen.getByTestId('navigate'));
    await waitFor(() => expect(open).toHaveBeenCalledWith('comgooglemaps://?daddr=19.99,73.78'));
    expect(alert).not.toHaveBeenCalled();
    open.mockRejectedValue(new Error('none'));
    fireEvent.press(screen.getByTestId('navigate'));
    await waitFor(() => expect(alert).toHaveBeenCalledWith('No map app found', expect.any(String)));
  });
  it('is not drawn without a usable position', () => {
    for (const to of [null, { lat: null, lng: null }, { lat: 0, lng: 0 }]) {
      const r = render(<NavigateButton to={to} />);
      expect(r.toJSON()).toBeNull();
      r.unmount();
    }
  });
  it.each(['en', 'hi', 'mr'])('has its text in %s', async (lng) => {
    await i18n.changeLanguage(lng);
    render(<NavigateButton compact to={{ ...AT, name: 'Rao Agency' }} />);
    expect(screen.getByTestId('navigate').props.accessibilityLabel).toContain('Rao Agency');
    screen.unmount();
    await i18n.changeLanguage('en');
  });
});

it('today\u2019s visits: beside open visits with a position only, works offline, does not open the visit', async () => {
  // a roomy phone with normal text (Jest's window reports a font scale of 2): the round button beside the card
  jest.spyOn(jest.requireActual('react-native'), 'useWindowDimensions').mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
  router.push.mockClear();
  jest.spyOn(repos.visits, 'listForDate').mockResolvedValue([visit('a'), visit('b'), visit('d', 'COMPLETED')] as never);
  jest.spyOn(repos.customers, 'byIds').mockResolvedValue([{ id: 'c-a', ...AT }, { id: 'c-b', lat: null, lng: null }, { id: 'c-d', ...AT }] as never);
  jest.spyOn(repos.plans, 'overlapping').mockResolvedValue([]);
  jest.spyOn(repos.plans, 'itemsForVisits').mockResolvedValue(new Map());
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
  render(<BeatScreen />);
  fireEvent.press(await screen.findByLabelText('Directions to Shop a'));
  await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  expect(router.push).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Directions to Shop b')).toBeNull();
  expect(screen.queryByLabelText('Directions to Shop d')).toBeNull();
});

describe('review of 29774f4', () => {
  const RN = jest.requireActual('react-native') as typeof import('react-native');
  const dims = (width: number, fontScale: number) => jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width, height: 640, scale: 2, fontScale });
  it('a name with quotes and brackets is read as it is; only the coordinates leave the app', async () => {
    const name = 'Shree "Ganesh" (Main) [2] <Kirana> & Sons';
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    render(<NavigateButton compact testID="nav" to={{ ...AT, name }} />);
    expect(screen.getByTestId('nav')).toHaveProp('accessibilityLabel', `Directions to ${name}`);
    fireEvent.press(screen.getByTestId('nav'));
    await waitFor(() => expect(open).toHaveBeenCalled());
    expect(open.mock.calls[0]![0]).toBe(`comgooglemaps://?daddr=${AT.lat},${AT.lng}`);
    for (const lng of ['hi', 'mr']) expect(i18n.t('navigate.to', { lng, name })).toContain(name);
  });
  it('320 dp or large text: the button goes under the card at full width; roomy: beside it', () => {
    const { WithNavigate } = jest.requireActual('../ui/navigateButton') as typeof import('../ui/navigateButton');
    const { Text } = RN;
    for (const [w, f, stacked] of [[320, 1, true], [390, 2, true], [390, 1.3, false], [360, 1, false]] as const) {
      const d = dims(w, f);
      const r = render(<WithNavigate testID="n" to={{ ...AT, name: 'Shop' }}><Text testID="card">Shop</Text></WithNavigate>);
      expect(!!screen.queryByTestId('n-stacked')).toBe(stacked);
      expect(screen.getByTestId('n')).toBeTruthy();
      r.unmount();
      d.mockRestore();
    }
  });
  it('no saved position: neither the button nor an extra line', () => {
    const { WithNavigate } = jest.requireActual('../ui/navigateButton') as typeof import('../ui/navigateButton');
    render(<WithNavigate testID="n" to={{ lat: null, lng: null, name: 'Shop' }}>{null}</WithNavigate>);
    expect(screen.queryByTestId('n')).toBeNull();
    expect(screen.queryByTestId('n-stacked')).toBeNull();
  });
  it('Marathi says ॲप (never अ‍ॅप)', () => {
    const mr = JSON.stringify(jest.requireActual('../i18n/locales/mr.json'));
    expect(mr.includes('अ\u200dॅप')).toBe(false);
  });
});
