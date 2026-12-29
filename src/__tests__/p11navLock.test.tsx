/**
 * Review of 29774f4 (Navigate): the map is opened from a visit that is being filled in, with the app lock on. Leaving for
 * the map app and coming back after the lock unmounts the whole app group (the lock replaces it), so what was typed must
 * come back from the visit's draft when the visit opens again after the unlock.
 */
import { Linking } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { actions, repos, setGpsStoreForTests, todayStr, useApp } from '../core/app';
import { MemorySampleStore } from '../core/tracking/buffer';
import { warmUpReactNative } from '../testing/warmUp';
import { stopApp } from '../testing/stopApp';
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
const mockGetLocation = jest.fn();
jest.mock('../core/location', () => ({ ...jest.requireActual('../core/location'), getLocation: (ask: boolean) => mockGetLocation(ask) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);


const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
/** The visit screen reads a lot from the local database: its loading ends in a few seconds here. */
async function shown(testID: string) {
  for (let i = 0; i < 80 && !screen.queryByTestId(testID); i++) await tick(250);
  return screen.getByTestId(testID);
}
const tick = (ms = 50) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
  useApp.setState({ online: false });
  setGpsStoreForTests(new MemorySampleStore());
  mockGetLocation.mockResolvedValue(LOC);
  await actions.attendanceCheckIn(LOC);
}, 60_000);
afterAll(() => setGpsStoreForTests(null));
afterAll(stopApp);

async function openVisit() {
  const customer = (await repos.customers.list()).find((c) => c.lat !== null && c.lng !== null)!;
  const visitId = await actions.createUnplannedVisit(customer.id, null);
  await actions.checkInVisit(visitId, { ...LOC, lat: customer.lat!, lng: customer.lng! });
  useLocalSearchParams.mockReturnValue({ id: visitId });
  return visitId;
}

/** Navigate, then what the lock does: the screen goes away, and comes back after the unlock. */
async function toTheMapAndBackThroughTheLock(view: ReturnType<typeof render>) {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
  await act(async () => fireEvent.press(screen.getByTestId('visit-navigate')));
  expect(open).toHaveBeenCalled();
  expect(open.mock.calls[0]![0]).not.toMatch(/[A-Za-z]{3,}.*Shop|Kirana|Medical/);
  view.unmount();
  await tick(200);
  render(<VisitScreen />);
}

describe('Navigate from a visit that is being filled in (app lock on)', () => {
  it('Complete: the outcome notes typed before the map are there again after the unlock', async () => {
    await openVisit();
    const view = render(<VisitScreen />);
    const complete = await shown('visit-complete');
    await act(async () => fireEvent.press(complete));
    const notes = await shown('visit-notes');
    await act(async () => fireEvent.changeText(notes, 'Owner asked for the new price list'));
    await tick(100);
    await toTheMapAndBackThroughTheLock(view);
    expect(await shown('visit-notes')).toHaveProp('value', 'Owner asked for the new price list');
  }, 60_000);
  it('Missed: the remark typed before the map is there again after the unlock', async () => {
    const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
    useLocalSearchParams.mockReturnValue({ id: planned.id });
    const view = render(<VisitScreen />);
    const missed = await shown('visit-missed');
    await act(async () => fireEvent.press(missed));
    await act(async () => fireEvent.press(screen.getByTestId('reason-SHOP_CLOSED')));
    const remark = await shown('visit-notes');
    await act(async () => fireEvent.changeText(remark, 'Shop closed for a wedding'));
    await tick(100);
    await toTheMapAndBackThroughTheLock(view);
    expect(await shown('visit-notes')).toHaveProp('value', 'Shop closed for a wedding');
    expect(screen.getByTestId('reason-SHOP_CLOSED')).toHaveProp('accessibilityState', expect.objectContaining({ checked: true }));
  }, 60_000);
});
