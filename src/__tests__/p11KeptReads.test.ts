/**
 * Phase 11 (contract §10, coordinator's decision 2026-12-30): kept copies of answers go at every end of a session, also
 * when it expired or the person signs in again from the lock screen. Unsent work, drafts and positions stay. A removal
 * that fails never blocks the end; it is done before the next sign-in. Real migrations (node:sqlite), mock server.
 */
import { actions, api, repos, useApp } from '../core/app';
import { getDb } from '../core/db/database';
import { sessionVault } from '../core/db/sessionVault';
import { KEYS, kv } from '../core/storage';
import { TARGETS_CACHE_KEY } from '../core/targets';
import { trackingStore } from '../core/tracking/sink';
import { queueAs, queuedEntry } from '../testing/queued';
import { FakeSQLiteDatabase } from '../testing/nodeSqlite';
import { stopApp } from '../testing/stopApp';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockSecure.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockSecure.delete(k)),
}));
jest.mock('@react-native-community/netinfo', () => ({ fetch: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addEventListener: jest.fn(() => () => undefined) }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-crypto', () => ({ randomUUID: () => require('crypto').randomUUID(), getRandomBytesAsync: async () => new Uint8Array(32).fill(3) }));
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: false, kind: null })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.setTimeout(60_000);

const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const keys = async () => (await (await getDb()).getAllAsync<{ key: string }>('SELECT key FROM session_vault')).map((r) => r.key);
const copies = async () => (await keys()).filter((k) => k.startsWith('field.read.v1:') || k === TARGETS_CACHE_KEY);
const outbox = async () => (await (await getDb()).getAllAsync<{ operation_id: string }>('SELECT operation_id FROM outbox ORDER BY operation_id')).map((r) => r.operation_id);
async function signIn() {
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await settle();
}
const T = '2026-12-30T05:00:00.000Z';
/** One of each: a copy, a family of copies, my targets — and what only this phone has. */
async function fill() {
  await actions.entities();
  await actions.myLeave();
  await sessionVault.setJSON('field.read.v1:layerMap:7:all:2026-12-30:customers', { data: {}, fetchedAt: 1 });
  await sessionVault.setJSON(TARGETS_CACHE_KEY, { MONTH: { fetchedAt: 1 } });
  expect((await copies()).length).toBeGreaterThanOrEqual(4);
  useApp.setState({ online: false });
  await actions.saveExpenseDraft(null, { periodFrom: '2026-12-30', periodTo: '2026-12-30', items: [] });
  await actions.saveDraft('form:x:new', { note: 'typed' }, []);
  await trackingStore().append([{ t: T, lat: 19.9, lng: 73.7, acc: 9, speed: null, heading: null, isMock: false, battery: 80, provider: 'expo' }]);
  await queueAs(KEYS.pendingProfileConfirm, { idempotencyKey: 'k1' });
  const user = useApp.getState().bootstrap!.user.id;
  const ops = await outbox();
  expect(ops.length).toBeGreaterThan(0);
  return async () => {
    expect(await outbox()).toEqual(ops);
    expect((await repos.fieldRecords.list('expense_claim')).length).toBeGreaterThan(0);
    expect((await actions.loadDraft('form:x:new'))?.values).toEqual({ note: 'typed' });
    expect((await trackingStore().since('2000-01-01T00:00:00.000Z', 10)).map((s) => s.t)).toContain(T);
    expect(await queuedEntry(KEYS.pendingProfileConfirm)).toMatchObject({ idempotencyKey: 'k1', userId: user });
  };
}
/** The storage refuses the removal of the copies (locked, busy). */
function refuseRemoval(how: () => Promise<never>) {
  const run = FakeSQLiteDatabase.prototype.runAsync;
  return jest.spyOn(FakeSQLiteDatabase.prototype, 'runAsync').mockImplementation(function (this: FakeSQLiteDatabase, ...a: Parameters<typeof run>) {
    return /DELETE FROM session_vault WHERE substr/.test(a[0]) ? how() : run.apply(this, a);
  } as typeof run);
}

beforeAll(() => actions.start());
afterAll(stopApp);
beforeEach(async () => {
  jest.restoreAllMocks();
  useApp.setState({ online: true });
  if (useApp.getState().session !== 'signedIn') await signIn();
});

const lockAgain = async () => {
  useApp.setState({ online: true });
  expect(await actions.lockFallbackToLogin()).toBe('SIGNED_OUT');
};
it.each([
  ['"sign in again" from the lock screen', lockAgain],
  ['device revoked without a wipe', () => actions.handleDeviceRevoked(false)],
] as const)('%s: the copies go, everything only this phone has stays', async (_n, end) => {
  const kept = await fill();
  await end();
  expect(useApp.getState().session).toBe('signedOut');
  expect(await copies()).toEqual([]);
  expect(await kv.getItem(KEYS.readsToForget)).toBeNull();
  await kept();
});

it('sign-out ("Log out anyway"): no copy stays either', async () => {
  await fill();
  await actions.logout(true);
  expect(await copies()).toEqual([]);
});

it.each([
  ['fails', () => Promise.reject(new Error('database is locked'))],
  ['never answers', () => new Promise<never>(() => undefined)],
] as const)('the removal %s: the session ends all the same; the next start removes them before anyone signs in', async (_n, how) => {
  const kept = await fill();
  const spy = refuseRemoval(how);
  const t = Date.now();
  await lockAgain();
  expect(useApp.getState().session).toBe('signedOut');
  expect(Date.now() - t).toBeLessThan(6000);
  expect(mockSecure.has(KEYS.accessToken)).toBe(false);
  expect((await copies()).length).toBeGreaterThan(0);
  expect(await kv.getItem(KEYS.readsToForget)).toBe('1');
  spy.mockRestore();
  actions.dispose();
  await actions.start();
  expect(useApp.getState().session).toBe('signedOut');
  expect(await copies()).toEqual([]);
  expect(await kv.getItem(KEYS.readsToForget)).toBeNull();
  await kept();
});

it('…and a sign-in without a restart removes them first', async () => {
  await fill();
  const spy = refuseRemoval(() => Promise.reject(new Error('database is locked')));
  await lockAgain();
  spy.mockRestore();
  let atProfile: string[] | null = null;
  const orig = api.bootstrap;
  jest.spyOn(api, 'bootstrap').mockImplementation(async (...a: Parameters<typeof orig>) => {
    atProfile ??= await copies();
    return orig(...a);
  });
  await signIn();
  expect(atProfile).toEqual([]);
});

it('an answer still being written while the session ends does not stay', async () => {
  const set = sessionVault.setJSON;
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  jest.spyOn(sessionVault, 'setJSON').mockImplementation(async (k, v) => {
    if (k === 'field.read.v1:entities') await gate;
    return set(k, v);
  });
  const read = actions.entities();
  await settle(50);
  await lockAgain();
  go();
  expect((await read).cached).toBeNull();
  expect(await copies()).not.toContain('field.read.v1:entities');
});

it('after signing in again the definitions are read again by themselves (needed for offline work)', async () => {
  await actions.syncNow(true);
  await settle(300);
  expect(await copies()).toContain('field.read.v1:entities');
  await lockAgain();
  expect(await copies()).toEqual([]);
  await signIn();
  await actions.syncNow(true);
  await settle(300);
  expect(await copies()).toContain('field.read.v1:entities');
});
