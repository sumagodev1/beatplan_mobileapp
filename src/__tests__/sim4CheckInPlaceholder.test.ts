/**
 * Simulator round 4 H1 (PHASE10 test report 2, part 4) on the real migrations (node:sqlite stand-in), the real sync
 * engine and the mock server: a check-in over the server's row of the day without a check-in (approved leave half /
 * full, a day closed ABSENT / WEEKLY_OFF / HOLIDAY) gets its OWN id; the placeholder never hides it or doubles the
 * day; an older build's same-id check-in refused DUPLICATE recovers under a new id with its check-out and breaks in
 * order; a real check-in on the server ends in a clear final state (no loop); points wait for the accepted check-in.
 */
import { actions, api, engine, repos, todayStr, useApp } from '../core/app';
import { trackingHolds } from '../core/tracking/holds';
import { getDb } from '../core/db/database';
import type { Attendance } from '../core/db/models';
import { stopApp } from '../testing/stopApp';
import { canDiscard, checkInFinal, checkInOnServer, retryUseless } from '../core/sync/refusals';
import type { OutboxOperation, PushRequestItem } from '../core/sync/types';
import { createMockApi } from '../core/api/mockApi';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';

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

const day = (o: Partial<Attendance> & { id: string; date: string }): Attendance => ({ checkInAt: null, checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: 1, ...o });
const today = () => todayStr();
const me = () => useApp.getState().bootstrap!.user.id;
const ops = () => engine.listOperations();
const db = () => getDb();
const rowsOf = async (date: string) => (await db()).getAllAsync<{ id: string; check_in_at: string | null }>('SELECT id, check_in_at FROM attendance WHERE date = ? ORDER BY id', [date]);
const setOp = async (id: string, status: string, code: string | null, details: unknown = null) =>
  (await db()).runAsync('UPDATE outbox SET status=?, last_error_code=?, last_error_message=?, last_error_details=? WHERE operation_id=?', [status, code, code, details ? JSON.stringify(details) : null, id]);

type Kind = { name: string; statusCode: string; source: string; leaveTypeCode: string | null; dayPart?: string };
const KINDS: Kind[] = [
  { name: 'half-day leave', statusCode: 'HALF_DAY_LEAVE', source: 'LEAVE', leaveTypeCode: 'CL', dayPart: 'AFTERNOON' },
  { name: 'full-day leave', statusCode: 'LEAVE', source: 'LEAVE', leaveTypeCode: 'CL' },
  { name: 'ABSENT', statusCode: 'ABSENT', source: 'JOB', leaveTypeCode: null },
  { name: 'WEEKLY_OFF', statusCode: 'WEEKLY_OFF', source: 'CALENDAR', leaveTypeCode: null },
  { name: 'HOLIDAY', statusCode: 'HOLIDAY', source: 'CALENDAR', leaveTypeCode: null },
];
const placeholder = (k: Kind, id = 'ph', version = 2) => ({
  entity: 'attendance', id, version, deleted: false,
  record: { ...day({ id, date: today(), version }), userId: me(), statusCode: k.statusCode, statusCodes: [k.statusCode], source: k.source, leaveTypeCode: k.leaveTypeCode, ...(k.dayPart ? { leaveDayPart: k.dayPart } : {}) },
});
const pullPlaceholder = (k: Kind, version = 2) => repos.applier.applyChanges('attendance', [placeholder(k, 'ph', version)] as never);
/**
 * The server for attendance in this file (each test its own — the shared mock keeps days between tests): `refuse`
 * decides a CREATE first; otherwise every attendance op is accepted on the record as the server keeps it. Other
 * entities go to the real mock.
 */
