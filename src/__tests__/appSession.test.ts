/**
 * Composition-root tests (src/core/app.ts) with the mock server:
 * DEVICE_REVOKED from sync / heartbeat → wipe, wipe=false sign-out, config-version re-check,
 * sign-in pipeline states and the offline profile confirmation queue.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { destroyDatabase, wipeDatabase } from '../core/db/database';
import { MOCK_AUTH_STATE_KEY, MOCK_CONFIG_VERSION_KEY, MOCK_SCENARIO_KEY } from '../core/api/mockAuth';
import { KEYS } from '../core/storage';
import { authenticateBiometric, getBiometricCapability } from '../core/security/biometric';
import { stopApp } from '../testing/stopApp';

// round 6 (5): queued answers are in the encrypted session values: the stand-in keeps those (and nothing else)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const mockDb = (require('../testing/vaultOnlyDb') as typeof import('../testing/vaultOnlyDb')).createVaultOnlyDb();
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => mockDb),
  wipeDatabase: jest.fn(async () => mockDb.wipe()),
  destroyDatabase: jest.fn(async () => mockDb.wipe()),
}));
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({
  fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addEventListener: jest.fn(() => () => undefined),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({
  getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));

jest.setTimeout(20_000);
const flush = () => new Promise((r) => setTimeout(r, 0));

async function signIn() {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
}

beforeAll(async () => {
  await actions.start();
});
afterAll(stopApp);
beforeEach(async () => {
  await AsyncStorage.removeItem(MOCK_AUTH_STATE_KEY);
  await AsyncStorage.setItem(MOCK_SCENARIO_KEY, '');
  if (useApp.getState().session === 'signedIn') await actions.logout(true);
  actions.clearAuthNotice();
  useApp.setState({ online: true, devOffline: false, gate: null });
  jest.clearAllMocks();
});

describe('sign-in pipeline', () => {
  it('password login → device → me → bootstrap; first login needs profile confirmation then biometric offer', async () => {
    await signIn();
    const s = useApp.getState();
    expect(s.session).toBe('signedIn');
    expect(s.me?.user.id).toBe('u-1');
    expect(s.needsProfileConfirm).toBe(true);
    expect(s.biometricOfferPending).toBe(true);
    expect(actions.nextRoute()).toBe('/(app)/profile-confirm');
    expect(mockSecure.get(KEYS.accessToken)).toMatch(/^mock-access/);
  });

  it('channel not allowed: no session, no tokens left behind', async () => {
    await actions.discover('DEMO');
    await expect(actions.passwordLogin('admin@demo.local', 'Demo@1234')).rejects.toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' });
    expect(useApp.getState().session).toBe('signedOut');
  });

  it('device limit reached after tokens: tokens are dropped', async () => {
    await AsyncStorage.setItem(MOCK_SCENARIO_KEY, 'DEVICE_LIMIT_REACHED');
    await actions.discover('DEMO');
    await expect(actions.passwordLogin('9876543210', 'Demo@1234')).rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED' });
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
    expect(useApp.getState().session).toBe('signedOut');
  });
});

describe('profile confirmation (MB-05)', () => {
  it('online → confirmed immediately', async () => {
    await signIn();
    await expect(actions.confirmProfile({ name: 'Rahul Patil' })).resolves.toBe('CONFIRMED');
    expect(useApp.getState().needsProfileConfirm).toBe(false);
    expect(useApp.getState().me?.user.profileConfirmedAt).toBeTruthy();
    // PHASE4_CONTRACT §7: the prominent location disclosure comes next, then the biometric offer.
    expect(actions.nextRoute()).toBe('/(app)/location-disclosure');
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('ACCEPTED');
    expect(actions.nextRoute()).toBe('/(app)/biometric-setup');
  });

  it('offline → queued on the phone, sent on reconnect', async () => {
    await signIn();
    useApp.setState({ online: false });
    await expect(actions.confirmProfile({ name: 'Rahul P' })).resolves.toBe('QUEUED');
    expect(useApp.getState()).toMatchObject({ needsProfileConfirm: false, profileConfirmQueued: true });
    expect(JSON.parse(mockDb.vault.get(KEYS.pendingProfileConfirm)!)).toMatchObject({ name: 'Rahul P', userId: 'u-1' });
    useApp.setState({ online: true });
    await actions.flushProfileConfirm();
    expect(useApp.getState().profileConfirmQueued).toBe(false);
    expect(mockDb.vault.has(KEYS.pendingProfileConfirm)).toBe(false);
    expect(useApp.getState().bootstrap?.user.name).toBe('Rahul P');
  });
});

describe('device revoked', () => {
  it('DEVICE_REVOKED (wipe) from SYNC destroys the DB, secure storage and session, then explains', async () => {
    await signIn();
    mockSecure.set(KEYS.dbKey, 'k');
    mockSecure.set('db_encryption_key_copy', 'k');
    await AsyncStorage.setItem(MOCK_SCENARIO_KEY, 'DEVICE_REVOKED_WIPE');
    await expect(actions.syncNow(true)).resolves.toMatchObject({ error: 'DEVICE_REVOKED', skipped: 'BLOCKED' });
    await flush();
    await flush();
    expect(destroyDatabase).toHaveBeenCalledTimes(1);
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
    expect(mockSecure.has(KEYS.refreshToken)).toBe(false);
    expect(mockSecure.has(KEYS.dbKey)).toBe(false);
    expect(mockSecure.has('db_encryption_key_copy')).toBe(false); // the second copy goes with the wipe
    expect(await AsyncStorage.getItem(KEYS.orgCode)).toBeNull();
    expect(await AsyncStorage.getItem(KEYS.bootstrap)).toBeNull();
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', orgCode: null, bootstrap: null, authNotice: { code: 'DEVICE_REVOKED', details: { wipe: true } } });
  });

  it('heartbeat REVOKED without wipe signs out but keeps the encrypted DB and org code', async () => {
    await signIn();
    mockSecure.set(KEYS.dbKey, 'k');
    mockSecure.set('db_encryption_key_copy', 'k');
    await AsyncStorage.setItem(MOCK_SCENARIO_KEY, 'DEVICE_REVOKED_KEEP');
    await actions.heartbeat(true);
    expect(destroyDatabase).not.toHaveBeenCalled();
    expect(wipeDatabase).not.toHaveBeenCalled();
    expect(mockSecure.get(KEYS.dbKey)).toBe('k');
    expect(mockSecure.get('db_encryption_key_copy')).toBe('k');
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.me)).toBeNull();
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', orgCode: 'DEMO', authNotice: { code: 'DEVICE_REVOKED', details: { wipe: false } } });
  });

  it('tenant suspended during a session → signed out with the state notice', async () => {
    await signIn();
    await AsyncStorage.setItem(MOCK_SCENARIO_KEY, 'TENANT_SUSPENDED');
    await actions.heartbeat(true);
    await flush();
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', authNotice: { code: 'TENANT_SUSPENDED', details: { status: 'SUSPENDED' } } });
  });
});

describe('heartbeat configuration version', () => {
  it('stores configurationVersion and re-checks the version policy only when it changes', async () => {
    await signIn();
    const gate = jest.spyOn(actions, 'checkGate');
    await AsyncStorage.removeItem(KEYS.configVersion);
    await actions.heartbeat(true);
    expect(await AsyncStorage.getItem(KEYS.configVersion)).toBe('1');
    expect(gate).toHaveBeenCalledTimes(1);
    await actions.heartbeat(true);
    expect(gate).toHaveBeenCalledTimes(1);
    await AsyncStorage.setItem(MOCK_CONFIG_VERSION_KEY, '2');
    await actions.heartbeat(true);
    expect(await AsyncStorage.getItem(KEYS.configVersion)).toBe('2');
    expect(gate).toHaveBeenCalledTimes(2);
    gate.mockRestore();
    await AsyncStorage.removeItem(MOCK_CONFIG_VERSION_KEY);
  });
});

describe('simulator part 2: an update no longer required', () => {
  it('what waited (changes, files, comments, points) goes at once, not with the next timer round', async () => {
    await signIn();
    const sync = jest.spyOn(actions, 'syncNow').mockResolvedValue(null);
    useApp.setState({ gate: { kind: 'FORCE_UPDATE', reason: 'BELOW_MINIMUM', storeUrl: '', latestVersionName: '' } as never });
    await actions.checkGate();
    expect(useApp.getState().gate?.kind).toBe('OK');
    await new Promise((r) => setTimeout(r, 0));
    expect(sync).toHaveBeenCalledTimes(1);
    // a check that finds nothing changed starts nothing
    await actions.checkGate();
    await new Promise((r) => setTimeout(r, 0));
    expect(sync).toHaveBeenCalledTimes(1);
    // offline: the reconnect sync does it
    useApp.setState({ gate: { kind: 'MAINTENANCE' } as never, online: false });
    await actions.checkGate().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(sync).toHaveBeenCalledTimes(1);
    sync.mockRestore();
  });
});

describe('biometric lock', () => {
  it('enabling requires a successful scan; unlock clears the lock; fallback signs out keeping data', async () => {
    await signIn();
    const labels = { prompt: 'p', cancel: 'c', fallback: 'f' };
    (authenticateBiometric as jest.Mock).mockResolvedValueOnce('cancelled');
    await expect(actions.setBiometricEnabled(true, labels)).resolves.toBe('cancelled');
    expect(useApp.getState().biometric.enabled).toBe(false);
    await expect(actions.setBiometricEnabled(true, labels)).resolves.toBe('success');
    expect(useApp.getState().biometric.enabled).toBe(true);

    useApp.setState({ locked: true });
    (authenticateBiometric as jest.Mock).mockResolvedValueOnce('failed');
    await expect(actions.unlock(labels)).resolves.toBe('failed');
    expect(useApp.getState().locked).toBe(true);
    await expect(actions.unlock(labels)).resolves.toBe('success');
    expect(useApp.getState().locked).toBe(false);

    useApp.setState({ locked: true });
    await actions.lockFallbackToLogin();
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', locked: false, orgCode: 'DEMO' });
    expect(wipeDatabase).not.toHaveBeenCalled();
  });

  it('Android report 1 K7: offline, "sign in with OTP or password" does not sign out — session, lock and tokens stay', async () => {
    await signIn();
    useApp.setState({ locked: true, online: false });
    const token = mockSecure.get(KEYS.refreshToken);
    await expect(actions.lockFallbackToLogin()).resolves.toBe('OFFLINE');
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true });
    expect(mockSecure.get(KEYS.refreshToken)).toBe(token);
    await expect(actions.lockFallbackImpact()).resolves.toMatchObject({ online: false });
    // the offline unlock (biometric / device credential) still works
    await expect(actions.unlock({ prompt: 'p', cancel: 'c', fallback: 'f' })).resolves.toBe('success');
    expect(useApp.getState().locked).toBe(false);
    // online it signs out as before (keeping the data)
    useApp.setState({ locked: true, online: true });
    await expect(actions.lockFallbackToLogin()).resolves.toBe('SIGNED_OUT');
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', locked: false });
    expect(wipeDatabase).not.toHaveBeenCalled();
  });

  it('third review of 12f7f38 (5): "online" but our server does not answer → nothing is signed out', async () => {
    await signIn();
    useApp.setState({ locked: true, online: true });
    const token = mockSecure.get(KEYS.refreshToken);
    const ping = jest.spyOn(api, 'appConfig').mockRejectedValue(new ApiError('NETWORK_ERROR', 'no route to host', true));
    try {
      await expect(actions.lockFallbackToLogin()).resolves.toBe('UNREACHABLE');
      expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true });
      expect(mockSecure.get(KEYS.refreshToken)).toBe(token);
      // no answer at all (a captive portal holding the request) → the same, after a short wait
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      ping.mockReturnValue(new Promise(() => undefined));
      const out = actions.lockFallbackToLogin();
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(out).resolves.toBe('UNREACHABLE');
      jest.useRealTimers();
      expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true });
      expect(ping).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
      ping.mockRestore();
    }
    // round 5 (2): the server announces maintenance or a forced update → that screen, nobody is signed out
    const real = await api.appConfig();
    for (const [policy, kind] of [[{ ...real, maintenanceMode: true }, 'MAINTENANCE'], [{ ...real, minimumSupportedBuild: 999_999 }, 'FORCE_UPDATE']] as const) {
      const gate = jest.spyOn(api, 'appConfig').mockResolvedValue(policy);
      try {
        await expect(actions.lockFallbackToLogin()).resolves.toBe('BLOCKED');
      } finally {
        gate.mockRestore();
      }
      expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true, gate: { kind } });
      expect(mockSecure.get(KEYS.refreshToken)).toBe(token);
    }
    await actions.checkGate(); // the real policy again (cache and gate), nothing of this reaches later tests
    expect(useApp.getState().gate).toMatchObject({ kind: 'OK' });
    // the server answers → signed out as before
    await expect(actions.lockFallbackToLogin()).resolves.toBe('SIGNED_OUT');
    expect(useApp.getState()).toMatchObject({ session: 'signedOut', locked: false });
  });
});

describe('simulator M7 / M14, review LOW 5: what runs after sign-in and after a cold start', () => {
  it('sign-in: interrupted uploads are reset, and the tracker decides again AFTER the first sync (attendance is on the phone)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SqliteFileRefStore } = require('../core/db/sqliteStores') as typeof import('../core/db/sqliteStores');
    const reset = jest.spyOn(SqliteFileRefStore.prototype, 'resetInFlight');
    const order: string[] = [];
    const sync = jest.spyOn(actions, 'syncNow').mockImplementation(async () => void order.push('sync') as never);
    const track = jest.spyOn(actions, 'syncTracking').mockImplementation(async () => void order.push('track'));
    await signIn();
    expect(reset).toHaveBeenCalled();
    expect(order.lastIndexOf('track')).toBeGreaterThan(order.indexOf('sync'));
    sync.mockRestore();
    track.mockRestore();
    reset.mockRestore();
  });

});

describe('P11-M134: the lock hangs on the person\'s own switch, not on whether the sensor can be used right now', () => {
  const capability = (c: { available: boolean; enrolment: 'SOME' | 'NONE' | 'UNKNOWN' }) => (getBiometricCapability as jest.Mock).mockResolvedValue({ kind: 'generic', ...c });
  const on = async () => {
    capability({ available: true, enrolment: 'SOME' });
    await signIn();
    await actions.setBiometricEnabled(true, { prompt: 'p', cancel: 'c', fallback: 'f' });
  };
  /** The start of the app once more, over the way the app itself tries it again. */
  const again = async () => {
    useApp.setState({ storageUnavailable: true, locked: false, biometric: { available: false, kind: 'generic', enabled: false }, lockGone: false });
    await actions.retryStart();
  };
  afterEach(() => {
    (getBiometricCapability as jest.Mock).mockImplementation(async () => ({ available: true, kind: 'face' }));
    jest.restoreAllMocks();
  });

  it('start of the app, the sensor not available or the question about it failed: locked', async () => {
    await on();
    capability({ available: false, enrolment: 'UNKNOWN' });
    await again();
    expect(useApp.getState()).toMatchObject({ session: 'signedIn', locked: true, lockGone: false, biometric: { enabled: true, available: false } });
  });

  it('start of the app, surely nothing set up any more: open, the lock is switched off and the person is told until they have read it', async () => {
    await on();
    capability({ available: false, enrolment: 'NONE' });
    await again();
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: true, biometric: { enabled: false } });
    capability({ available: true, enrolment: 'SOME' }); // set up again: the lock stays off until the person switches it on
    await again();
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: true, biometric: { enabled: false } });
    await actions.lockGoneRead();
    await again();
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: false, biometric: { enabled: false } });
  });

  it('coming back: a sensor that was not available at the last return does not keep the next one from locking', async () => {
    await on();
    const now = jest.spyOn(Date, 'now');
    const t = Date.now();
    capability({ available: false, enrolment: 'UNKNOWN' });
    now.mockReturnValue(t);
    actions.onAppState('background');
    now.mockReturnValue(t + 1_000);
    actions.onAppState('active');
    await flush();
    expect(useApp.getState()).toMatchObject({ locked: false, biometric: { enabled: true, available: false } });
    actions.onAppState('background');
    now.mockReturnValue(t + 10 * 60_000);
    actions.onAppState('active');
    expect(useApp.getState().locked).toBe(true);
    // and a success that belongs to before the next time away does not count either
    let answer!: (r: string) => void;
    (authenticateBiometric as jest.Mock).mockReturnValueOnce(new Promise((r) => (answer = r)));
    const late = actions.unlock({ prompt: 'p', cancel: 'c', fallback: 'f' });
    actions.onAppState('background');
    now.mockReturnValue(t + 20 * 60_000);
    actions.onAppState('active');
    answer('success');
    await expect(late).resolves.toBe('cancelled');
    expect(useApp.getState().locked).toBe(true);
  });

  it('a success that comes after the sign-out does not switch the lock on for the next person', async () => {
    await signIn();
    let answer!: (r: string) => void;
    (authenticateBiometric as jest.Mock).mockReturnValueOnce(new Promise((r) => (answer = r)));
    const late = actions.completeBiometricOffer(true, { prompt: 'p', cancel: 'c', fallback: 'f' });
    await flush();
    await actions.logout(true);
    answer('success');
    await expect(late).resolves.toBe('cancelled');
    expect(await AsyncStorage.getItem(KEYS.biometricEnabled)).toBeNull();
    expect(await AsyncStorage.getItem(KEYS.biometricOffered)).toBeNull();
  });

  it('coming back with nothing set up any more: open and told', async () => {
    await on();
    useApp.setState({ locked: true });
    capability({ available: false, enrolment: 'NONE' });
    actions.onAppState('background');
    actions.onAppState('active');
    await flush();
    expect(useApp.getState()).toMatchObject({ locked: false, lockGone: true, biometric: { enabled: false } });
  });
});
