/**
 * Review of 0588066 and simulator report 1 (F3, F6, F7):
 *  - a sign-in whose storage cannot be opened (a file a wipe left behind that cannot be deleted yet) shows the storage
 *    message with words for a sign-in (nobody is "still signed in"), "Try again" leads on, nothing of the wiped person
 *    comes back;
 *  - a confirmed reset behind the storage message (session unknown) ends that session: tokens and the app lock go, the
 *    message ("still signed in, nothing deleted") goes, straight to a clean sign-in;
 *  - "opens again" behind the message reads the session again, so the message goes.
 * Real SQLite (node), the mock server.
 */
import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { actions, useApp } from '../core/app';
import * as database from '../core/db/database';
import { KEYS, kv } from '../core/storage';
import { stopApp } from '../testing/stopApp';
import { warmUpReactNative } from '../testing/warmUp';
import { gateRedirect, type GateRouteState } from '../ui/gateRoute';
import Splash from '../app/index';
import i18n from '../i18n';
import * as SQLite from 'expo-sqlite';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
const mockBox = { locked: false, href: [] as string[], segments: ['(app)', 'customer', '[id]'] as string[], pushed: [] as unknown[] };
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => {
    if (mockBox.locked) throw new Error('User interaction is not allowed.');
    return mockSecure.get(k) ?? null;
  }),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: false, isInternetReachable: false })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn((to: unknown) => mockBox.pushed.push(to)), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return {
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: jest.fn(() => ({})),
    useFocusEffect: jest.fn(),
    Redirect: ({ href }: { href: string }) => {
      mockBox.href.push(String(href));
      return null;
    },
    Stack: Object.assign(
      () => {
        mockBox.href.push('STACK RENDERED');
        return null;
      },
      { Screen: () => null },
    ),
    useSegments: () => mockBox.segments,
    Tabs: () => null,
    usePathname: () => '/',
    Link: () => null,
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.setTimeout(60_000);

const settle = () => new Promise((r) => setTimeout(r, 100));
const A = '9876543210';
async function signIn(mobile = A) {
  useApp.setState({ online: true });
  await actions.discover('DEMO');
  await actions.passwordLogin(mobile, 'Demo@1234');
  useApp.setState({ online: false });
}
const tokensKept = () => mockSecure.has(KEYS.accessToken) && mockSecure.has(KEYS.refreshToken);
const routeState = (): GateRouteState => {
  const s = useApp.getState();
  return { gate: s.gate, session: s.session, locked: s.locked, notice: s.authNotice, storageUnavailable: s.storageUnavailable };
};
beforeAll(async () => {
  await warmUpReactNative();
  await kv.setItem(KEYS.language, 'en');
  await actions.start();
}, 60_000);
afterAll(stopApp);
beforeEach(async () => {
  jest.restoreAllMocks();
  mockBox.locked = false;
  mockBox.pushed.length = 0;
  mockBox.segments = ['(app)', 'customer', '[id]'];
  useApp.setState({ online: true, storageUnavailable: false, gateChecked: true, gate: { kind: 'OK' } as never, pushNav: null });
  if (useApp.getState().session !== 'signedIn') await signIn();
  await kv.removeItem(KEYS.biometricEnabled);
});


const photos = async () => (await (await database.getDb()).getAllAsync<{ id: string }>('SELECT id FROM files')).map((r) => r.id);
const addPhoto = async (id: string) =>
  (await database.getDb()).runAsync("INSERT INTO files (id,purpose,local_uri,mime,size_bytes,sha256,status,created_at,updated_at) VALUES (?,'VISIT_PHOTO','evidence/x.jpg','image/jpeg',5,'x','PENDING_UPLOAD',1,1)", [id]);
const splashBody = async () => {
  const r = render(<Splash />);
  await act(settle);
  const body = screen.queryByTestId('storage-unavailable-body')?.props.children ?? null;
  r.unmount();
  return body;
};

describe('review of 0588066: a sign-in while a wiped file cannot be deleted yet', () => {
  it('the sign-in shows the storage message for a sign-in; once the file goes, the next sign-in opens a new file without the old work', async () => {
    await addPhoto('OLD-PERSON');
    const del = jest.spyOn(SQLite, 'deleteDatabaseAsync').mockRejectedValue(new Error('Unable to delete the database file'));
    await actions.handleDeviceRevoked(true);
    expect(await kv.getItem('db.deleteAtStart')).not.toBeNull();
    useApp.setState({ authNotice: null });
    await expect(signIn()).rejects.toBeTruthy();
    expect(useApp.getState()).toMatchObject({ storageUnavailable: true, storageAtSignIn: true });
    expect(await splashBody()).toBe(i18n.t('storage.atSignInBody'));
    expect(await splashBody()).not.toBe(i18n.t('storage.unavailableBody'));
    del.mockRestore();
    await actions.retryStart();
    await settle();
    expect(useApp.getState()).toMatchObject({ storageUnavailable: false, storageAtSignIn: false, session: 'signedOut' });
    await signIn();
    expect(useApp.getState().session).toBe('signedIn');
    expect(await photos()).toEqual([]);
    expect(await kv.getItem('db.deleteAtStart')).toBeNull();
  });
});

describe('simulator report 1: the reset behind the storage message', () => {
  const behindTheMessage = async () => {
    await kv.setItem(KEYS.biometricEnabled, '1');
    useApp.setState({ session: 'unknown', storageUnavailable: true, storageHint: true, dbKeyGone: true, locked: true, biometric: { ...useApp.getState().biometric, enabled: true } });
  };
  it('F3 / F7: a confirmed reset ends the session that could not be read — tokens and the app lock go, the message goes', async () => {
    await behindTheMessage();
    jest.spyOn(database, 'tryOpenAgain').mockResolvedValue({ opened: false, kind: 'KEY_GONE' });
    await expect(actions.resetUnreadableDatabase()).resolves.toBe('RESET');
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', storageUnavailable: false, storageHint: false, locked: false, dbKeyGone: false });
    expect(mockSecure.has(KEYS.accessToken) || mockSecure.has(KEYS.refreshToken)).toBe(false);
    expect(await kv.getItem(KEYS.biometricEnabled)).toBeNull();
    expect(await splashBody()).toBeNull();
    expect(gateRedirect(routeState(), 'unlock')).toBe('/(auth)/org-code');
  });
  it('F6: "opens again" reads the session behind the message again — the message goes', async () => {
    await behindTheMessage();
    await kv.removeItem(KEYS.biometricEnabled);
    jest.spyOn(database, 'tryOpenAgain').mockResolvedValue({ opened: true });
    await expect(actions.resetUnreadableDatabase()).resolves.toBe('OPENS_AGAIN');
    await settle();
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', storageUnavailable: false });
    expect(tokensKept()).toBe(true);
  });
});