function serverWith(refuse: (op: PushRequestItem) => { code: string; details?: Record<string, unknown> } | null) {
  const real = api.syncPush.bind(api);
  const sent: PushRequestItem[] = [];
  const days = new Map<string, Record<string, unknown>>();
  const spy = jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
    sent.push(...operations);
    const results: unknown[] = [];
    for (const op of operations) {
      if (op.entity !== 'attendance') {
        results.push(...(await real([op] as never, meta as never)).results);
        continue;
      }
      const r = op.op === 'CREATE' ? refuse(op) : null;
      if (r) {
        results.push({ operationId: op.operationId, status: 'REJECTED', error: { code: r.code, message: r.code, ...(r.details ? { details: r.details } : {}) } });
        continue;
      }
      const was = days.get(op.entityId);
      const payload = op.payload as Record<string, unknown>;
      const now = new Date().toISOString();
      const rec: Record<string, unknown> = {
        ...(was ?? {}),
        ...(op.op === 'CREATE' ? payload : {}),
        ...(op.op === 'UPDATE' && payload.checkOut ? { checkOutAt: now, checkOutLat: payload.checkOutLat ?? null, checkOutLng: payload.checkOutLng ?? null } : {}),
        ...(op.action === 'break_start' ? { onBreakSince: now } : op.action === 'break_end' ? { onBreakSince: null, breakMinutes: 1 } : {}),
        id: op.entityId, userId: me(), version: ((was?.version as number | undefined) ?? 0) + 1,
      };
      days.set(op.entityId, rec);
      results.push({ operationId: op.operationId, status: 'ACCEPTED', serverVersion: rec.version, serverRecord: rec });
    }
    return { results };
  }) as never);
  // …and its attendance pull: the days it keeps, plus `tombstones` (the placeholders it replaced).
  const realPull = api.syncPull.bind(api);
  const tombstones: string[] = [];
  jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) =>
    ds === 'attendance'
      ? {
          changes: [
            ...tombstones.map((id) => ({ entity: 'attendance', id, version: 9, deleted: true, record: null })),
            ...[...days.values()].map((r) => ({ entity: 'attendance', id: r.id, version: r.version, deleted: false, record: r })),
          ],
          nextCursor: 'x', hasMore: false, resetRequired: false,
        }
      : realPull(ds as never, cursor)) as never);
  return { sent, spy, tombstones };
}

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
  const d = await db();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
});
afterEach(() => jest.restoreAllMocks());

describe('H1.1 a check-in over the server row of the day without a check-in', () => {
  it.each(KINDS)('$name: a NEW id, the placeholder gone in the same transaction, one day with the check-in; leave kept', async (k) => {
    await pullPlaceholder(k);
    expect((await rowsOf(today())).map((r) => r.id)).toEqual(['ph']);
    await actions.attendanceCheckIn(null);
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    expect(ci.entityId).not.toBe('ph');
    expect(ci.payload.id).toBe(ci.entityId);
    const rows = await rowsOf(today());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: ci.entityId });
    expect(rows[0]!.check_in_at).toBeTruthy();
    const w = await actions.workingDay();
    expect(w.day).toMatchObject({ id: ci.entityId, date: today() });
    expect(w.day!.checkInAt).toBeTruthy();
    expect((await repos.attendance.extras(ci.entityId)).leaveTypeCode ?? null).toBe(k.leaveTypeCode);
    // sent: accepted (the server replaces its placeholder and sends a tombstone)
    const { sent, tombstones } = serverWith(() => null);
    tombstones.push('ph');
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect(sent.filter((o) => o.entity === 'attendance').map((o) => o.entityId)).toEqual([ci.entityId]);
    expect((await ops()).find((o) => o.operationId === ci.operationId)!.status).toBe('SYNCED');
    expect((await rowsOf(today())).map((r) => r.id)).toEqual([ci.entityId]);
  });

  it('offline check-in, break, check-out, then sync: all accepted, in order, on the new id', async () => {
    await pullPlaceholder(KINDS[0]!);
    await actions.attendanceCheckIn(null);
    await actions.attendanceBreak('start');
    await actions.attendanceBreak('end');
    await actions.attendanceCheckOut(null);
    const mine = await ops();
    const id = mine.find((o) => o.op === 'CREATE')!.entityId;
    expect(mine.every((o) => o.entityId === id)).toBe(true);
    expect(await rowsOf(today())).toHaveLength(1);
    const { sent } = serverWith(() => null);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect(sent.filter((o) => o.entity === 'attendance').map((o) => o.action ?? o.op)).toEqual(['CREATE', 'break_start', 'break_end', 'UPDATE']);
    expect((await ops()).filter((o) => o.entityId === id).every((o) => o.status === 'SYNCED')).toBe(true);
    const w = await repos.attendance.forDate(today(), me());
    expect(w).toMatchObject({ id });
    expect(w!.checkOutAt).toBeTruthy();
  });

  it('pull before send: the placeholder comes back — the day is still the check-in, never two days', async () => {
    await pullPlaceholder(KINDS[1]!);
    await actions.attendanceCheckIn(null);
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    await pullPlaceholder(KINDS[1]!, 3);
    expect((await rowsOf(today())).map((r) => r.id)).toEqual([ci.entityId]);
    expect((await actions.workingDay()).day).toMatchObject({ id: ci.entityId });
    expect((await repos.attendance.forDate(today(), me()))!.id).toBe(ci.entityId);
    // after the check-out too (forDate, not openDay)
    await actions.attendanceCheckOut(null);
    await pullPlaceholder(KINDS[1]!, 4);
    expect((await actions.workingDay()).day).toMatchObject({ id: ci.entityId });
    expect((await actions.workingDay()).day!.checkOutAt).toBeTruthy();
  });

  it('a placeholder stored beside the check-in (any route) never hides it: forDate takes the row with the check-in', async () => {
    await repos.attendance.upsert(day({ id: 'mine', userId: me(), date: today(), checkInAt: `${today()}T04:00:00.000Z`, version: null }));
    await new Promise((r) => setTimeout(r, 5));
    await repos.attendance.upsert(day({ id: 'zz-ph', userId: me(), date: today(), version: 5 }));
    expect((await repos.attendance.forDate(today(), me()))!.id).toBe('mine');
  });
});

