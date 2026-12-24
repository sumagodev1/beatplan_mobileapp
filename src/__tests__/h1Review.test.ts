/**
 * Code review H1 (PHASE10_CODE_REVIEW3 "H1 fix"), on the real migrations (node:sqlite stand-in), the real sync engine,
 * the real outbox store and the mock server:
 *  #1 an unplanned visit made offline after an offline check-in: its check-in / completion wait for the day's check-in
 *     (a temporary error, a DUPLICATE and re-key, an app kill in between), and a phone already stuck (visit refused
 *     ATTENDANCE_REQUIRED, completion INVALID_TRANSITION) is repaired once the day has a check-in — once, no loop; a
 *     check-in refused for good leaves a clear state that an approved correction lifts.
 *  #5 a day marked present by a correction without times: stored, refused on the phone, final at once, learnt by the pull.
 *  #6 the app's buffer holds a day's points while its check-in waits / a correction is possible; not once rejected.
 *  #7 a check-out saved while the check-in moves to a new id goes on the new id (both orders).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, repos, setGpsStoreForTests, todayStr, useApp } from '../core/app';
import { MemorySampleStore } from '../core/tracking/buffer';
import { MOCK_DECIDE_CORRECTION_KEY, MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import { attendanceRefused } from '../core/sync/dayCheckIn';
import type { OutboxOperation, PushRequestItem, PushResult } from '../core/sync/types';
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

const ops = () => engine.listOperations();
const db = () => getDb();
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
const label = (o: Pick<OutboxOperation, 'entity' | 'op' | 'action' | 'payload'>) =>
  `${o.entity} ${o.action ?? o.op}${o.entity === 'attendance' && o.op === 'UPDATE' && (o.payload as { checkOut?: unknown }).checkOut ? ':check_out' : ''}`;

/**
 * The real mock server behind a spy: `first` answers the FIRST attendance CREATE (then the real mock decides); `visitAnswer`
 * may answer a visit op instead of the mock. `log` = what the server answered, in order.
 */
function server(first: ((op: PushRequestItem) => PushResult | null) | null = null, visitAnswer: ((op: PushRequestItem) => PushResult | null) | null = null) {
  const real = api.syncPush.bind(api);
  const log: string[] = [];
  const sent: PushRequestItem[] = [];
  let firstDone = false;
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
    const results: PushResult[] = [];
    for (const op of operations) {
      sent.push(op);
      let r: PushResult | null = null;
      if (!firstDone && first && op.entity === 'attendance' && op.op === 'CREATE') {
        firstDone = true;
        r = first(op);
      }
      if (!r && visitAnswer && op.entity === 'visit') r = visitAnswer(op);
      r ??= (await real([op] as never, meta as never)).results[0]!;
      const reason = (r.error?.details as { reason?: string } | undefined)?.reason;
      log.push(`${label(op as never)} -> ${r.status}${r.error && r.status !== 'RETRYABLE_FAILURE' ? ` ${r.error.code}${reason ? `/${reason}` : ''}` : ''}`);
      results.push(r);
    }
    return { results };
  }) as never);
  return { log, sent, real };
}
const retryable = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } });
const duplicate = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE', message: 'Record already exists' } });

/** Offline: check in, add a visit on the spot, check in to it and complete it. */
async function offlineDay() {
  await actions.attendanceCheckIn(LOC);
  const customer = (await repos.customers.list())[0]!;
  const visitId = await actions.createUnplannedVisit(customer.id);
  await actions.checkInVisit(visitId, { ...LOC, lat: customer.lat ?? LOC.lat, lng: customer.lng ?? LOC.lng });
  await actions.completeVisit(visitId, 'ORDER', 'done', { ...LOC, lat: customer.lat ?? LOC.lat, lng: customer.lng ?? LOC.lng });
  return { visitId };
}
/** One sync run as the app makes it (`force`: the person tapped Sync now — no wait for the backoff). */
async function sync(force = true) {
  useApp.setState({ online: true });
  await actions.syncNow(force);
}
const visitOps = async (visitId: string) => (await ops()).filter((o) => o.entityId === visitId).sort((a, b) => a.seq - b.seq);
async function serverVisit(real: typeof api.syncPull, visitId: string) {
  const pulled = await real('visits', null);
  return pulled.changes.find((c) => c.id === visitId)?.record as Record<string, unknown> | undefined;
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
  await d.runAsync("DELETE FROM field_records WHERE entity = 'attendance_correction'", []);
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
});
afterEach(() => jest.restoreAllMocks());

