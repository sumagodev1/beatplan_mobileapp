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
import { ApiError } from '../core/api/types';
import { APPROVAL_INBOX_PERMISSIONS } from '../core/authz';
import { trackingBuffer, trackingStore } from '../core/tracking/sink';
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

// ---------------------------------------------------------------------------------------------------------------------
// Audit 2027-01-01 (M3): the kinds of kept answers that came after 1d5eb37, and the hold and pause of P11-M142.
// ---------------------------------------------------------------------------------------------------------------------
/** Answers kept under a name of their own: the inbox (with the notice about a target), names of states, who I am, … */
const OWN_NAMES = [KEYS.notificationsCache, KEYS.bootstrap, KEYS.me, KEYS.trackingConfig, KEYS.routeSharing];
const ownNames = async () => (await keys()).filter((k) => (OWN_NAMES as string[]).includes(k)).sort();
const NOTICE = { id: 'n-target', eventCode: 'target.shortfall', title: 'Target falls behind', body: 'Asha: 40 of 120 km', createdAt: T, readAt: null };
const MISMATCH = new ApiError('PERSON_MISMATCH', 'This work belongs to another person', false, undefined, 409);

/** Every kept answer of this build, the way the app keeps it; the names say which one stayed if one does. */
async function keepEverything() {
  const month = '2026-12';
  const date = '2026-12-30';
  const boot = useApp.getState().bootstrap!;
  const perms = [...new Set([...boot.permissions, 'dashboard.team.view', 'team.live.view', 'gps.live.view', 'gps.timeline.view', 'target.view', ...APPROVAL_INBOX_PERMISSIONS])];
  useApp.setState({ bootstrap: { ...boot, permissions: perms } });
  const me = useApp.getState().me!.user.id;
  const real = {
    teamFigures: 'teamFigures:', calendar: 'calendar:', layerMap: 'layerMap:', liveTracking: 'liveTracking', teamLive: 'teamLive', teamSummary: 'teamSummary', approvalCount: 'approvalCount',
  };
  const a = (v: unknown) => async () => v as never;
  jest.spyOn(api, 'kpiValues').mockImplementation(a({ items: [] }));
  jest.spyOn(api, 'calendar').mockImplementation(a({ days: [] }));
  jest.spyOn(api, 'layerMap').mockImplementation(a({ layers: [] }));
  for (const k of ['liveTracking', 'teamLive', 'teamSummary', 'approvalCount'] as const) jest.spyOn(api, k).mockImplementation(a({}));
  await actions.teamFigures({ period: 'THIS_MONTH', teamId: null } as never);
  await actions.calendar(month, null);
  await actions.layerMap(['customers'] as never, date, me);
  await actions.liveTracking();
  await actions.teamLive();
  await actions.teamSummary();
  await actions.approvalCount();
  await sessionVault.setJSON(KEYS.notificationsCache, [NOTICE]);
  await sessionVault.setJSON(KEYS.trackingConfig, { enabled: false });
  await sessionVault.setJSON(KEYS.routeSharing, { accepted: false });
  return { families: Object.values(real) };
}

it.each([
  ['"sign in again" from the lock screen', lockAgain],
  ['device revoked without a wipe', () => actions.handleDeviceRevoked(false)],
  ['sign-out', () => actions.logout(true)],
] as const)('%s: figures, calendar, map, team, the notice about a target and the names of states go', async (_n, end) => {
  const { families } = await keepEverything();
  const before = await copies();
  for (const f of families) expect([f, before.some((k) => k.startsWith(`field.read.v1:${f}`))]).toEqual([f, true]);
  expect(await ownNames()).toEqual([...OWN_NAMES].sort());
  await end();
  expect(await copies()).toEqual([]);
  expect(await ownNames()).toEqual([]);
});

