/**
 * Phase 3 in the composition root (src/core/app.ts) with the mock server: discover branding + country,
 * bootstrap modules, a module switched off while signed in (tenant config version → bootstrap refresh → notice),
 * and a pull answered 403 MODULE_NOT_ENABLED (module hidden, no session end).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, useApp } from '../core/app';
import { MOCK_AUTH_STATE_KEY, MOCK_DISABLED_MODULES_KEY, MOCK_SCENARIO_KEY, MOCK_SUBSCRIPTION_INACTIVE_KEY, MOCK_TENANT_CONFIG_KEY } from '../core/api/mockAuth';
import { showsSubscriptionInactive } from '../core/modules';
import { activeBranding } from '../ui/branding';
import { getDialCode, formatMobile } from '../config/phone';
import { KEYS } from '../core/storage';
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

async function signIn() {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
}

beforeAll(async () => {
  await actions.start();
});
afterAll(stopApp);
beforeEach(async () => {
  await AsyncStorage.multiRemove([MOCK_AUTH_STATE_KEY, MOCK_DISABLED_MODULES_KEY, MOCK_TENANT_CONFIG_KEY, MOCK_SUBSCRIPTION_INACTIVE_KEY]);
  await AsyncStorage.setItem(MOCK_SCENARIO_KEY, '');
  if (useApp.getState().session === 'signedIn') await actions.logout(true);
  actions.clearAuthNotice();
  useApp.setState({ online: true, devOffline: false, gate: null, moduleNotice: null });
});

describe('discover branding (sign-in screens)', () => {
  it('stores branding and country, and the country drives the dial code', async () => {
    const res = await actions.discover('demo');
    expect(res.branding).toMatchObject({ primaryColor: '#0F5C57' });
    const s = useApp.getState();
    expect(s.discoverBranding).toEqual(res.branding);
    expect(s.country).toBe('IN');
    expect(getDialCode()).toBe('+91');
    expect(formatMobile('9876543210')).toBe('+91 9876543210');
    expect(await AsyncStorage.getItem(KEYS.country)).toBe('IN');
    expect(JSON.parse((await AsyncStorage.getItem(KEYS.discoverBranding)) ?? 'null')).toEqual(res.branding);
  });
});

describe('bootstrap modules', () => {
  it('sign-in stores modules, branding and the tenant config version', async () => {
    await signIn();
    const boot = useApp.getState().bootstrap!;
    expect(boot.modules).toEqual(expect.arrayContaining(['visits', 'attendance', 'customers']));
    expect(boot.tenant.branding).toMatchObject({ primaryColor: '#0F5C57' });
    expect(await AsyncStorage.getItem(KEYS.tenantConfigVersion)).toBe(String(boot.tenant.configVersion));
  });

  it('module switched off by the organization → bootstrap refresh hides it and shows a notice; back on → shown again', async () => {
    await signIn();
    await actions.setMockModuleEnabled('customers', false);
    let s = useApp.getState();
    expect(s.session).toBe('signedIn');
    expect(s.bootstrap!.modules).not.toContain('customers');
    expect(s.moduleNotice).toEqual({ keys: ['customers'] });
    actions.dismissModuleNotice();
    await actions.setMockModuleEnabled('customers', true);
    s = useApp.getState();
    expect(s.bootstrap!.modules).toContain('customers');
    expect(s.moduleNotice).toBeNull();
  });

  it('pull 403 MODULE_NOT_ENABLED → module hidden + notice, session kept', async () => {
    await signIn();
    // The server switched attendance off but the phone has not refreshed its bootstrap yet.
    await AsyncStorage.setItem(MOCK_DISABLED_MODULES_KEY, JSON.stringify(['attendance']));
    const report = await actions.syncNow(true);
    // PHASE9 §10.3: `leave` belongs to the attendance module too.
    // PHASE10 §11.2: `entity_records` needs dynamic_entities, which the demo organization does not have.
    expect(report?.skippedDatasets).toEqual(['attendance', 'leave', 'entity_records']);
    await new Promise((r) => setTimeout(r, 0));
    const s = useApp.getState();
    expect(s.session).toBe('signedIn');
    expect(s.authNotice).toBeNull();
    expect(s.bootstrap!.modules).not.toContain('attendance');
    expect(s.moduleNotice).toEqual({ keys: ['attendance'] });
  });
});

describe('subscription not active (decision (a))', () => {
  it('heartbeat → bootstrap refresh: modules [], subscriptionActive false, Home state, no per-module notice, session kept', async () => {
    await signIn();
    expect(useApp.getState().bootstrap!.tenant.subscriptionActive).toBe(true);
    await actions.setMockSubscriptionActive(false);
    let s = useApp.getState();
    expect(s.session).toBe('signedIn');
    expect(s.bootstrap!.modules).toEqual([]);
    expect(s.bootstrap!.tenant.subscriptionActive).toBe(false);
    expect(showsSubscriptionInactive(s.bootstrap)).toBe(true);
    expect(s.moduleNotice).toBeNull();
    // Datasets of modules are not pulled while inactive; the run does not fail.
    const report = await actions.syncNow(true);
    expect(report?.error).toBeUndefined();
    await actions.setMockSubscriptionActive(true);
    s = useApp.getState();
    expect(s.bootstrap!.tenant.subscriptionActive).toBe(true);
    expect(s.bootstrap!.modules).toContain('visits');
    expect(showsSubscriptionInactive(s.bootstrap)).toBe(false);
  });

  it('server inactive before the phone knows: a pull 403 SUBSCRIPTION_EXPIRED marks it inactive locally and forces a bootstrap refresh', async () => {
    await signIn();
    await AsyncStorage.setItem(MOCK_SUBSCRIPTION_INACTIVE_KEY, '1'); // no config bump: the phone's bootstrap is stale
    const report = await actions.syncNow(true);
    expect(report?.error).toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
    const s = useApp.getState();
    expect(s.session).toBe('signedIn');
    expect(s.bootstrap!.tenant.subscriptionActive).toBe(false);
    expect(s.bootstrap!.modules).toEqual([]);
    expect(await AsyncStorage.getItem(KEYS.tenantConfigVersion)).toBeNull();
  });

  it('the modules-off notice stays until dismissed and collects later modules', async () => {
    await signIn();
    await actions.setMockModuleEnabled('customers', false);
    await actions.setMockModuleEnabled('attendance', false);
    expect(useApp.getState().moduleNotice).toEqual({ keys: ['customers', 'attendance'] });
    actions.dismissModuleNotice();
    expect(useApp.getState().moduleNotice).toBeNull();
  });
});

describe('branding source (M-L4)', () => {
  it('discover branding before sign-in; cleared at sign-in (bootstrap only); seeded from the bootstrap at sign-out', async () => {
    await actions.discover('DEMO');
    expect(useApp.getState().discoverBranding).not.toBeNull();
    expect(activeBranding(useApp.getState())).toEqual(useApp.getState().discoverBranding);
    await actions.passwordLogin('9876543210', 'Demo@1234');
    let s = useApp.getState();
    expect(s.discoverBranding).toBeNull();
    expect(await AsyncStorage.getItem(KEYS.discoverBranding)).toBeNull();
    expect(activeBranding(s)).toEqual(s.bootstrap!.tenant.branding);
    const branding = s.bootstrap!.tenant.branding;
    await actions.logout(true);
    s = useApp.getState();
    expect(s.bootstrap).toBeNull();
    expect(s.discoverBranding).toEqual(branding);
    expect(activeBranding(s)).toEqual(branding);
    await new Promise((r) => setTimeout(r, 0));
    expect(JSON.parse((await AsyncStorage.getItem(KEYS.discoverBranding)) ?? 'null')).toEqual(branding);
  });
});