describe('H1.2 an older build\'s check-in with the placeholder\'s id, refused DUPLICATE', () => {
  /** What an older build left: the day under the placeholder id with its check-in, the check-in refused, breaks and check-out held. */
  async function olderBuild() {
    await repos.attendance.upsert(day({ id: 'ph', userId: me(), date: today(), checkInAt: new Date(Date.now() - 3 * 3600_000).toISOString(), version: 2 }));
    await repos.attendance.setExtras('ph', { leaveTypeCode: 'CL', statusCode: 'HALF_DAY_LEAVE' });
    await actions.attendanceBreak('start');
    await actions.attendanceBreak('end');
    await actions.attendanceCheckOut(null);
    // the check-in itself was queued first by that build
    const create = await engine.enqueue({ entity: 'attendance', entityId: 'ph', op: 'CREATE', payload: { id: 'ph', date: today(), checkInAt: new Date(Date.now() - 3 * 3600_000).toISOString(), checkInLat: null, checkInLng: null, checkOutAt: null, checkOutLat: null, checkOutLng: null, version: null }, baseVersion: null, dependsOn: null });
    const d = await db();
    await d.runAsync('UPDATE outbox SET seq = 0 WHERE operation_id = ?', [create.operationId]);
    for (const o of (await ops()).filter((x) => x.operationId !== create.operationId)) {
      await d.runAsync('UPDATE outbox SET depends_on = ? WHERE operation_id = ? AND depends_on IS NULL', [create.operationId, o.operationId]);
      await setOp(o.operationId, 'FAILED', 'DEPENDENCY_REFUSED', { dependsOn: create.operationId, refusedCode: 'DUPLICATE' });
    }
    await setOp(create.operationId, 'FAILED', 'DUPLICATE', null);
    return create.operationId;
  }

  it('refused without a reason: retryable, never "on the server", never removable', async () => {
    const id = await olderBuild();
    const create = (await ops()).find((o) => o.operationId === id)!;
    expect(retryUseless(create)).toBe(false);
    expect(canDiscard(create)).toBe(false);
    expect(checkInFinal(create)).toBe(false);
  });

  it.each([['by itself at the next sync', false], ['after the person taps Retry', true]])('recovers %s: a new id, then breaks and check-out, in order; the day moves with it', async (_n, tap) => {
    const id = await olderBuild();
    if (tap) await actions.retryOp(id);
    // the server cannot take "ph" (its row was removed / is another's): DUPLICATE without details
    const { sent } = serverWith((op) => (op.entityId === 'ph' ? { code: 'DUPLICATE' } : null));
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    const all = await ops();
    const create = all.find((o) => o.operationId === id)!;
    expect(create.entityId).not.toBe('ph');
    expect(create.status).toBe('SYNCED');
    expect(sent.some((o) => o.entityId === 'ph')).toBe(false);
    expect(sent.filter((o) => o.entity === 'attendance').map((o) => o.action ?? o.op)).toEqual(['CREATE', 'break_start', 'break_end', 'UPDATE']);
    expect(all.filter((o) => o.entity === 'attendance').every((o) => o.status === 'SYNCED' && o.entityId === create.entityId)).toBe(true);
    expect((await rowsOf(today())).map((r) => r.id)).toEqual([create.entityId]);
  });

  it('the server really has a check-in for that date: a clear final state, dependants refused, never sent again (no loop)', async () => {
    const id = await olderBuild();
    const { sent } = serverWith(() => ({ code: 'DUPLICATE', details: { reason: 'ALREADY_CHECKED_IN', date: today(), dayId: 'srv-day' } }));
    useApp.setState({ online: true });
    await actions.syncNow(true);
    const create = (await ops()).find((o) => o.operationId === id)!;
    expect(create.status).toBe('FAILED');
    expect(checkInOnServer(create)).toBe(true);
    expect(retryUseless(create)).toBe(true);
    // what waited on it is refused in the same run (never left "waiting" for another sync)
    expect((await ops()).filter((o) => o.operationId !== id).map((o) => [o.status, o.lastErrorCode])).toEqual(Array(3).fill(['FAILED', 'DEPENDENCY_REFUSED']));
    const n = sent.length;
    await actions.retryOp(id);
    await actions.syncNow(true);
    // Retry of a final refusal: sent once more at most, then final again — never a loop
    expect(sent.length - n).toBeLessThanOrEqual(1);
    expect((await ops()).find((o) => o.operationId === id)!.status).toBe('FAILED');
    expect((await ops()).filter((o) => o.operationId !== id).every((o) => o.status === 'FAILED' && o.lastErrorCode === 'DEPENDENCY_REFUSED')).toBe(true);
  });

  it('refused again under its new id: final with its own words, not sent again', async () => {
    const id = await olderBuild();
    const { sent } = serverWith(() => ({ code: 'DUPLICATE' }));
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    await actions.syncNow(true);
    const create = (await ops()).find((o) => o.operationId === id)!;
    expect(create.status).toBe('FAILED');
    expect(checkInFinal(create)).toBe(true);
    expect(canDiscard(create)).toBe(false);
    expect(sent.filter((o) => o.entity === 'attendance' && o.op === 'CREATE')).toHaveLength(1);
  });

  it('the attendance pull shows a check-in on the server for that date: the refused one is marked final', async () => {
    const id = await olderBuild();
    await repos.applier.applyChanges('attendance', [{ entity: 'attendance', id: 'srv-day', version: 1, deleted: false, record: { ...day({ id: 'srv-day', date: today(), checkInAt: `${today()}T03:00:00.000Z` }), userId: me() } }] as never);
    const create = (await ops()).find((o) => o.operationId === id)!;
    expect(checkInOnServer(create)).toBe(true);
  });
});