describe('#1 the visit actions wait for the day\'s check-in still on the phone', () => {
  it('the reviewer\'s case: the check-in answered a temporary error once — the visit waits and then goes, all accepted', async () => {
    const { visitId } = await offlineDay();
    const { log } = server(retryable);
    const realPull = api.syncPull.bind(api);
    await sync(false);
    // first run: the check-in failed for now; the visit was created, its check-in and completion wait (never refused)
    expect(log).toEqual(['attendance CREATE -> RETRYABLE_FAILURE', 'visit CREATE -> ACCEPTED']);
    expect((await visitOps(visitId)).map((o) => o.status)).toEqual(['SYNCED', 'QUEUED', 'QUEUED']);
    await sync();
    expect(log.slice(2)).toEqual(['attendance CREATE -> ACCEPTED', 'visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']);
    expect((await visitOps(visitId)).every((o) => o.status === 'SYNCED')).toBe(true);
    expect((await serverVisit(realPull, visitId))?.completedAt).toBeTruthy();
  });

  it('the reviewer\'s case with DUPLICATE: the check-in goes again under a new id, then the visit — all accepted', async () => {
    const { visitId } = await offlineDay();
    const { log } = server(duplicate);
    await sync();
    expect(log).toEqual(['attendance CREATE -> REJECTED DUPLICATE', 'visit CREATE -> ACCEPTED']);
    expect((await visitOps(visitId)).map((o) => o.status)).toEqual(['SYNCED', 'QUEUED', 'QUEUED']);
    await sync();
    expect(log.slice(2)).toEqual(['attendance CREATE -> ACCEPTED', 'visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']);
    const all = await ops();
    expect(all.every((o) => o.status === 'SYNCED')).toBe(true);
    const ci = all.find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    expect(ci.lastErrorDetails ?? null).toBeNull();
  });

  it.each([['a temporary error', retryable], ['DUPLICATE', duplicate]])('%s, the app killed in between (mid-send): nothing lost, sent in order', async (_n, first) => {
    const { visitId } = await offlineDay();
    const { log } = server(first);
    await sync(false);
    // killed while the visit check-in was on its way: SYNCING on the disk; the next start puts it back in the queue
    const checkIn = (await visitOps(visitId))[1]!;
    await (await db()).runAsync("UPDATE outbox SET status = 'SYNCING' WHERE operation_id = ?", [checkIn.operationId]);
    await engine.recoverAfterRestart();
    expect((await visitOps(visitId)).map((o) => o.status)).toEqual(['SYNCED', 'QUEUED', 'QUEUED']);
    await sync();
    expect(log.slice(2)).toEqual(['attendance CREATE -> ACCEPTED', 'visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']);
    expect((await ops()).every((o) => o.status === 'SYNCED')).toBe(true);
  });

  it('a visit that needs no attendance (policy requireAttendance false) does not wait for the check-in', async () => {
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ bootstrap: { ...boot, policy: { ...boot.policy, visit: { ...(boot.policy?.visit ?? {}), requireAttendance: false } } } as never });
    try {
      const { visitId } = await offlineDay();
      const { log } = server(retryable);
      await sync();
      expect(log[0]).toBe('attendance CREATE -> RETRYABLE_FAILURE');
      expect(log).toContain('visit check_in -> ACCEPTED');
      expect((await visitOps(visitId)).every((o) => o.status === 'SYNCED')).toBe(true);
    } finally {
      useApp.setState({ bootstrap: boot });
    }
  });
});

