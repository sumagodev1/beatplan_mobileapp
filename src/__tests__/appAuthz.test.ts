/**
 * PHASE4_CONTRACT on the composition root (src/core/app.ts) with the mock server: channel denied in session,
 * location disclosure flow (online / offline), authzVersion change on heartbeat refreshes the bootstrap, permission
 * gating of field actions, effective policy and navigation stored offline.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { emptyCustomer } from '../core/customers/record';
import { actions, engine, LOCATION_DISCLOSURE_TEXT_VERSION, useApp } from '../core/app';
import { wipeDatabase } from '../core/db/database';
import {
  MOCK_AUTH_STATE_KEY, MOCK_AUTHZ_VERSION_KEY, MOCK_DISCLOSURE_VERSION_KEY, MOCK_REVOKED_PERMISSIONS_KEY, MOCK_SCENARIO_KEY,
} from '../core/api/mockAuth';
import type { OutboxOperation } from '../core/sync/types';
import { attendanceOfflineAllowed, can, needsLocationDisclosure } from '../core/authz';
import { KEYS } from '../core/storage';
import { resolveNavigation } from '../ui/navItems';
import i18n from '../i18n';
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
  await AsyncStorage.removeItem(MOCK_REVOKED_PERMISSIONS_KEY);
  await AsyncStorage.removeItem(MOCK_AUTHZ_VERSION_KEY);
  await AsyncStorage.removeItem(MOCK_DISCLOSURE_VERSION_KEY);
  await AsyncStorage.setItem(MOCK_SCENARIO_KEY, '');
  jest.restoreAllMocks();
  if (useApp.getState().session === 'signedIn') await actions.logout(true);
  actions.clearAuthNotice();
  useApp.setState({ online: true, devOffline: false, gate: null });
  jest.clearAllMocks();
});

const customer = { ...emptyCustomer('x'), name: 'New Outlet', category: 'A' };

describe('bootstrap authorization (stored offline)', () => {
  it('carries permissions, channels, scope, roles, authzVersion, effective policy and navigation; all stored', async () => {
    await signIn();
    const boot = useApp.getState().bootstrap!;
    expect(boot).toMatchObject({ channels: ['MOBILE'], dataScope: 'OWN', authzVersion: 1, roles: [{ key: 'FIELD_EMPLOYEE' }] });
    expect(boot.permissions).toContain('customer.field.create');
    expect(attendanceOfflineAllowed(boot)).toBe(true);
    // Review L4: stored in the encrypted database (session_vault), never in plain AsyncStorage.
    expect(await AsyncStorage.getItem(KEYS.bootstrap)).toBeNull();
    expect(await AsyncStorage.getItem(KEYS.me)).toBeNull();
    const write = (mockDb.runAsync.mock.calls as unknown as [string, string[]][])
      .filter(([sql, args]) => sql.includes('session_vault') && args?.[0] === KEYS.bootstrap)
      .pop();
    expect(write).toBeDefined();
    const stored = JSON.parse(write![1][1]!);
    expect(stored.navigation.tabs.map((t: { key: string }) => t.key)).toEqual(['home', 'today', 'outlets', 'sync']);
    expect(await AsyncStorage.getItem(KEYS.authzVersion)).toBe('1');
    expect(resolveNavigation(stored).source).toBe('server');
  });
});

describe('authzVersion change on heartbeat', () => {
  it('refreshes the bootstrap: a removed permission hides the action and blocks the write', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    expect(can(useApp.getState().bootstrap, 'customers.create')).toBe(true);
    await actions.setMockPermissionRevoked('customer.field.create', true); // mock Org Admin edits the role
    const boot = useApp.getState().bootstrap!;
    expect(boot.authzVersion).toBe(2);
    expect(boot.permissions).not.toContain('customer.field.create');
    expect(can(boot, 'customers.create')).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.authzVersion)).toBe('2');
    await expect(actions.createCustomer(customer)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { capability: 'customers.create' } });
    // Given back → visible again, no new sign-in.
    await actions.setMockPermissionRevoked('customer.field.create', false);
    expect(can(useApp.getState().bootstrap, 'customers.create')).toBe(true);
    expect(useApp.getState().session).toBe('signedIn');
  });

  it('one-minute foreground tick: a change made while the app stays open (person moved) arrives without re-login', async () => {
    await signIn();
    const before = useApp.getState().bootstrap!;
    // Mock Org Admin moves the person: only authzVersion changes on the server; nothing is pulled for an OWN scope.
    await AsyncStorage.setItem(MOCK_AUTHZ_VERSION_KEY, '7');
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 61_000); // past the 30 s heartbeat throttle
    try {
      await actions.foregroundTick();
      await flush();
    } finally {
      clock.mockRestore();
    }
    expect(useApp.getState().bootstrap).not.toBe(before);
    expect(useApp.getState().bootstrap!.authzVersion).toBe(7);
    expect(await AsyncStorage.getItem(KEYS.authzVersion)).toBe('7');
    expect(useApp.getState().session).toBe('signedIn');
  });

  it('foreground tick does nothing offline', async () => {
    await signIn();
    useApp.setState({ online: false });
    const before = useApp.getState().bootstrap;
    await AsyncStorage.setItem(MOCK_AUTHZ_VERSION_KEY, '9');
    await actions.foregroundTick();
    expect(useApp.getState().bootstrap).toBe(before);
  });

  it('same authzVersion → no bootstrap refresh', async () => {
    await signIn();
    const before = useApp.getState().bootstrap;
    await actions.heartbeat(true);
    expect(useApp.getState().bootstrap).toBe(before);
  });
});

describe('location disclosure (PHASE4_CONTRACT §7)', () => {
  it('required after sign-in; field actions wait for it, viewing and syncing do not', async () => {
    await signIn();
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(true);
    await actions.confirmProfile({ name: 'Rahul Patil' });
    expect(actions.nextRoute()).toBe('/(app)/location-disclosure');
    await expect(actions.attendanceCheckIn(null)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'LOCATION_DISCLOSURE' } });
    await expect(actions.createCustomer(customer)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const report = await actions.syncNow(true);
    expect(report?.error).toBeUndefined();
  });

  it('"Not now" lets the user in; the disclosure stays required for field actions', async () => {
    await signIn();
    await actions.confirmProfile({ name: 'Rahul Patil' });
    actions.deferLocationDisclosure();
    expect(actions.nextRoute()).toBe('/(app)/biometric-setup');
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(true);
  });

  it('online accept → POSTed (server records it) and the next bootstrap no longer asks', async () => {
    await signIn();
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('ACCEPTED');
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(false);
    const mockState = JSON.parse((await AsyncStorage.getItem(MOCK_AUTH_STATE_KEY))!);
    expect(mockState.disclosures['u-1']).toMatchObject({ textVersion: expect.any(String) });
    await actions.setMockPermissionRevoked('exp.claim.submit', true); // any authz bump → bootstrap refresh
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(false);
  });

  it('offline accept → queued; field work allowed meanwhile; sent before the next push', async () => {
    await signIn();
    useApp.setState({ online: false });
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('QUEUED');
    expect(useApp.getState()).toMatchObject({ disclosureQueued: true });
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(false);
    expect(JSON.parse(mockDb.vault.get(KEYS.pendingLocationDisclosure)!)).toMatchObject({ userId: useApp.getState().me?.user.id }); // encrypted, with its person
    await expect(actions.createCustomer(customer)).resolves.toEqual(expect.any(String));
    // A bootstrap refresh before the flush must not ask again.
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect(useApp.getState().disclosureQueued).toBe(false);
    expect(mockDb.vault.has(KEYS.pendingLocationDisclosure)).toBe(false);
    const mockState = JSON.parse((await AsyncStorage.getItem(MOCK_AUTH_STATE_KEY))!);
    expect(mockState.disclosures['u-1']).toBeTruthy();
  });

  it('withdrawn by the organization → asked again after the refresh', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    await actions.resetMockLocationDisclosure();
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(true);
  });
});

describe('channel denied (CHANNEL_NOT_ALLOWED)', () => {
  it('at sign-in: no session, tokens dropped, state screen code', async () => {
    await actions.discover('DEMO');
    // The Org Admin is calculated Web + Mobile but has no portal.mobile.access: /mobile/* answers 403 (review M5).
    await expect(actions.passwordLogin('admin@demo.local', 'Demo@1234')).rejects.toMatchObject({
      code: 'CHANNEL_NOT_ALLOWED', details: { permission: 'portal.mobile.access' },
    });
    // A sign-in refusal is not a session that ended: the state screen must not say "you were signed out".
    expect(useApp.getState().authNotice?.details?.sessionEnded).toBeUndefined();
    expect(useApp.getState().session).toBe('signedOut');
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
  });

  it('in session (role lost the mobile channel): signed out with the channel notice; unsynced work kept and counted', async () => {
    await signIn();
    useApp.setState({ counts: { pending: 2, failed: 0, conflicts: 1, blocked: 0, held: 0 } });
    await actions.setMockScenario('CHANNEL_NOT_ALLOWED');
    for (let i = 0; i < 20 && useApp.getState().session === 'signedIn'; i++) await flush();
    const s = useApp.getState();
    expect(s.session).toBe('signedOut');
    expect(s.authNotice).toMatchObject({ code: 'CHANNEL_NOT_ALLOWED', details: { unsynced: 3 } });
    expect(wipeDatabase).not.toHaveBeenCalled(); // encrypted unsynced work stays for the next sign-in
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
    expect(useApp.getState().orgCode).toBe('DEMO');
  });
});

describe('mobile access permission missing (review M5)', () => {
  it('at sign-in: MOBILE channel but no portal.mobile.access → CHANNEL_NOT_ALLOWED, no session', async () => {
    await AsyncStorage.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(['portal.mobile.access']));
    await actions.discover('DEMO');
    await expect(actions.passwordLogin('9876543210', 'Demo@1234')).rejects.toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' });
    expect(useApp.getState().session).toBe('signedOut');
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
  });

  it('in session: removed from the role → signed out with the channel notice; unsynced work kept and counted', async () => {
    await signIn();
    useApp.setState({ counts: { pending: 1, failed: 0, conflicts: 0, blocked: 1, held: 0 } });
    await actions.setMockPermissionRevoked('portal.mobile.access', true);
    for (let i = 0; i < 20 && useApp.getState().session === 'signedIn'; i++) await flush();
    const s = useApp.getState();
    expect(s.session).toBe('signedOut');
    expect(s.authNotice).toMatchObject({ code: 'CHANNEL_NOT_ALLOWED', details: { permission: 'portal.mobile.access', sessionEnded: true, unsynced: 2 } });
    expect(wipeDatabase).not.toHaveBeenCalled();
  });
});

describe('dataset permission removed by a bootstrap refresh (review M4)', () => {
  it('forgets exactly the datasets the role may not read any more', async () => {
    await signIn();
    const forget = jest.spyOn(engine, 'forgetDataset');
    await actions.setMockPermissionRevoked('customer.field.create', true);
    expect(forget).not.toHaveBeenCalled(); // Outlets still readable through visit.record.create
    await actions.setMockPermissionRevoked('visit.record.create', true);
    // §11.1 gate mobile.beats = beat.record.view | visit.record.create (and PHASE8 §11.0 mobile.plans = plan.record.view | visit.record.create): the field employee reads beats and plans through the latter.
    expect(forget.mock.calls.map((c) => c[0]).sort()).toEqual(['beats', 'customers', 'plans', 'visits']);
    expect(useApp.getState().session).toBe('signedIn');
  });
});

describe('location disclosure version (review M6)', () => {
  it("sends the server's current version from the bootstrap", async () => {
    await AsyncStorage.setItem(MOCK_DISCLOSURE_VERSION_KEY, '2027-01-v2');
    await signIn();
    expect(useApp.getState().bootstrap!.locationDisclosure.currentVersion).toBe('2027-01-v2');
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('ACCEPTED');
    const mockState = JSON.parse((await AsyncStorage.getItem(MOCK_AUTH_STATE_KEY))!);
    expect(mockState.disclosures['u-1'].textVersion).toBe('2027-01-v2');
  });

  it('falls back to the app version only when the bootstrap names none', async () => {
    await AsyncStorage.setItem(MOCK_DISCLOSURE_VERSION_KEY, '');
    await signIn();
    useApp.setState({ bootstrap: { ...useApp.getState().bootstrap!, locationDisclosure: undefined } as never });
    await actions.acceptLocationDisclosure();
    const mockState = JSON.parse((await AsyncStorage.getItem(MOCK_AUTH_STATE_KEY))!);
    expect(mockState.disclosures['u-1'].textVersion).toBe(LOCATION_DISCLOSURE_TEXT_VERSION);
  });

  it('a newer version published meanwhile → 400 → bootstrap re-read, "text updated" notice, next accept works', async () => {
    await signIn();
    await AsyncStorage.setItem(MOCK_DISCLOSURE_VERSION_KEY, '2027-02-v3');
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('TEXT_UPDATED');
    expect(useApp.getState().disclosureTextUpdated).toBe(true);
    expect(useApp.getState().bootstrap!.locationDisclosure.currentVersion).toBe('2027-02-v3');
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('ACCEPTED');
    expect(useApp.getState().disclosureTextUpdated).toBe(false);
  });

  it('after the queued acceptance is sent, ops it blocked are released and synced', async () => {
    await signIn();
    useApp.setState({ online: false });
    await actions.acceptLocationDisclosure();
    useApp.setState({ online: true });
    const blocked = {
      operationId: 'op-blocked', entity: 'attendance', op: 'CREATE', status: 'BLOCKED_BY_POLICY',
      lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'LOCATION_DISCLOSURE' },
    } as unknown as OutboxOperation;
    jest.spyOn(engine, 'listOperations').mockResolvedValue([blocked]);
    const retry = jest.spyOn(engine, 'retry').mockResolvedValue(undefined);
    const sync = jest.spyOn(actions, 'syncNow').mockResolvedValue(null);
    await actions.flushLocationDisclosure();
    expect(retry).toHaveBeenCalledWith('op-blocked');
    expect(sync).toHaveBeenCalled();
  });
});

describe('tenant terminology after signing in again (mobile test P6)', () => {
  it('same user after a session end: the stored terms are applied at sign-in, without waiting for a pull with changes', async () => {
    await signIn();
    mockDb.getAllAsync.mockImplementation((async (sql: string) =>
      sql.includes('FROM terminology') ? [{ key: 'customers', labels: JSON.stringify({ en: 'Outlets' }) }] : []) as never);
    await actions.lockFallbackToLogin(); // session end: terms reset to the defaults, database and cursors kept
    expect(i18n.options.interpolation?.defaultVariables?.customers).toBe('Customers');
    const sync = jest.spyOn(actions, 'syncNow').mockResolvedValue(null); // first pull brings nothing new
    await signIn();
    expect(sync).toHaveBeenCalled();
    expect(i18n.options.interpolation?.defaultVariables?.customers).toBe('Outlets');
    mockDb.getAllAsync.mockImplementation((async () => []) as never);
  });
});
