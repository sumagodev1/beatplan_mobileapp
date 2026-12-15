/**
 * PHASE4_CONTRACT on the composition root (src/core/app.ts) with the mock server: channel denied in session,
 * location disclosure flow (online / offline), authzVersion change on heartbeat refreshes the bootstrap, permission
 * gating of field actions, effective policy and navigation stored offline.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, useApp } from '../core/app';
import { wipeDatabase } from '../core/db/database';
import {
  MOCK_AUTH_STATE_KEY, MOCK_AUTHZ_VERSION_KEY, MOCK_REVOKED_PERMISSIONS_KEY, MOCK_SCENARIO_KEY,
} from '../core/api/mockAuth';
import { attendanceOfflineAllowed, can, needsLocationDisclosure } from '../core/authz';
import { KEYS } from '../core/storage';
import { resolveNavigation } from '../ui/navItems';

const mockDb = {
  execAsync: jest.fn(async () => undefined),
  getFirstAsync: jest.fn(async () => null),
  getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })),
  withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()),
  closeAsync: jest.fn(async () => undefined),
};
jest.mock('../core/db/database', () => ({
  getDb: jest.fn(async () => mockDb),
  wipeDatabase: jest.fn(async () => undefined),
  destroyDatabase: jest.fn(async () => undefined),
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
afterAll(() => actions.dispose());
beforeEach(async () => {
  await AsyncStorage.removeItem(MOCK_AUTH_STATE_KEY);
  await AsyncStorage.removeItem(MOCK_REVOKED_PERMISSIONS_KEY);
  await AsyncStorage.removeItem(MOCK_AUTHZ_VERSION_KEY);
  await AsyncStorage.setItem(MOCK_SCENARIO_KEY, '');
  if (useApp.getState().session === 'signedIn') await actions.logout(true);
  actions.clearAuthNotice();
  useApp.setState({ online: true, devOffline: false, gate: null });
  jest.clearAllMocks();
});

const customer = { name: 'New Outlet', phone: null, category: 'A', address: null, lat: null, lng: null };

describe('bootstrap authorization (stored offline)', () => {
  it('carries permissions, channels, scope, roles, authzVersion, effective policy and navigation; all stored', async () => {
    await signIn();
    const boot = useApp.getState().bootstrap!;
    expect(boot).toMatchObject({ channels: ['MOBILE'], dataScope: 'OWN', authzVersion: 1, roles: [{ key: 'FIELD_EMPLOYEE' }] });
    expect(boot.permissions).toContain('customer.record.create');
    expect(attendanceOfflineAllowed(boot)).toBe(true);
    const stored = JSON.parse((await AsyncStorage.getItem(KEYS.bootstrap))!);
    expect(stored.navigation.tabs.map((t: { key: string }) => t.key)).toEqual(['home', 'beat', 'customers', 'sync']);
    expect(await AsyncStorage.getItem(KEYS.authzVersion)).toBe('1');
    expect(resolveNavigation(stored).source).toBe('server');
  });
});

describe('authzVersion change on heartbeat', () => {
  it('refreshes the bootstrap: a removed permission hides the action and blocks the write', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    expect(can(useApp.getState().bootstrap, 'customers.create')).toBe(true);
    await actions.setMockPermissionRevoked('customer.record.create', true); // mock Org Admin edits the role
    const boot = useApp.getState().bootstrap!;
    expect(boot.authzVersion).toBe(2);
    expect(boot.permissions).not.toContain('customer.record.create');
    expect(can(boot, 'customers.create')).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.authzVersion)).toBe('2');
    await expect(actions.createCustomer(customer)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { capability: 'customers.create' } });
    // Given back → visible again, no new sign-in.
    await actions.setMockPermissionRevoked('customer.record.create', false);
    expect(can(useApp.getState().bootstrap, 'customers.create')).toBe(true);
    expect(useApp.getState().session).toBe('signedIn');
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
    await actions.setMockPermissionRevoked('portal.mobile.access', true); // any authz bump → bootstrap refresh
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(false);
  });

  it('offline accept → queued; field work allowed meanwhile; sent before the next push', async () => {
    await signIn();
    useApp.setState({ online: false });
    await expect(actions.acceptLocationDisclosure()).resolves.toBe('QUEUED');
    expect(useApp.getState()).toMatchObject({ disclosureQueued: true });
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.pendingLocationDisclosure)).toBeTruthy();
    await expect(actions.createCustomer(customer)).resolves.toEqual(expect.any(String));
    // A bootstrap refresh before the flush must not ask again.
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect(useApp.getState().disclosureQueued).toBe(false);
    expect(await AsyncStorage.getItem(KEYS.pendingLocationDisclosure)).toBeNull();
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
    await expect(actions.passwordLogin('admin@demo.local', 'Demo@1234')).rejects.toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' });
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