describe('#1 repair: a visit already refused ATTENDANCE_REQUIRED goes again once the day has a check-in', () => {
  /** The state an older build left: the visit's check-in refused for good, its completion refused as an invalid step. */
  async function stuck() {
    const day = await offlineDay();
    const [, checkIn, complete] = await visitOps(day.visitId);
    const d = await db();
    await d.runAsync("UPDATE outbox SET status='FAILED', last_error_code='FORBIDDEN', last_error_details=? WHERE operation_id=?", [JSON.stringify({ reason: 'ATTENDANCE_REQUIRED', permanent: true }), checkIn!.operationId]);
    await d.runAsync("UPDATE outbox SET status='FAILED', last_error_code='INVALID_TRANSITION', last_error_details=NULL WHERE operation_id=?", [complete!.operationId]);
    return { ...day, checkIn: checkIn!, complete: complete! };
  }

  it('the check-in is accepted: the refused check-in and the completion go again, in order, and are accepted', async () => {
    const { visitId, checkIn, complete } = await stuck();
    const { log } = server();
    await sync(); // the day's check-in and the visit reach the server; then the repair queues the two again
    await sync();
    expect(log).toEqual(['attendance CREATE -> ACCEPTED', 'visit CREATE -> ACCEPTED', 'visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']);
    const after = await visitOps(visitId);
    expect(after.map((o) => o.status)).toEqual(['SYNCED', 'SYNCED', 'SYNCED']);
    // sent again under NEW operation ids (harmless: the server records only applied operations)
    expect(after[1]!.operationId).not.toBe(checkIn.operationId);
    expect(after[2]!.operationId).not.toBe(complete.operationId);
    expect(after[2]!.dependsOn).toBe(after[1]!.operationId);
  });

  it('once per check-in: refused ATTENDANCE_REQUIRED again, it is not sent again by itself (no loop); the completion stays held', async () => {
    const { visitId, checkIn, complete } = await stuck();
    const again = (op: PushRequestItem): PushResult | null =>
      op.action === 'check_in' ? { operationId: op.operationId, status: 'REJECTED', error: { code: 'FORBIDDEN', message: 'x', details: { reason: 'ATTENDANCE_REQUIRED', permanent: true } } } : null;
    const { log } = server(null, again);
    for (let i = 0; i < 4; i++) await sync();
    expect(log.filter((l) => l.startsWith('visit check_in'))).toEqual(['visit check_in -> REJECTED FORBIDDEN/ATTENDANCE_REQUIRED']);
    expect(log.filter((l) => l.startsWith('visit complete'))).toEqual([]); // held behind it, never sent to be refused
    const [, ci, done] = await visitOps(visitId);
    expect(ci).toMatchObject({ status: 'FAILED' });
    expect(ci!.operationId).not.toBe(checkIn.operationId);
    expect(attendanceRefused(ci!)).toBe(true);
    expect(typeof (ci!.lastErrorDetails as { retriedFor?: unknown }).retriedFor).toBe('string');
    expect(done).toMatchObject({ status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED', dependsOn: ci!.operationId });
    expect(done!.operationId).not.toBe(complete.operationId);
  });

  it('a check-in refused for good (day closed): a clear state — then an approved correction gives the day a check-in and the visit goes', async () => {
    const { visitId } = await offlineDay();
    const closed = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: 'closed', details: { reason: 'DAY_CLOSED', date: (op.payload as { date: string }).date } } });
    const { log, real } = server(closed);
    await sync();
    expect(log).toEqual(['attendance CREATE -> REJECTED INVALID_TRANSITION/DAY_CLOSED', 'visit CREATE -> ACCEPTED', 'visit check_in -> REJECTED FORBIDDEN/ATTENDANCE_REQUIRED']);
    let [, ci, done] = await visitOps(visitId);
    expect(attendanceRefused(ci!)).toBe(true);
    expect(done).toMatchObject({ status: 'FAILED', lastErrorCode: 'DEPENDENCY_REFUSED' });
    await sync();
    expect(log).toHaveLength(3); // nothing more is sent while the day has no check-in
    // the person asks for a correction with the phone's time (it is sent although the check-in was refused: it fixes
    // that day); the manager approves it (the mock applies it to the day, as attendance-corrections.service does)
    const create = (await ops()).find((o) => o.entity === 'attendance' && o.op === 'CREATE')!;
    const p = create.payload as { date: string; checkInAt: string };
    const corr = await actions.requestCorrection({ date: p.date, kind: 'MISSED_CHECK_IN', requestedCheckInAt: p.checkInAt, reasonCode: 'FORGOT_CHECK_IN' });
    await sync();
    expect(log[3]).toBe('attendance_correction CREATE -> ACCEPTED');
    await AsyncStorage.setItem(MOCK_DECIDE_CORRECTION_KEY, JSON.stringify([{ id: corr, status: 'APPROVED' }]));
    await sync(); // pulls the corrected day; the repair queues the visit again
    await sync();
    expect(log.slice(4)).toEqual(['visit check_in -> ACCEPTED', 'visit complete -> ACCEPTED']);
    void real;
    [, ci, done] = await visitOps(visitId);
    expect([ci!.status, done!.status]).toEqual(['SYNCED', 'SYNCED']);
  });
});

