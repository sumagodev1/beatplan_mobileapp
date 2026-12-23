/**
 * Second phone review (PHASE10 code review 2) on the real migrations (node:sqlite stand-in), the real sync engine and
 * the mock server: #1 a manager's phone with the team's attendance days, #2 the check-in behind an old check-out,
 * #3 Clear of a closed day never takes later work, #11 a closed day pulled over a refused break.
 */
import { actions, api, engine, repos, todayStr, useApp } from '../core/app';
import { getDb } from '../core/db/database';
import type { Attendance } from '../core/db/models';
import { stopApp } from '../testing/stopApp';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';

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
jest.mock('../core/location', () => ({ ...jest.requireActual('../core/location'), locationPermission: jest.fn(async () => 'granted') }));
jest.setTimeout(30_000);

const day = (o: Partial<Attendance> & { id: string; date: string }): Attendance => ({ checkInAt: null, checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, ...o });
// The organization's day (not the UTC one: between 00:00 and 05:30 IST they differ).
const back = (n: number) => new Date(Date.parse(`${todayStr()}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
const me = () => useApp.getState().bootstrap!.user.id;
const setOp = async (id: string, status: string, code: string | null, message: string | null, server: unknown = null, details: unknown = null) =>
  (await getDb()).runAsync('UPDATE outbox SET status=?, last_error_code=?, last_error_message=?, server_record=?, last_error_details=? WHERE operation_id=?', [
    status, code, message, server ? JSON.stringify(server) : null, details ? JSON.stringify(details) : null, id,
  ]);
const ops = () => engine.listOperations();

beforeAll(async () => {
  await actions.start();
  await actions.discover('DEMO');
  await actions.passwordLogin('9876543210', 'Demo@1234');
  await actions.acceptLocationDisclosure();
  await actions.syncNow(true);
});
afterAll(stopApp);
beforeEach(async () => {
  useApp.setState({ online: false });
  const d = await getDb();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
  // a fresh day on the mock server too (it refuses a second check-in on a date, as the server does — round 4 H1)
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
});
afterEach(() => jest.restoreAllMocks());

/** My day `daysAgo` checked in on the server, checked out offline on this phone. */
async function offlineCheckOut(daysAgo: number) {
  await repos.attendance.upsert(day({ id: `old-${daysAgo}`, userId: me(), date: back(daysAgo), checkInAt: `${back(daysAgo)}T04:00:00.000Z` }));
  await actions.attendanceCheckOut(null);
  return (await ops()).find((o) => o.entityId === `old-${daysAgo}`)!;
}

describe('#1 a manager phone holds the team attendance', () => {
  const pulled = (id: string, userId: string, date = back(0), out: string | null = null) => ({
    entity: 'attendance', id, version: 1, deleted: false, record: { ...day({ id, date, checkInAt: `${date}T04:00:00.000Z`, checkOutAt: out }), userId },
  });

  it("a colleague's open day is never my working day; my check-in still works", async () => {
    await repos.applier.applyChanges('attendance', [pulled('p1', 'priya'), pulled('p0', 'priya', back(1))] as never);
    expect((await actions.workingDay()).day).toBeNull();
    await actions.attendanceCheckIn(null);
    const w = await actions.workingDay();
    expect(w.day).toMatchObject({ date: back(0), userId: me() });
    expect(w.day!.id).not.toBe('p1');
  });

  it('two team members on one date: the real sync run stores both and asks every dataset after attendance', async () => {
    const real = api.syncPull.bind(api);
    const seen: string[] = [];
    jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
      seen.push(ds);
      if (ds === 'attendance') return { changes: [pulled('a-priya', 'priya'), pulled('a-amit', 'amit')], nextCursor: 'n', hasMore: false, resetRequired: false };
      return real(ds as never, cursor);
    }) as never);
    useApp.setState({ online: true });
    await (await getDb()).runAsync("DELETE FROM sync_cursors WHERE dataset = 'attendance'");
    const report = await engine.syncNow({ force: true });
    expect(report).toBeTruthy();
    const ids = (await (await getDb()).getAllAsync<{ id: string }>('SELECT id FROM attendance ORDER BY id')).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['a-amit', 'a-priya']));
    const after = seen.slice(seen.indexOf('attendance') + 1);
    for (const ds of ['beats', 'plans', 'tasks', 'expenses', 'leave']) expect(after).toContain(ds);
    expect(await (await getDb()).getFirstAsync("SELECT cursor FROM sync_cursors WHERE dataset = 'attendance'")).toEqual({ cursor: 'n' });
  });
});

describe('#2 the next check-in never waits for an old check-out that cannot be sent', () => {
  const closedServer = (id: string, daysAgo: number) => ({ id, date: back(daysAgo), checkOutAt: `${back(daysAgo)}T16:30:00.000Z`, autoCheckedOut: true, version: 3 });

  it('two waiting check-outs: the check-in waits for the newest', async () => {
    await offlineCheckOut(3);
    const b = await offlineCheckOut(1);
    await actions.attendanceCheckIn(null);
    expect((await ops()).find((o) => o.op === 'CREATE')!.dependsOn).toBe(b.operationId);
  });

  it.each([
    ['refused for good (OFFLINE_NOT_ALLOWED)', 'FAILED', 'FORBIDDEN', { reason: 'OFFLINE_NOT_ALLOWED', permanent: true }],
    ['refused NOT_FOUND', 'FAILED', 'NOT_FOUND', null],
    ['day closed by the server (CONFLICT)', 'CONFLICT', 'CONFLICT', null],
  ])('earlier check-out %s: the check-in does not wait and is sent', async (_name, status, code, details) => {
    const a = await offlineCheckOut(1);
    await setOp(a.operationId, status, code, 'refused', status === 'CONFLICT' ? closedServer('old-1', 1) : null, details);
    await actions.attendanceCheckIn(null);
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    expect(ci.dependsOn).toBeNull();
    const push = jest.spyOn(api, 'syncPush');
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect(push.mock.calls.flatMap((c) => c[0].map((o) => o.operationId))).toContain(ci.operationId);
    expect((await ops()).find((o) => o.operationId === ci.operationId)!.status).toBe('SYNCED');
  });

  it('an earlier check-out still waiting (retryable) is still waited for', async () => {
    const a = await offlineCheckOut(1);
    await setOp(a.operationId, 'FAILED', 'NETWORK_ERROR', 'offline');
    await actions.attendanceCheckIn(null);
    expect((await ops()).find((o) => o.op === 'CREATE')!.dependsOn).toBe(a.operationId);
  });

  it('upgraded phones: a check-in an older build made wait (DEPENDENCY_REFUSED / QUEUED) is released and sent', async () => {
    const a = await offlineCheckOut(1);
    await setOp(a.operationId, 'FAILED', 'NOT_FOUND', 'gone');
    await repos.attendance.upsert(day({ id: 'today', userId: me(), date: back(0), checkInAt: `${back(0)}T04:00:00.000Z`, version: null }));
    const ci = await engine.enqueue({ entity: 'attendance', entityId: 'today', op: 'CREATE', payload: { id: 'today', date: back(0), checkInAt: `${back(0)}T04:00:00.000Z` }, baseVersion: null, dependsOn: a.operationId });
    await setOp(ci.operationId, 'FAILED', 'DEPENDENCY_REFUSED', 'waits', null, { dependsOn: a.operationId });
    useApp.setState({ online: true });
    await actions.syncNow(true);
    const after = (await ops()).find((o) => o.operationId === ci.operationId)!;
    expect(after).toMatchObject({ status: 'SYNCED', dependsOn: null });
  });
});

describe('#3 Clear of a closed day takes only that change', () => {
  it('refused "Already checked out", then today\'s check-in, then Clear: the check-in stays and is sent', async () => {
    const a = await offlineCheckOut(1);
    await actions.attendanceCheckIn(null);
    await setOp(a.operationId, 'FAILED', 'INVALID_TRANSITION', 'Already checked out');
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    await actions.clearClosedDayOp(a.operationId);
    const all = await ops();
    expect(all.find((o) => o.operationId === a.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'SERVER_WON' });
    expect(all.find((o) => o.operationId === ci.operationId)).toMatchObject({ resolution: null });
    expect(all.find((o) => o.operationId === ci.operationId)!.status).not.toBe('SYNCED');
    expect((await repos.attendance.forDate(back(0), me()))?.id).toBe(ci.entityId);
    // offline: nothing needed a connection
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect((await ops()).find((o) => o.operationId === ci.operationId)!.status).toBe('SYNCED');
  });
});
