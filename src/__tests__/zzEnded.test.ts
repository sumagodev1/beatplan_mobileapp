/**
 * Phase 11 (owner's phone, 2026-12-29: signed out on the phone, open on the server): every way a session ends on the
 * phone reaches the server — also offline, also when the app is closed right after, also from the lock screen — and
 * the kept refresh token does nothing else. LIVE HTTP client against a fake fetch.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { KEYS } from '../core/storage';

type Reply = { status: number; body: unknown } | 'NO_NETWORK';
const ok = (data: unknown): Reply => ({ status: 200, body: { success: true, data, meta: { requestId: 'r' } } });
const err = (status: number, code: string, details?: unknown): Reply => ({ status, body: { success: false, error: { code, message: code, details, retryable: false }, meta: { requestId: 'r' } } });
const mockRoutes = new Map<string, (body: { refreshToken?: string }) => Reply>();
const mockCalls: { p: string; body: { refreshToken?: string } }[] = [];
const fetchMock = jest.fn(async (url: string, init?: { body?: string }) => {
  const p = url.replace('http://localhost/api/v1', '').split('?')[0]!;
  const body = init?.body ? JSON.parse(init.body) : {};
  mockCalls.push({ p, body });
  const r = mockRoutes.get(p)?.(body) ?? ok({});
  if (r === 'NO_NETWORK') throw new Error('Network request failed');
  return { status: r.status, json: async () => r.body } as unknown as Response;
});
(globalThis as { fetch: unknown }).fetch = fetchMock;
const mockDb = {
  execAsync: jest.fn(async () => undefined), getFirstAsync: jest.fn(async () => null), getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async () => ({ changes: 0, lastInsertRowId: 0 })), withTransactionAsync: jest.fn(async (fn: () => Promise<void>) => fn()), closeAsync: jest.fn(async () => undefined),
};
jest.mock('../core/db/database', () => ({ getDb: jest.fn(async () => mockDb), wipeDatabase: jest.fn(async () => undefined), destroyDatabase: jest.fn(async () => undefined) }));
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}`, getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { actions, api, useApp } = require('../core/app') as typeof import('../core/app');
jest.setTimeout(20_000);
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const POLICY = { platform: 'android', latestBuild: 5, minimumSupportedBuild: 1, blockedBuilds: [], latestVersionName: '1.0.0', storeUrl: '', maintenanceMode: false, configurationVersion: 1 };
const BOOT = {
  user: { id: 'u-1', name: 'A', mobile: '9876543210', employeeCode: 'E1' }, tenant: { id: 't-1', name: 'Demo', code: 'DEMO', branding: { primaryColor: '#000' } },
  permissions: [], policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 }, workflows: { visit: { states: [], transitions: [] } },
};
async function signedIn(refresh: string) {
  mockSecure.set(KEYS.accessToken, `access-${refresh}`);
  mockSecure.set(KEYS.refreshToken, refresh);
  await AsyncStorage.setItem(KEYS.bootstrap, JSON.stringify(BOOT));
  await AsyncStorage.setItem(KEYS.orgCode, 'DEMO');
  useApp.setState({ session: 'signedIn', orgCode: 'DEMO', bootstrap: BOOT as never, authNotice: null, gate: null, online: true });
}
const told = () => mockCalls.filter((c) => c.p === '/auth/logout').map((c) => c.body.refreshToken);
const kept = () => [...mockSecure].filter(([k, v]) => k !== KEYS.refreshToken && k !== KEYS.accessToken && v.includes('refresh-')).length;
const restart = async () => { actions.dispose(); useApp.setState({ session: 'unknown', online: true } as never); await actions.start(); await settle(); };

beforeEach(async () => {
  mockRoutes.clear();
  mockRoutes.set('/mobile/devices/heartbeat', () => ok({ status: 'ACTIVE', wipe: false, configurationVersion: 1, serverTime: new Date().toISOString() }));
  mockRoutes.set('/auth/logout', () => ok({ loggedOut: true }));
  mockRoutes.set('/app-config', () => ok(POLICY));
  mockSecure.clear();
  await AsyncStorage.clear();
  await restart();
  mockCalls.length = 0;
});
afterAll(() => actions.dispose());


it('G1 app killed during the sign-in (tokens, no profile): the session it drops at the start is told', async () => {
  mockSecure.set(KEYS.accessToken, 'a'); mockSecure.set(KEYS.refreshToken, 'refresh-1');
  await restart();
  expect(useApp.getState().session).toBe('signedOut');
  expect(mockSecure.has(KEYS.refreshToken)).toBe(false);
  expect(told()).toEqual(['refresh-1']);
});
it('G2 sign-in not finished (network), signed in again: the first session is told', async () => {
  let n = 0;
  mockRoutes.set('/auth/password/login', () => ok({ accessToken: 'a', refreshToken: `refresh-${++n}` }));
  mockRoutes.set('/auth/login/password', () => ok({ accessToken: 'a', refreshToken: `refresh-${++n}` }));
  mockRoutes.set('/mobile/devices/register', () => 'NO_NETWORK');
  useApp.setState({ session: 'signedOut', orgCode: 'DEMO', online: true });
  await actions.passwordLogin('9876543210', 'x').catch(() => undefined);
  await actions.passwordLogin('9876543210', 'x').catch(() => undefined);
  await settle();
  expect(mockCalls.map((c) => c.p)).toContain('/mobile/devices/register');
  expect(mockSecure.get(KEYS.refreshToken)).toBe('refresh-2');
  expect(told()).toEqual(['refresh-1']);
});