describe('#7 a check-out saved while the check-in moves to a new id', () => {
  it('saved before the re-key transaction reads the list: it moves with the check-in and is accepted on the new id', async () => {
    await actions.attendanceCheckIn(LOC);
    const { log, sent } = server(duplicate);
    await sync();
    const old = (await ops()).find((o) => o.op === 'CREATE')!.entityId;
    // the re-key waits for its transaction; the person checks out just then
    const deps = (engine as unknown as { deps: { transaction: <T>(f: () => Promise<T>) => Promise<T> } }).deps;
    const tx = deps.transaction;
    let once = true;
    deps.transaction = async (f) => {
      if (once) {
        once = false;
        await actions.attendanceCheckOut(LOC);
      }
      return tx(f);
    };
    try {
      await sync();
    } finally {
      deps.transaction = tx;
    }
    expect(log).toEqual(['attendance CREATE -> REJECTED DUPLICATE', 'attendance CREATE -> ACCEPTED', 'attendance UPDATE:check_out -> ACCEPTED']);
    const all = await ops();
    expect(all.every((o) => o.status === 'SYNCED')).toBe(true);
    const ids = new Set(all.map((o) => o.entityId));
    expect(ids.size).toBe(1);
    expect(ids.has(old)).toBe(false);
    expect(sent.filter((o) => o.op === 'UPDATE').map((o) => o.entityId)).toEqual([...ids]);
  });

  it('the check-out read the day before the re-key and writes after it: written on the new id (read inside its transaction)', async () => {
    await actions.attendanceCheckIn(LOC);
    const { log } = server(duplicate);
    await sync();
    const old = (await ops()).find((o) => o.op === 'CREATE')!.entityId;
    // the first read of the day (before the position wait) sees the old id; the re-key runs right after it
    const real = actions.workingDay.bind(actions);
    jest.spyOn(actions, 'workingDay').mockImplementationOnce(async () => {
      const w = await real();
      await engine.syncNow({ pull: false });
      return w;
    });
    await actions.attendanceCheckOut(LOC);
    const all = await ops();
    const out = all.find((o) => o.op === 'UPDATE')!;
    expect(out.entityId).not.toBe(old);
    expect(out.entityId).toBe(all.find((o) => o.op === 'CREATE')!.entityId);
    await sync();
    expect(log.at(-1)).toBe('attendance UPDATE:check_out -> ACCEPTED');
    expect((await ops()).every((o) => o.status === 'SYNCED')).toBe(true);
  });
});

