/**
 * P11-C51: the numbers of unsent work go to the office with the heartbeat and the push (no request of their own), only
 * to a server with UNSENT_COUNTS; numbers only; with every heartbeat, zeros included, counted again only after a write;
 * one last report before a sign-out.
 */
import { actions, api, engine, useApp } from '../core/app';
import * as SecureStore from 'expo-secure-store';
import { ApiError } from '../core/api/types';
import { createUnsentCache, NOTHING_UNSENT, queueChanged, UNSENT_RECOUNT_MS, unsentOf, type UnsentWork } from '../core/unsent';
import { trackingStore } from '../core/tracking/sink';
import { warmUpReactNative } from '../testing/warmUp';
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
jest.mock('../core/security/biometric', () => ({ getBiometricCapability: jest.fn(async () => ({ available: true, kind: 'face' })), authenticateBiometric: jest.fn(async () => 'success') }));
jest.mock('../config/env', () => ({ env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 } }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.setTimeout(30_000);

const T0 = Date.parse('2026-12-20T08:00:00.000Z');
const op = (id: string, status: 'QUEUED' | 'SYNCED' | 'FAILED' | 'CONFLICT' | 'BLOCKED_BY_POLICY', at: number) => ({ operationId: id, status, createdAt: at });

describe('unsentOf (numbers only)', () => {
  it('counts every change not on the server (refused ones waiting for the person included), never synced ones', () => {
    const ops = [op('a', 'QUEUED', T0 + 5), op('b', 'SYNCED', T0), op('c', 'FAILED', T0 + 9), op('d', 'CONFLICT', T0 + 7), op('e', 'BLOCKED_BY_POLICY', T0 + 8)];
    expect(unsentOf(ops, [], [])).toEqual({ operations: 4, files: 0, oldestAt: new Date(T0 + 5).toISOString() });
  });
  it('leaves out the operations of the push that carries the numbers', () => {
    const ops = [op('a', 'QUEUED', T0), op('b', 'QUEUED', T0 + 1)];
    expect(unsentOf(ops, [], [], new Set(['a']))).toEqual({ operations: 1, files: 0, oldestAt: new Date(T0 + 1).toISOString() });
  });
  it('files, comments and acceptances count; the oldest of all of them is reported', () => {
    const r = unsentOf([op('a', 'QUEUED', T0 + 50)], [{ createdAt: T0 + 20 }], [{ count: 2, oldest: T0 + 10 }, { count: 1, oldest: null }]);
    expect(r).toEqual({ operations: 4, files: 1, oldestAt: new Date(T0 + 10).toISOString() });
  });
  it('nothing waiting: zeros and no time (a comment count of 0 brings no time)', () => {
    expect(unsentOf([op('b', 'SYNCED', T0)], [], [{ count: 0, oldest: T0 }])).toEqual(NOTHING_UNSENT);
  });
  it('never above what the server takes', () => {
    expect(unsentOf([], [], [{ count: 5_000_000, oldest: null }]).operations).toBe(1_000_000);
  });
  it('carries numbers and one time only, nothing else', () => {
    expect(Object.keys(unsentOf([op('a', 'QUEUED', T0)], [{ createdAt: T0 }], []))).toEqual(['operations', 'files', 'oldestAt']);
  });
});

describe('createUnsentCache (counting stays cheap)', () => {
  const one: UnsentWork = { operations: 1, files: 0, oldestAt: '2026-12-20T08:00:00.000Z' };
  it('nothing written: the last count again; a write: counted again', async () => {
    let t = T0;
    const count = jest.fn(async () => one);
    const c = createUnsentCache(count, () => t);
    expect(await c.get()).toEqual(one);
    t += 60_000;
    expect(await c.get()).toEqual(one);
    expect(count).toHaveBeenCalledTimes(1);
    queueChanged();
    expect(await c.get()).toEqual(one);
    expect(count).toHaveBeenCalledTimes(2);
  });
  it('a write during the count: the next call counts again', async () => {
    const count = jest.fn(async () => (queueChanged(), one));
    const c = createUnsentCache(count, () => T0);
    await c.get();
    await c.get();
    expect(count).toHaveBeenCalledTimes(2);
  });
  it('counted again at the latest after UNSENT_RECOUNT_MS, after a reset, and after a count that could not be read', async () => {
    let t = T0;
    const count = jest.fn<Promise<UnsentWork | null>, []>(async () => one);
    const c = createUnsentCache(count, () => t);
    await c.get();
    t += UNSENT_RECOUNT_MS;
    await c.get();
    expect(count).toHaveBeenCalledTimes(2);
    c.reset();
    await c.get();
    expect(count).toHaveBeenCalledTimes(3);
    count.mockResolvedValueOnce(null);
    c.reset();
    expect(await c.get()).toBeNull();
    expect(await c.get()).toEqual(one);
    expect(count).toHaveBeenCalledTimes(5);
  });
});

describe('the app', () => {
  const withCapability = (on: boolean) => {
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ bootstrap: { ...boot, capabilities: on ? ['CLIENT_IDS', 'DEVICE_CONSENT_TIME', 'UNSENT_COUNTS'] : ['CLIENT_IDS', 'DEVICE_CONSENT_TIME'] } });
  };
  const signIn = async () => {
    await actions.discover('DEMO');
    await actions.passwordLogin('9876543210', 'Demo@1234');
    await actions.acceptLocationDisclosure();
    await actions.syncNow(true);
  };
  const sent = (spy: jest.SpyInstance) => spy.mock.calls.map((c) => (c[0] as { unsent?: unknown }).unsent);

  beforeAll(async () => {
    await warmUpReactNative();
    await actions.start();
    await signIn();
  }, 60_000);
  afterAll(stopApp);
  afterEach(() => {
    jest.restoreAllMocks();
    useApp.setState({ online: true });
  });

  it('a server without UNSENT_COUNTS never sees the field', async () => {
    withCapability(false);
    const hb = jest.spyOn(api, 'heartbeat');
    await actions.heartbeat(true);
    expect(hb).toHaveBeenCalledTimes(1);
    expect(hb.mock.calls[0]![0]).not.toHaveProperty('unsent');
  });

  it('nothing waiting: every heartbeat reports 0', async () => {
    withCapability(true);
    const hb = jest.spyOn(api, 'heartbeat');
    await actions.heartbeat(true);
    await actions.heartbeat(true);
    await actions.heartbeat(true);
    expect(sent(hb)).toEqual([NOTHING_UNSENT, NOTHING_UNSENT, NOTHING_UNSENT]);
  });

  it('a change is in the next heartbeat; a heartbeat that failed changes nothing: the numbers go with the next one', async () => {
    withCapability(true);
    useApp.setState({ online: false });
    await actions.requestLeave({ typeCode: 'SICK', fromDate: '2027-01-11', toDate: '2027-01-11', reason: 'Doctor' });
    useApp.setState({ online: true });
    const hb = jest.spyOn(api, 'heartbeat').mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 'offline', true));
    await actions.heartbeat(true);
    await actions.heartbeat(true);
    const [first, second] = sent(hb) as { operations: number; files: number; oldestAt: string }[];
    expect(first).toEqual(second);
    expect(second!.operations).toBeGreaterThanOrEqual(1);
    expect(Date.parse(second!.oldestAt)).not.toBeNaN();
  });

  it('the push carries what stays on the phone besides its own operations; the next heartbeat counts its results', async () => {
    withCapability(true);
    const push = jest.spyOn(api, 'syncPush');
    await actions.syncNow(true);
    expect(push).toHaveBeenCalled();
    const [ops, meta] = push.mock.calls[0]!;
    expect(ops.length).toBeGreaterThanOrEqual(1);
    expect(meta).toEqual(expect.objectContaining({ deviceTime: expect.any(String), unsent: expect.objectContaining({ files: expect.any(Number) }) }));
    const pending = (await engine.listOperations()).filter((o) => o.status !== 'SYNCED' && !ops.some((p) => p.operationId === o.operationId));
    expect(meta!.unsent!.operations).toBe(pending.length);
    // the push's results were written: the heartbeat counts again
    const hb = jest.spyOn(api, 'heartbeat');
    await actions.heartbeat(true);
    const after = (await engine.listOperations()).filter((o) => o.status !== 'SYNCED').length;
    expect(sent(hb)[0]).toEqual(expect.objectContaining({ operations: after }));
  });

  it('a push to a server without UNSENT_COUNTS has no field', async () => {
    withCapability(false);
    useApp.setState({ online: false });
    await actions.requestLeave({ typeCode: 'SICK', fromDate: '2027-01-12', toDate: '2027-01-12', reason: 'Doctor' });
    useApp.setState({ online: true });
    const push = jest.spyOn(api, 'syncPush');
    await actions.syncNow(true);
    expect(push).toHaveBeenCalled();
    expect(push.mock.calls[0]![1]).not.toHaveProperty('unsent');
  });

  /** Everything the office is told, in order (heartbeats and pushes). */
  const told = (result: (ops: { operationId: string }[]) => unknown[] | Promise<never>) => {
    const out: (UnsentWork | undefined)[] = [];
    const beat = api.heartbeat;
    jest.spyOn(api, 'heartbeat').mockImplementation(async (b) => { out.push(b.unsent); return beat(b); });
    jest.spyOn(api, 'syncPush').mockImplementation(async (ops, meta) => { out.push(meta?.unsent); return { results: await result(ops) } as never; });
    return out;
  };
  const unsentNow = async () => (await engine.listOperations()).filter((o) => o.status !== 'SYNCED').length;
  const leaveOffline = async (day: string) => {
    useApp.setState({ online: false });
    await actions.requestLeave({ typeCode: 'SICK', fromDate: day, toDate: day, reason: 'Doctor' });
    useApp.setState({ online: true });
  };
  it.each([
    ['refused', '2027-02-01', (ops: { operationId: string }[]) => ops.map((o) => ({ operationId: o.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'x' } }))],
    ['without a result', '2027-02-02', () => []],
  ] as const)('review of 8a0284a U1: a change %s in the push is still here — one heartbeat after it says so before the sync ends', async (_n, day, result) => {
    withCapability(true);
    await leaveOffline(day);
    const out = told(result as never);
    await actions.syncNow(true);
    const left = await unsentNow();
    expect(left).toBeGreaterThan(0);
    expect(out.at(-1)?.operations).toBe(left);
    expect(jest.mocked(api.heartbeat)).toHaveBeenCalledTimes(1);
  });
  it('review of ce05f66 (1): an error in that heartbeat does not stop the rest of the sync', async () => {
    withCapability(true);
    await leaveOffline('2027-02-08');
    told((ops) => ops.map((o) => ({ operationId: o.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'x' } })));
    const beat = jest.spyOn(actions, 'heartbeat').mockRejectedValue(new Error('storage'));
    const after = jest.spyOn(actions, 'uploadGps');
    expect((await actions.syncNow(true))?.failed).toBeGreaterThan(0);
    expect(beat).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalled(); // positions come last
  });
  it.each(['ACCEPTED', 'DUPLICATE_ALREADY_PROCESSED'])('a push the server has (%s) needs no heartbeat of its own', async (status) => {
    withCapability(true);
    await leaveOffline(status === 'ACCEPTED' ? '2027-02-03' : '2027-02-04');
    told((ops) => ops.map((o) => ({ operationId: o.operationId, status, serverVersion: 1 })));
    await actions.syncNow(true);
    expect(api.syncPush).toHaveBeenCalled();
    expect(api.heartbeat).not.toHaveBeenCalled();
  });
  it('a push without an answer: nothing more into the dead network; the next one that gets through is followed by the number', async () => {
    withCapability(true);
    await leaveOffline('2027-02-05');
    const out = told(() => Promise.reject(new ApiError('NETWORK_ERROR', 'x', true)));
    await actions.syncNow(true);
    expect(api.heartbeat).not.toHaveBeenCalled();
    jest.mocked(api.syncPush).mockImplementation(async (ops, meta) => { out.push(meta?.unsent); return { results: ops.map((o) => ({ operationId: o.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'x' } })) } as never; });
    await actions.syncNow(true);
    expect(out.at(-1)?.operations).toBe(await unsentNow());
  });

  it('sign-out keeping the work: one last heartbeat with what stays on the phone', async () => {
    withCapability(true);
    useApp.setState({ online: false });
    await actions.requestLeave({ typeCode: 'SICK', fromDate: '2027-01-13', toDate: '2027-01-13', reason: 'Doctor' });
    useApp.setState({ online: true });
    const waiting = (await engine.listOperations()).filter((o) => o.status !== 'SYNCED').length;
    expect(waiting).toBeGreaterThanOrEqual(1);
    const hb = jest.spyOn(api, 'heartbeat');
    await actions.logout(false);
    expect(hb).toHaveBeenCalledTimes(1);
    expect(sent(hb)[0]).toEqual(expect.objectContaining({ operations: waiting }));
    expect(useApp.getState().session).not.toBe('signedIn');
  });

  it('a new sign-in reports again; a sign-out that deletes the work reports 0', async () => {
    const hb = jest.spyOn(api, 'heartbeat');
    await signIn();
    if (useApp.getState().previousUserPending) await actions.discardPreviousUserDataAndContinue();
    expect(useApp.getState().session).toBe('signedIn');
    // the heartbeats of the new session carry the numbers
    const first = sent(hb).find((u) => u !== undefined);
    expect(first).toEqual(expect.objectContaining({ operations: expect.any(Number), files: expect.any(Number) }));
    hb.mockClear();
    await actions.logout(true);
    expect(sent(hb)).toEqual([NOTHING_UNSENT]);
  });

  it('offline sign-out: no report and no wait', async () => {
    await signIn().catch(() => undefined);
    if (useApp.getState().session !== 'signedIn') return;
    withCapability(true);
    const hb = jest.spyOn(api, 'heartbeat');
    useApp.setState({ online: false });
    await actions.logout(true);
    expect(hb).not.toHaveBeenCalled();
  });

  it('review of 8a0284a U3: a storage that does not answer never holds the sign-out up', async () => {
    await signIn().catch(() => undefined);
    if (useApp.getState().previousUserPending) await actions.discardPreviousUserDataAndContinue();
    expect(useApp.getState().session).toBe('signedIn');
    withCapability(true);
    const stuck = jest.spyOn(engine, 'listOperations').mockImplementation(() => new Promise(() => undefined));
    const hb = jest.spyOn(api, 'heartbeat');
    const from = Date.now();
    await actions.logout(false);
    expect(Date.now() - from).toBeLessThan(6_000);
    expect(useApp.getState().session).not.toBe('signedIn');
    expect(hb).not.toHaveBeenCalled();
    stuck.mockRestore();
  });
  it('every wait of a sign-out at once (points, report, recording, sync) stays within 5 s; the report comes before the session ends', async () => {
    await signIn().catch(() => undefined);
    if (useApp.getState().previousUserPending) await actions.discardPreviousUserDataAndContinue();
    expect(useApp.getState().session).toBe('signedIn');
    withCapability(true);
    const order: string[] = [];
    jest.spyOn(actions, 'uploadGps').mockImplementation(() => new Promise(() => undefined));
    jest.spyOn(trackingStore(), 'count').mockResolvedValue(3);
    const keep = jest.mocked(SecureStore.setItemAsync);
    keep.mockClear();
    // the session is told as over from the kept list, so nothing may be on it yet when the report goes
    const over = () => keep.mock.calls.some(([k]) => /ended/i.test(k));
    jest.spyOn(api, 'heartbeat').mockImplementation(() => { order.push(over() ? 'report too late' : 'report'); return new Promise(() => undefined); });
    jest.spyOn(engine, 'whenIdle').mockImplementation((ms) => new Promise((r) => setTimeout(() => r(false), ms)));
    const from = Date.now();
    await actions.lastTryForPoints();
    await actions.logout(true);
    expect(Date.now() - from).toBeLessThan(6_000); // 5 s of waiting, the rest is the wipe itself
    expect(order).toEqual(['report']);
    expect(over()).toBe(true);
  });

  it('review of ce05f66 (3): the time of a cancelled question does not shorten the next sign-out', async () => {
    await signIn().catch(() => undefined);
    if (useApp.getState().previousUserPending) await actions.discardPreviousUserDataAndContinue();
    expect(useApp.getState().session).toBe('signedIn');
    withCapability(true);
    jest.spyOn(trackingStore(), 'count').mockResolvedValue(3);
    jest.spyOn(actions, 'uploadGps').mockImplementation(() => new Promise(() => undefined));
    await actions.lastTryForPoints(); // 3 s, then Cancel
    useApp.setState({ online: false });
    await actions.lastTryForPoints(); // asked again without network: no wait
    useApp.setState({ online: true });
    let from = 0;
    let waited = 0;
    jest.spyOn(api, 'heartbeat').mockImplementation(() => { from = Date.now(); return new Promise(() => undefined); });
    const keep = jest.mocked(SecureStore.setItemAsync);
    keep.mockImplementation(async (k: string, v: string) => { if (/ended/i.test(k) && from && !waited) waited = Date.now() - from; mockSecure.set(k, v); });
    await actions.logout(true);
    expect(waited).toBeGreaterThan(2_500); // the report has its full 3 s, not the half second left of the old question
  });

  it('a sign-out report never holds the sign-out longer than the wait', async () => {
    await signIn().catch(() => undefined);
    if (useApp.getState().session !== 'signedIn') return;
    withCapability(true);
    jest.spyOn(api, 'heartbeat').mockImplementation(() => new Promise(() => undefined));
    const started = Date.now();
    await actions.logout(true);
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(useApp.getState().session).not.toBe('signedIn');
  });
});