describe('H1.4 points wait for the accepted check-in', () => {
  it('the hold is the time of a check-in not accepted yet; none once it is accepted or refused for good', async () => {
    await actions.attendanceCheckIn(null);
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    const from = (o: readonly OutboxOperation[]) => trackingHolds(o, [], new Set(), 90, Date.now()).map((h) => h.from);
    expect(from(await ops())).toEqual([ci.payload.checkInAt]);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    expect(from(await ops())).toEqual([]);
    const refused = { ...ci, status: 'FAILED', lastErrorCode: 'DUPLICATE', lastErrorDetails: { reason: 'ALREADY_CHECKED_IN' } } as OutboxOperation;
    expect(from([refused])).toEqual([]);
    expect(from([{ ...refused, lastErrorDetails: null }])).toEqual([ci.payload.checkInAt]);
  });
});

describe('mock server mirrors the server (attendance.service checkIn, phase-10-back-gaps ea4e753)', () => {
  function kvMem(seed: Record<string, string> = {}) {
    const m = new Map<string, string>(Object.entries(seed));
    return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v), removeItem: async (k: string) => void m.delete(k) };
  }
  const D = '2026-12-22';
  const at = new Date(2026, 11, 22, 10).toISOString();
  async function mock(attendance: Record<string, unknown>) {
    const state = { seq: 1, records: { customer: {}, visit: {}, attendance }, processed: {} };
    const api2 = createMockApi({ kv: kvMem({ 'mock-server-state-v2': JSON.stringify(state) }), platform: 'android', buildNumber: 5, isOnline: () => true, today: () => D, latencyMs: 0 });
    await api2.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
    let n = 0;
    const push = async (id: string) => (await api2.syncPush([{ operationId: `op-${++n}`, clientTime: at, entity: 'attendance', entityId: id, op: 'CREATE', payload: { id, date: D, checkInAt: at }, baseVersion: null }], { deviceTime: at })).results[0]!;
    return { api2, push };
  }
  const ph = { id: 'ph', date: D, source: 'LEAVE', statusCode: 'LEAVE', leaveTypeCode: 'CL', checkInAt: null, version: 2, _seq: 1 };
  it('same id as the own placeholder: accepted in place (version up, leave kept)', async () => {
    const { push } = await mock({ ph });
    const r = await push('ph');
    expect(r).toMatchObject({ status: 'ACCEPTED', serverVersion: 3, serverRecord: { id: 'ph', leaveTypeCode: 'CL' } });
  });
  it('a new id: accepted, the placeholder gets a tombstone, the leave is kept', async () => {
    const { api2, push } = await mock({ ph });
    expect(await push('new')).toMatchObject({ status: 'ACCEPTED', serverRecord: { id: 'new', leaveTypeCode: 'CL' } });
    const pulled = await api2.syncPull('attendance', null);
    expect(pulled.changes.find((c: { id: string }) => c.id === 'ph')).toMatchObject({ deleted: true });
  });
  it('a day with a check-in: DUPLICATE ALREADY_CHECKED_IN with the date and the day', async () => {
    const { push } = await mock({ done: { id: 'done', date: D, source: 'MOBILE', checkInAt: at, version: 1, _seq: 1 } });
    expect(await push('x')).toMatchObject({ status: 'REJECTED', error: { code: 'DUPLICATE', details: { reason: 'ALREADY_CHECKED_IN', date: D, dayId: 'done' } } });
  });
  it('code review H1 #4: the id of an own placeholder just removed (leave cancelled): revived in place, version up', async () => {
    const { api2, push } = await mock({ gone: { ...ph, id: 'gone', _deleted: true } });
    const r = await push('gone');
    expect(r).toMatchObject({ status: 'ACCEPTED', serverVersion: 3, serverRecord: { id: 'gone', checkInAt: at } });
    expect((r.serverRecord as Record<string, unknown>).leaveTypeCode).toBeUndefined();
    const pulled = await api2.syncPull('attendance', null);
    expect(pulled.changes.find((c: { id: string }) => c.id === 'gone')).toMatchObject({ deleted: false });
  });
  it('an id that is not an own placeholder of that date (another date): DUPLICATE without details', async () => {
    const { push } = await mock({ other: { ...ph, id: 'other', date: '2026-12-20' } });
    const r = await push('other');
    expect(r).toMatchObject({ status: 'REJECTED', error: { code: 'DUPLICATE' } });
    expect(r.error!.details).toBeUndefined();
  });
  it.each([['its own id', 'corr'], ['a new id', 'fresh']])('code review H1 #5: a day marked by a correction without times, %s: DUPLICATE MARKED_BY_CORRECTION', async (_n, id) => {
    const { push } = await mock({ corr: { id: 'corr', date: D, source: 'CORRECTION', statusCode: 'PRESENT', checkInAt: null, version: 1, _seq: 1 } });
    expect(await push(id)).toMatchObject({ status: 'REJECTED', error: { code: 'DUPLICATE', details: { reason: 'MARKED_BY_CORRECTION', date: D, dayId: 'corr' } } });
  });
});