describe('#5 a day marked present by a correction without times', () => {
  const correctionRow = (date: string) => ({
    entity: 'attendance', id: 'corr-day', version: 1, deleted: false,
    record: { id: 'corr-day', date, userId: useApp.getState().bootstrap!.user.id, checkInAt: null, checkOutAt: null, source: 'CORRECTION', statusCode: 'PRESENT', statusCodes: ['PRESENT'], version: 1 },
  });
  const today = () => todayStr();

  it('pulled, it is stored (never taken for a placeholder) and a check-in over it is refused on the phone with its reason', async () => {
    await repos.applier.applyChanges('attendance', [correctionRow(today())] as never);
    expect((await repos.attendance.forDate(today(), useApp.getState().bootstrap!.user.id))!.id).toBe('corr-day');
    await expect(actions.attendanceCheckIn(LOC)).rejects.toMatchObject({ details: { reason: 'MARKED_BY_CORRECTION', dayId: 'corr-day' } });
    expect(await ops()).toEqual([]);
  });

  it('the server answers MARKED_BY_CORRECTION: final at once (no new id, no loop), the only copy kept', async () => {
    await actions.attendanceCheckIn(LOC);
    const marked = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'DUPLICATE', message: 'marked', details: { reason: 'MARKED_BY_CORRECTION', date: (op.payload as { date: string }).date, dayId: 'corr-day' } } });
    const { log } = server(marked);
    await sync();
    await sync();
    expect(log.filter((l) => l.startsWith('attendance CREATE'))).toEqual(['attendance CREATE -> REJECTED DUPLICATE/MARKED_BY_CORRECTION']);
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    expect(ci).toMatchObject({ status: 'FAILED', lastErrorDetails: { reason: 'MARKED_BY_CORRECTION' } });
  });

  it('a check-in refused DUPLICATE learns from the attendance pull that the day was marked by a correction', async () => {
    await actions.attendanceCheckIn(LOC);
    const ci = (await ops()).find((o) => o.op === 'CREATE')!;
    await (await db()).runAsync("UPDATE outbox SET status='FAILED', last_error_code='DUPLICATE', last_error_details=NULL WHERE operation_id=?", [ci.operationId]);
    await repos.applier.applyChanges('attendance', [correctionRow(today())] as never);
    const after = (await ops()).find((o) => o.operationId === ci.operationId)!;
    expect(after.lastErrorDetails).toMatchObject({ reason: 'MARKED_BY_CORRECTION', dayId: 'corr-day' });
    expect((await (await db()).getAllAsync<{ id: string }>('SELECT id FROM attendance WHERE date = ? ORDER BY id', [today()])).map((r) => r.id)).toEqual(['corr-day', ci.entityId].sort());
  });
});

describe('#6 the points of each day wait on the phone (real outbox, the app\'s buffer)', () => {
  it('a check-in on the phone holds its day; refused for good it holds for the correction; rejected, still held while a new request is allowed (H5 R1)', async () => {
    const mem = new MemorySampleStore();
    setGpsStoreForTests(mem);
    try {
      await actions.attendanceCheckIn(LOC);
      const ci = (await ops()).find((o) => o.op === 'CREATE')!;
      useApp.setState({ online: true });
      jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[]) => ({ results: operations.map((o) => ({ operationId: o.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } })) })) as never);
      await actions.uploadGps(true);
      expect((await mem.getState()).holds).toMatchObject([{ from: ci.payload.checkInAt, until: null, reason: 'CHECK_IN' }]);
      await (await db()).runAsync("UPDATE outbox SET status='FAILED', last_error_code='INVALID_TRANSITION', last_error_details=? WHERE operation_id=?", [JSON.stringify({ reason: 'DAY_CLOSED', date: ci.payload.date }), ci.operationId]);
      await actions.uploadGps(true);
      expect((await mem.getState()).holds).toMatchObject([{ from: ci.payload.checkInAt, reason: 'CORRECTION' }]);
      // the correction with its time is rejected (stored as the corrections list brings it): today a new request is
      // still allowed, so the points still wait (H5 R1; an approval releases them through the day the attendance pull
      // brings: h1Recheck.test.tsx P2; the end of the correction window: h5Round6.test.tsx)
      await repos.fieldRecords.put({ entity: 'attendance_correction', id: 'c1', dataset: 'corrections', version: 2, record: { id: 'c1', date: ci.payload.date, status: 'REJECTED', requested: { checkInAt: ci.payload.checkInAt } } });
      await actions.uploadGps(true);
      expect((await mem.getState()).holds).toMatchObject([{ from: ci.payload.checkInAt, reason: 'CORRECTION' }]);
    } finally {
      setGpsStoreForTests(null);
    }
  });
});
