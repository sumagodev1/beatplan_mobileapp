/**
 * Phase 4 end-of-phase gaps (test-engineer) on the composition root with the mock server: every field action is
 * gated by its capability (defense in depth behind the hidden buttons), the permission check comes before the
 * location disclosure, a refused action writes nothing to the outbox, and a permission change reaches the
 * navigation / screen gates through the heartbeat (authzVersion) without a new sign-in.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { emptyCustomer } from '../core/customers/record';
import { actions, useApp } from '../core/app';
import {
  MOCK_AUTH_STATE_KEY, MOCK_AUTHZ_VERSION_KEY, MOCK_REVOKED_PERMISSIONS_KEY, MOCK_SCENARIO_KEY,
} from '../core/api/mockAuth';
import { can, needsLocationDisclosure } from '../core/authz';
import { resolveNavigation } from '../ui/navItems';
import { stopApp } from '../testing/stopApp';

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
afterAll(stopApp);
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

const customer = { ...emptyCustomer('x'), name: 'New Outlet', category: 'A' };
/** Lets the background sync / heartbeat started by sign-in finish, then counts local transactions. */
async function settledTx() {
  await actions.syncNow(true);
  for (let i = 0; i < 5; i++) await flush();
  return mockDb.withTransactionAsync.mock.calls.length + mockDb.runAsync.mock.calls.length;
}

describe('field actions are gated by their capability (assertFieldAction)', () => {
  it('attendance.mark revoked → check-in / check-out refused with the capability; nothing reaches the outbox', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    await actions.setMockPermissionRevoked('att.record.mark', true);
    const before = await settledTx();
    await expect(actions.attendanceCheckIn(null)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { capability: 'attendance.mark' } });
    await expect(actions.attendanceCheckOut(null)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { capability: 'attendance.mark' } });
    expect(mockDb.withTransactionAsync.mock.calls.length + mockDb.runAsync.mock.calls.length).toBe(before);
  });

  it('visit.record.create revoked → check-in, complete and missed are refused (visit.execute)', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    await actions.setMockPermissionRevoked('visit.record.create', true);
    const before = await settledTx();
    for (const run of [
      () => actions.checkInVisit('v-1', null),
      () => actions.completeVisit('v-1', 'ORDER', null),
      () => actions.markVisitMissed('v-1', 'SHOP_CLOSED', null),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'FORBIDDEN', details: { capability: 'visit.execute' } });
    }
    expect(mockDb.withTransactionAsync.mock.calls.length + mockDb.runAsync.mock.calls.length).toBe(before);
    // the screen gates follow: no Today tab, no visit capability
    const boot = useApp.getState().bootstrap!;
    expect(can(boot, 'visit.execute')).toBe(false);
  });

  it('the permission is checked before the disclosure (no permission + no disclosure → capability, not LOCATION_DISCLOSURE)', async () => {
    await signIn();
    expect(needsLocationDisclosure(useApp.getState().bootstrap)).toBe(true);
    await actions.setMockPermissionRevoked('customer.field.create', true);
    await expect(actions.createCustomer(customer)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { capability: 'customers.create' } });
    await expect(actions.attendanceCheckIn(null)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { reason: 'LOCATION_DISCLOSURE' } });
  });

  it('either key of the any-of set is enough: customer.record.create alone still allows adding an outlet', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ bootstrap: { ...useApp.getState().bootstrap!, permissions: ['portal.mobile.access', 'customer.record.create'] } });
    await expect(actions.createCustomer(customer)).resolves.toEqual(expect.any(String));
  });

  it('a pre-Phase-4 bootstrap (no authzVersion) hides nothing: the server stays the judge', async () => {
    await signIn();
    await actions.acceptLocationDisclosure();
    useApp.setState({ bootstrap: { ...useApp.getState().bootstrap!, permissions: ['legacy.key'], authzVersion: undefined } as never });
    await expect(actions.createCustomer(customer)).resolves.toEqual(expect.any(String));
  });
});

describe('permission change reaches navigation without a new sign-in (heartbeat → bootstrap)', () => {
  it('visit keys removed → Today tab gone; given back → Today tab back; session kept', async () => {
    await signIn();
    expect(resolveNavigation(useApp.getState().bootstrap).tabs.map((t) => t.key)).toContain('beat');
    await actions.setMockPermissionRevoked('visit.record.create', true);
    await actions.setMockPermissionRevoked('visit.unplanned.create', true);
    const without = resolveNavigation(useApp.getState().bootstrap);
    expect(without.tabs.map((t) => t.key)).not.toContain('beat');
    // Outlets still open through customer.field.create (§11 any-of)
    expect(without.tabs.map((t) => t.key)).toContain('customers');
    await actions.setMockPermissionRevoked('visit.record.create', false);
    expect(resolveNavigation(useApp.getState().bootstrap).tabs.map((t) => t.key)).toContain('beat');
    expect(useApp.getState().session).toBe('signedIn');
  });
});
