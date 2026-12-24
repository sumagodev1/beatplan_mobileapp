/**
 * Round 6 (4): a signed-in phone whose encrypted storage cannot be read at the start (key store locked before the first
 * unlock, file busy …). "Could not be read" is not "nothing there": the tokens and the work stay, the start tries again,
 * and the person can try again later. Real SQLite (node), the mock server.
 */
import { fireEvent, render, screen, act } from '@testing-library/react-native';
import { actions, STORAGE_RETRY_DELAYS_MS, useApp } from '../core/app';
import * as database from '../core/db/database';
import { KEYS } from '../core/storage';
import { FakeSQLiteDatabase } from '../testing/nodeSqlite';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';
import Splash from '../app/index';
import i18n from '../i18n';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn(), Redirect: () => null };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(60_000);

const settle = () => new Promise((r) => setTimeout(r, 100));
async function signIn() {
  useApp.setState({ online: true });
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  useApp.setState({ online: false });
}
/** The app is closed and started again; the first `n` opens of the storage fail with "database is locked". */
async function restart(n: number) {
  actions.dispose();
  await (database as { newAppStartForTests?: () => Promise<void> }).newAppStartForTests?.();
  let left = n;
  const o = FakeSQLiteDatabase.prototype.execAsync;
  const spy = jest.spyOn(FakeSQLiteDatabase.prototype, 'execAsync').mockImplementation(function (this: FakeSQLiteDatabase, s: string) {
    if (/journal_mode/.test(s) && left-- > 0) return Promise.reject(new Error('Error code 5: database is locked'));
    return o.call(this, s);
  });
  useApp.setState({ session: 'unknown', me: null, bootstrap: null, storageUnavailable: false });
  await actions.start();
  await settle();
  return spy;
}
const tokensKept = () => mockSecure.has(KEYS.accessToken) && mockSecure.has(KEYS.refreshToken);

beforeAll(async () => {
  await warmUpReactNative();
  await actions.start();
}, 60_000);
afterAll(stopApp);
beforeEach(async () => {
  jest.restoreAllMocks();
  useApp.setState({ online: true, storageUnavailable: false });
  if (useApp.getState().session !== 'signedIn') await signIn();
});

describe('round 6 (4): a failed open at the start never signs the person out', () => {
  it('one failed open: the start tries again and the session is there', async () => {
    await restart(1);
    expect(useApp.getState().session).toBe('signedIn');
    expect(useApp.getState().me?.user.id).toBeTruthy();
    expect(tokensKept()).toBe(true);
    expect(useApp.getState().storageUnavailable).toBe(false);
  });

  it('every open fails: tokens and session data are kept, neither signed in nor out, the person is told; "Try again" restores it', async () => {
    const spy = await restart(1 + STORAGE_RETRY_DELAYS_MS.length);
    expect(tokensKept()).toBe(true);
    expect(useApp.getState().session).toBe('unknown'); // not 'signedOut': the login screen is not shown
    expect(useApp.getState().storageUnavailable).toBe(true);
    expect(database.databaseOpenFailures()).toBe(0); // "locked" is never counted towards a reset
    render(<Splash />);
    expect(screen.getByTestId('storage-unavailable-body')).toHaveTextContent(i18n.t('storage.unavailableBody'));
    spy.mockRestore(); // the phone was unlocked
    await act(async () => {
      fireEvent.press(screen.getByTestId('storage-retry'));
    });
    await act(settle);
    screen.unmount();
    expect(useApp.getState().session).toBe('signedIn');
    expect(useApp.getState().storageUnavailable).toBe(false);
    expect(tokensKept()).toBe(true);
    // a later normal start still works
    await restart(0);
    expect(useApp.getState().session).toBe('signedIn');
  });

  it('a phone without a session is still signed out at once (no tries)', async () => {
    await actions.logout(true);
    const spy = await restart(0);
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().storageUnavailable).toBe(false);
    spy.mockRestore();
  });
});
