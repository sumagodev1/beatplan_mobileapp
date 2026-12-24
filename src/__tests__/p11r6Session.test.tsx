/**
 * Round 6 (5): queued answers (profile confirmation, consent, disclosure) are encrypted and belong to one person.
 * Round 6 (4): a signed-in phone whose encrypted storage cannot be read at the start (key store locked before the first
 * unlock, file busy …). "Could not be read" is not "nothing there": the tokens and the work stay, the start tries again,
 * and the person can try again later. Real SQLite (node), the mock server.
 */
import { fireEvent, render, screen, act } from '@testing-library/react-native';
import { actions, api, STORAGE_RETRY_DELAYS_MS, useApp } from '../core/app';
import * as database from '../core/db/database';
import { KEYS, kv } from '../core/storage';
import { ApiError } from '../core/api/types';
import { queueAs, queuedEntry } from '../testing/queued';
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
const A = '9876543210';
const B = '9876543211';
async function signIn(mobile = A) {
  useApp.setState({ online: true });
  await actions.discover('DEMO');
  await actions.passwordLogin(mobile, 'Demo@1234');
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

describe('round 6 (5): queued answers are encrypted and belong to the person who gave them', () => {
  beforeEach(async () => {
    if (useApp.getState().session === 'signedIn') await actions.logout(true);
    await signIn(A);
  });

  it('an answer given offline is kept in the encrypted storage with its person, not in plain AsyncStorage', async () => {
    await expect(actions.confirmProfile({ name: 'Name of A' })).resolves.toBe('QUEUED');
    expect(await kv.getItem(KEYS.pendingProfileConfirm)).toBeNull();
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ name: 'Name of A', userId: useApp.getState().me?.user.id });
  });

  it("A's late RESULT_UNKNOWN after A logged out and B signed in: nothing written back, nothing sent as B", async () => {
    await queueAs(KEYS.pendingProfileConfirm, { name: 'Name of A', email: 'a@example.com', idempotencyKey: 'pk-A' });
    let fail!: (e: unknown) => void;
    const spy = jest.spyOn(api, 'confirmProfile').mockReturnValueOnce(new Promise((_r, rej) => (fail = rej)) as never);
    useApp.setState({ online: true });
    const late = actions.flushProfileConfirm();
    await settle();
    await actions.logout(true);
    await signIn(B);
    const nameOfB = useApp.getState().me?.user.name;
    fail(new ApiError('INTERNAL_ERROR', 'x', true, { reason: 'RESULT_UNKNOWN' }, 503));
    await late;
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
    spy.mockClear();
    useApp.setState({ online: true });
    await actions.flushProfileConfirm();
    expect(spy).not.toHaveBeenCalled();
    expect(useApp.getState().me?.user.name).toBe(nameOfB);
  });

  it("A's late success after the switch never puts A's name on B's profile", async () => {
    let done!: (v: unknown) => void;
    useApp.setState({ online: true });
    jest.spyOn(api, 'confirmProfile').mockReturnValueOnce(new Promise((r) => (done = r)) as never);
    const late = actions.confirmProfile({ name: 'Name of A' }).catch((e: Error) => e.name);
    await settle();
    await actions.logout(true);
    await signIn(B);
    const nameOfB = useApp.getState().me?.user.name;
    done({ profileConfirmedAt: '2026-12-24T06:00:00.000Z', correctionRequest: null });
    expect(await late).toBe('StaleSessionError');
    expect(useApp.getState().me?.user.name).toBe(nameOfB);
    expect(useApp.getState().bootstrap?.user.name).not.toBe('Name of A');
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
  });

  it("no remembered last person: A's queued answers are never sent as B (and are removed)", async () => {
    await queueAs(KEYS.pendingProfileConfirm, { name: 'Name of A', idempotencyKey: 'pk-A' });
    await queueAs(KEYS.pendingLocationDisclosure, { accepted: true, textVersion: 'v1', idempotencyKey: 'dk-A' });
    await actions.logout(false);
    await kv.removeItem(KEYS.lastUserId);
    const profile = jest.spyOn(api, 'confirmProfile');
    const disclosure = jest.spyOn(api, 'acceptLocationDisclosure');
    await signIn(B);
    useApp.setState({ online: true });
    await actions.flushProfileConfirm();
    await actions.flushLocationDisclosure();
    expect(profile).not.toHaveBeenCalled();
    expect(disclosure).not.toHaveBeenCalled();
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toBeNull();
    expect(await queuedEntry(KEYS.pendingLocationDisclosure)).toBeNull();
  });

  it('an older build kept them in plain AsyncStorage: moved at the start for the signed-in person, the plain copy gone', async () => {
    const owner = useApp.getState().me?.user.id;
    await kv.setJSON(KEYS.pendingProfileConfirm, { name: 'Name of A', idempotencyKey: 'pk-old' });
    await kv.setJSON(KEYS.pendingTrackingConsent, { disclosureVersion: 'v1', policyHash: 'h', idempotencyKey: 'ck-old' });
    await restart(0);
    expect(await kv.getItem(KEYS.pendingProfileConfirm)).toBeNull();
    expect(await kv.getItem(KEYS.pendingTrackingConsent)).toBeNull();
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ name: 'Name of A', idempotencyKey: 'pk-old', userId: owner });
    expect(useApp.getState().profileConfirmQueued).toBe(true);
  });

  it('plain copies on a phone nobody is signed in to, and no last person known: removed, never adopted', async () => {
    await actions.logout(true);
    await kv.removeItem(KEYS.lastUserId);
    await kv.setJSON(KEYS.pendingLocationDisclosure, { accepted: true, textVersion: 'v1', idempotencyKey: 'dk-old' });
    await restart(0);
    expect(await kv.getItem(KEYS.pendingLocationDisclosure)).toBeNull();
    await signIn(B);
    expect(await queuedEntry(KEYS.pendingLocationDisclosure)).toBeNull();
  });

  it('the reset text names the queued confirmations and consents', () => {
    for (const lng of ['en', 'hi', 'mr']) expect(i18n.t('dbReset.body', { lng })).not.toBe(i18n.t('dbReset.body', { lng: lng === 'en' ? 'hi' : 'en' }));
    expect(i18n.t('dbReset.body', { lng: 'en' })).toMatch(/profile confirmations, consents and answers to the location notice/);
  });
});