it('a storage that refuses every removal: inbox, names of states and who I was go at the next start too', async () => {
  const kept = await fill();
  await sessionVault.setJSON(KEYS.notificationsCache, [NOTICE]);
  const run = FakeSQLiteDatabase.prototype.runAsync;
  const spy = jest.spyOn(FakeSQLiteDatabase.prototype, 'runAsync').mockImplementation(function (this: FakeSQLiteDatabase, ...a: Parameters<typeof run>) {
    return /DELETE FROM session_vault/.test(a[0]) ? Promise.reject(new Error('database is locked')) : run.apply(this, a);
  } as typeof run);
  await lockAgain();
  expect(useApp.getState().session).toBe('signedOut');
  expect(await ownNames()).toEqual(expect.arrayContaining([KEYS.notificationsCache, KEYS.bootstrap, KEYS.me]));
  spy.mockRestore();
  actions.dispose();
  await actions.start();
  expect(useApp.getState().session).toBe('signedOut');
  expect(await ownNames()).toEqual([]);
  expect(await copies()).toEqual([]);
  await kept();
});

it('…and the repeated removal at the sign-in leaves what that sign-in keeps', async () => {
  await fill();
  const spy = refuseRemoval(() => Promise.reject(new Error('database is locked')));
  await lockAgain();
  spy.mockRestore();
  await signIn();
  expect(await ownNames()).toEqual(expect.arrayContaining([KEYS.bootstrap, KEYS.me]));
  expect(await kv.getItem(KEYS.readsToForget)).toBeNull();
});

describe('an answer that is still on its way when the session ends is not kept', () => {
  /** The server answers only after the session has ended. */
  async function late<T>(start: () => Promise<T>, method: 'notifications' | 'markNotificationsRead' | 'filePurposes' | 'myTargets' | 'calendar', answer: unknown) {
    let go!: () => void;
    const gate = new Promise<void>((r) => { go = r; });
    jest.spyOn(api, method).mockImplementation((async () => { await gate; return answer; }) as never);
    const running = start().catch((e: unknown) => e);
    await settle(50);
    await lockAgain();
    go();
    await running;
    await settle(50);
  }
  it('the inbox', async () => {
    await late(() => actions.loadNotifications(null), 'notifications', { items: [NOTICE], nextCursor: null });
    expect(await ownNames()).toEqual([]);
  });
  it('the inbox, marked as read', async () => {
    await sessionVault.setJSON(KEYS.notificationsCache, [NOTICE]);
    await late(() => actions.markNotificationsRead(['n-target']), 'markNotificationsRead', undefined);
    expect(await ownNames()).toEqual([]);
  });
  it('the rules for files', async () => {
    await late(() => actions.captureMedia({ purpose: 'visit_photo', source: 'camera' } as never), 'filePurposes', []);
    expect(api.filePurposes).toHaveBeenCalled();
    expect(await copies()).toEqual([]);
  });
  it('my targets', async () => {
    await late(() => actions.myTargets('MONTH'), 'myTargets', { items: [] });
    expect(await copies()).toEqual([]);
  });
  it('the calendar', async () => {
    await late(() => actions.calendar('2026-12', null), 'calendar', { days: [] });
    expect(await copies()).toEqual([]);
  });
});

describe('work refused as another person\'s (P11-M142)', () => {
  it.each([
    ['"sign in again" from the lock screen', lockAgain],
    ['device revoked without a wipe', () => actions.handleDeviceRevoked(false)],
  ] as const)('%s: the hold and the pause of the background end, the positions and their batch stay', async (_n, end) => {
    const kept = await fill();
    useApp.setState({ online: true });
    await trackingBuffer().pauseForOtherPerson();
    jest.spyOn(api, 'trackingBatch').mockRejectedValue(MISMATCH);
    await trackingStore().setState({ ...(await trackingStore().getState()), inFlight: { batchId: 'b-1', ids: [1], dropped: 0 } });
    useApp.setState({ otherPersonAtServer: true });
    expect(await trackingBuffer().otherPerson()).toBe(true);
    await end();
    expect(useApp.getState().otherPersonAtServer).toBe(false);
    expect(await trackingBuffer().otherPerson()).toBe(false);
    expect((await trackingStore().getState()).inFlight).toMatchObject({ batchId: 'b-1' });
    await kept();
  });
});
