/**
 * Composition root (src/core/app.ts) in LIVE mode: real HTTP client + API interceptor against a fake fetch.
 * Covers the path the mock-mode tests cannot reach: an expired access token (401) whose refresh fails with an
 * account / tenant / device state. Exactly one sign-out must happen and the user must see the real reason
 * (PHASE2_CONTRACT §5 state screens), and DEVICE_REVOKED+wipe must wipe even when it arrives on /auth/refresh.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { KEYS } from '../core/storage';

type Reply = { status: number; body: unknown };
const ok = (data: unknown): Reply => ({ status: 200, body: { success: true, data, meta: { requestId: 'r' } } });
const err = (status: number, code: string, details?: unknown): Reply => ({
  status,
  body: { success: false, error: { code, message: code, details, retryable: false }, meta: { requestId: 'r' } },
});

const mockRoutes = new Map<string, Reply>();
const mockCalls: string[] = [];
const fetchMock = jest.fn(async (url: string) => {
  const p = url.replace('http://localhost/api/v1', '').split('?')[0]!;
  mockCalls.push(p);
  const r = mockRoutes.get(p) ?? ok({});
  return { status: r.status, json: async () => r.body } as unknown as Response;
});
(globalThis as { fetch: unknown }).fetch = fetchMock;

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
  getBiometricCapability: jest.fn(async () => ({ available: false, kind: 'none' })),
  authenticateBiometric: jest.fn(async () => 'success'),
}));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'live', platform: 'android', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../core/location', () => ({ locationPermission: jest.fn(async () => 'granted') }));

// Imported after fetch is installed (the HTTP client captures fetch when app.ts loads).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { actions, api, useApp } = require('../core/app') as typeof import('../core/app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { native } = require('../core/native/registry') as typeof import('../core/native/registry');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const database = require('../core/db/database') as { destroyDatabase: jest.Mock; wipeDatabase: jest.Mock };

jest.setTimeout(20_000);
const settle = () => new Promise((r) => setTimeout(r, 50));

const BOOT = {
  user: { id: 'u-1', name: 'A', mobile: '9876543210', employeeCode: 'E1' },
  tenant: { id: 't-1', name: 'Demo', code: 'DEMO', branding: { primaryColor: '#000' } },
  permissions: [],
  policies: { allowOfflineAttendance: true, visitRadiusMeters: 200 },
  workflows: { visit: { states: [], transitions: [] } },
};

async function signedIn() {
  mockSecure.set(KEYS.accessToken, 'old-access');
  mockSecure.set(KEYS.refreshToken, 'old-refresh');
  await AsyncStorage.setItem(KEYS.bootstrap, JSON.stringify(BOOT));
  await AsyncStorage.setItem(KEYS.orgCode, 'DEMO');
  useApp.setState({ session: 'signedIn', orgCode: 'DEMO', bootstrap: BOOT as never, authNotice: null, gate: null, online: true });
}

beforeAll(async () => {
  mockRoutes.set('/mobile/devices/heartbeat', ok({ status: 'ACTIVE', wipe: false, configurationVersion: 1, serverTime: new Date().toISOString() }));
  await signedIn();
  await actions.start();
  await settle();
});
afterAll(() => actions.dispose());
beforeEach(async () => {
  mockRoutes.delete('/auth/me');
  mockRoutes.delete('/auth/refresh');
  mockCalls.length = 0;
  jest.clearAllMocks();
  await signedIn();
});

describe('expired access token + failing refresh (live HTTP client)', () => {
  it('refresh OK → the call is retried with the new token (single refresh)', async () => {
    let n = 0;
    mockRoutes.set('/auth/refresh', ok({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 900 }));
    fetchMock.mockImplementationOnce(async (url: string) => {
      n++;
      mockCalls.push(url);
      return { status: 401, json: async () => err(401, 'UNAUTHENTICATED').body } as unknown as Response;
    });
    mockRoutes.set('/auth/me', ok({ user: {}, tenant: {}, channels: ['MOBILE'], roles: [] }));
    await expect(api.me()).resolves.toMatchObject({ channels: ['MOBILE'] });
    expect(n).toBe(1);
    expect(mockSecure.get(KEYS.refreshToken)).toBe('new-refresh');
    expect(useApp.getState().session).toBe('signedIn');
  });

  it('refresh says UNAUTHENTICATED (revoked / reused) → one sign-out with SESSION_EXPIRED', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(401, 'UNAUTHENTICATED'));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().authNotice).toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(mockSecure.has(KEYS.refreshToken)).toBe(false);
  });

  /**
   * BUG (reported): app.ts — the interceptor (onApiError) ends the session with ACCOUNT_INACTIVE, but the HTTP
   * client's refresh callback swallows the error and returns null, so http.ts then calls onBlocked('UNAUTHENTICATED')
   * while the session is still 'signedIn' → a second endSession({code:'SESSION_EXPIRED'}) overwrites the notice.
   */
  it.each([
    ['ACCOUNT_INACTIVE', { status: 'SUSPENDED' }],
    ['TENANT_SUSPENDED', { status: 'EXPIRED' }],
  ])('refresh fails with %s → signed out with THAT state notice (not SESSION_EXPIRED)', async (code, details) => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(403, code, details));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().authNotice).toMatchObject({ code, details });
  });

  /** PHASE5_CONTRACT §11: an administrator deactivated the user → 401 ACCOUNT_INACTIVE on the next call. */
  it('401 ACCOUNT_INACTIVE mid-session → one sign-out with the "deactivated" notice, no refresh, unsynced work kept', async () => {
    mockRoutes.set('/auth/me', err(401, 'ACCOUNT_INACTIVE', { status: 'INACTIVE' }));
    await api.me().catch(() => undefined);
    await settle();
    const s = useApp.getState();
    expect(s.session).toBe('signedOut');
    expect(s.authNotice).toMatchObject({ code: 'ACCOUNT_INACTIVE', details: { deactivated: true } });
    expect(mockCalls).not.toContain('/auth/refresh');
    // Not a wipe: the database stays (unsynced work is kept, encrypted, for the next sign-in).
    expect(database.destroyDatabase).not.toHaveBeenCalled();
    expect(database.wipeDatabase).not.toHaveBeenCalled();
  });

  it('expired token whose refresh answers 401 ACCOUNT_INACTIVE → the "deactivated" notice, not SESSION_EXPIRED', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(401, 'ACCOUNT_INACTIVE', { status: 'INACTIVE' }));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().authNotice).toMatchObject({ code: 'ACCOUNT_INACTIVE', details: { status: 'INACTIVE', deactivated: true } });
  });

  it('403 ACCOUNT_INACTIVE status SUSPENDED keeps the plain "not active" notice (not "deactivated")', async () => {
    mockRoutes.set('/auth/me', err(403, 'ACCOUNT_INACTIVE', { status: 'SUSPENDED' }));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().authNotice).toMatchObject({ code: 'ACCOUNT_INACTIVE', details: { status: 'SUSPENDED' } });
    expect(useApp.getState().authNotice?.details?.deactivated).toBeUndefined();
  });

  /** Same race for CHANNEL_NOT_ALLOWED (role changed to WEB-only): the contract's state screen is "channel not allowed". */
  it('refresh fails with CHANNEL_NOT_ALLOWED → signed out with the channel notice', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(403, 'CHANNEL_NOT_ALLOWED', { allowed: ['WEB'] }));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().authNotice).toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' });
  });

  it('simulator C1: CHANNEL_NOT_ALLOWED on one action (bulk approval) refuses that action only; the session stays', async () => {
    mockRoutes.set('/approvals/bulk', err(403, 'CHANNEL_NOT_ALLOWED', { allowed: ['WEB'] }));
    await expect(api.approvalsBulk({ decision: 'APPROVE', items: [] } as never, 'k-1')).rejects.toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' });
    await settle();
    expect(useApp.getState().session).toBe('signedIn');
    expect(useApp.getState().authNotice).toBeNull();
    expect(mockSecure.has(KEYS.accessToken)).toBe(true);
    mockRoutes.delete('/approvals/bulk');
  });

  it('simulator C1: CHANNEL_NOT_ALLOWED from the bootstrap (session level) still ends the session', async () => {
    mockRoutes.set('/mobile/bootstrap', err(403, 'CHANNEL_NOT_ALLOWED', { allowed: ['WEB'] }));
    await api.bootstrap().catch(() => undefined);
    await settle();
    mockRoutes.delete('/mobile/bootstrap');
    expect(useApp.getState().session).toBe('signedOut');
    expect(useApp.getState().authNotice).toMatchObject({ code: 'CHANNEL_NOT_ALLOWED' });
  });

  it('refresh fails with DEVICE_REVOKED wipe:true → DB destroyed, org forgotten, DEVICE_REVOKED notice wins', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(403, 'DEVICE_REVOKED', { wipe: true }));
    await api.me().catch(() => undefined);
    await settle();
    expect(database.destroyDatabase).toHaveBeenCalledTimes(1);
    const s = useApp.getState();
    expect(s.session).toBe('signedOut');
    expect(s.orgCode).toBeNull();
    expect(s.authNotice).toEqual({ code: 'DEVICE_REVOKED', details: { wipe: true } });
    expect(mockSecure.has(KEYS.accessToken)).toBe(false);
    expect(mockSecure.has(KEYS.refreshToken)).toBe(false);
  });

  it.each([
    ['session expired (UNAUTHENTICATED)', err(401, 'UNAUTHENTICATED'), 'SESSION_EXPIRED'],
    ['device revoked without wipe', err(403, 'DEVICE_REVOKED', { wipe: false }), 'DEVICE_REVOKED'],
    ['device revoked with wipe', err(403, 'DEVICE_REVOKED', { wipe: true }), 'DEVICE_REVOKED'],
  ])('review H4: %s stops background tracking (OS service off, no samples recorded)', async (_n, refresh, code) => {
    const bg = native().background;
    await bg.start({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: 't', notificationBody: 'b' });
    expect((await bg.status()).running).toBe(true);
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', refresh);
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().authNotice).toMatchObject({ code });
    expect((await bg.status()).running).toBe(false);
    expect(useApp.getState().tracker.running).toBe(false);
  });

  it('simulator H2: after a revoke the OS tracking stays stopped across an app restart (signed-out start stops it again)', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(403, 'DEVICE_REVOKED', { wipe: true }));
    await api.me().catch(() => undefined);
    await settle();
    const bg = native().background;
    // The OS relaunches the task after the "restart" (e.g. iOS significant-change relaunch) …
    await bg.start({ mode: 'PERIODIC', intervalSec: 600, distanceFilterM: 50, accuracy: 'BALANCED', notificationTitle: 't', notificationBody: 'b' });
    actions.dispose();
    await actions.start();
    await settle();
    expect(useApp.getState().session).toBe('signedOut');
    expect((await bg.status()).running).toBe(false); // … and the signed-out start stops it again
  });

  it('two calls failing with 401 at the same time share ONE refresh request', async () => {
    mockRoutes.set('/auth/me', err(401, 'UNAUTHENTICATED'));
    mockRoutes.set('/auth/refresh', err(401, 'UNAUTHENTICATED'));
    await Promise.all([api.me().catch(() => undefined), api.bootstrap().catch(() => undefined)]);
    await settle();
    expect(mockCalls.filter((c) => c === '/auth/refresh')).toHaveLength(1);
  });
});

describe('server gates during a session (live HTTP client)', () => {
  it('FORCE_UPDATE_REQUIRED from any call opens the force-update gate and keeps local data', async () => {
    mockRoutes.set('/auth/me', err(426, 'FORCE_UPDATE_REQUIRED', { minimumSupportedBuild: 9 }));
    await expect(api.me()).rejects.toMatchObject({ code: 'FORCE_UPDATE_REQUIRED' });
    expect(useApp.getState().gate).toMatchObject({ kind: 'FORCE_UPDATE' });
    expect(useApp.getState().session).toBe('signedIn');
    expect(database.destroyDatabase).not.toHaveBeenCalled();
    expect(database.wipeDatabase).not.toHaveBeenCalled();
  });

  it('simulator M3: a 426 keeps the server\'s store address and reason (BLOCKED_BUILD), nothing hard-coded', async () => {
    mockRoutes.set('/auth/me', err(426, 'FORCE_UPDATE_REQUIRED', { reason: 'BLOCKED_BUILD', storeUrl: 'https://store.example.invalid/x', latestVersionName: '1.4.0', minimumSupportedBuild: 2 }));
    await expect(api.me()).rejects.toMatchObject({ code: 'FORCE_UPDATE_REQUIRED' });
    expect(useApp.getState().gate).toEqual({ kind: 'FORCE_UPDATE', reason: 'BLOCKED_BUILD', storeUrl: 'https://store.example.invalid/x', latestVersionName: '1.4.0' });
  });

  it('MAINTENANCE_BLOCKED opens the maintenance gate', async () => {
    mockRoutes.set('/auth/me', err(503, 'MAINTENANCE_BLOCKED', { message: { en: 'Back soon' } }));
    await expect(api.me()).rejects.toMatchObject({ code: 'MAINTENANCE_BLOCKED' });
    // sim run 2 L4: the admin's text is on the first maintenance screen (it was only after "Try again")
    expect(useApp.getState().gate).toEqual({ kind: 'MAINTENANCE', message: { en: 'Back soon' } });
    mockRoutes.set('/auth/me', err(503, 'MAINTENANCE_BLOCKED', { message: 'Upgrade until 6 pm' }));
    await api.me().catch(() => undefined);
    expect(useApp.getState().gate).toEqual({ kind: 'MAINTENANCE', message: { en: 'Upgrade until 6 pm' } });
    mockRoutes.set('/auth/me', err(503, 'MAINTENANCE_BLOCKED', { message: null }));
    await api.me().catch(() => undefined);
    expect(useApp.getState().gate).toEqual({ kind: 'MAINTENANCE', message: { en: 'Upgrade until 6 pm' } }); // kept
  });

  it('TENANT_SUSPENDED with status ARCHIVED keeps the session (read-only organization)', async () => {
    mockRoutes.set('/auth/me', err(403, 'TENANT_SUSPENDED', { status: 'ARCHIVED' }));
    await api.me().catch(() => undefined);
    await settle();
    expect(useApp.getState().session).toBe('signedIn');
    expect(useApp.getState().authNotice).toBeNull();
  });
});
