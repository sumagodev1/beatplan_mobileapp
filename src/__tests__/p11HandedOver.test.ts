/**
 * P11-C49 (server 1ab8f41) on the phone: work on a visit handed to someone else meanwhile is answered CONFLICT
 * HANDED_OVER (permanent, no server copy). Every op is sent once (no endless retry), the visit's photos go up (the
 * visit stays the parent), nothing is offered for removal, "Seen" marks it read, and it leaves the phone only after the
 * server confirmed its files. Real migrations (node:sqlite), the real engine, outbox and file queue; the mock server.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, fileQueue, fileTransport, repos, todayStr, useApp } from '../core/app';
import { ApiError } from '../core/api/types';
import { parseHandoverConflicts } from '../core/fieldwork/handover';
import { canDiscard, retryUseless } from '../core/sync/refusals';
import { handedOver as handedOverOf, handedOverSeen } from '../core/sync/types';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { NewFileRef } from '../core/fieldwork/files';
import type { PushRequestItem, PushResult } from '../core/sync/types';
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

jest.setTimeout(60_000);
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
let n = 0;
const photo = (): NewFileRef => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, purpose: 'VISIT_PHOTO' as never, localUri: `file:///evidence/c49-${n}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });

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
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
});
afterEach(() => jest.restoreAllMocks());

const AT = '2026-12-29T05:00:00.000Z';
const handedOver = (op: PushRequestItem): PushResult => ({
  operationId: op.operationId,
  status: 'CONFLICT',
  error: { code: 'CONFLICT', message: 'Handed over', details: { reason: 'HANDED_OVER', permanent: true, toUserId: 'u-9', toUserName: 'Asha Rao', handedOverAt: '2026-12-29T05:00:00.000Z', conflictId: 'c-1' } } as never,
});


const visitWork = async () => {
  await actions.attendanceCheckIn(LOC);
  const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
  await actions.checkInVisit(planned.id, LOC);
  const p = photo();
  await actions.completeVisit(planned.id, 'ORDER', 'Owner wants the new price list', LOC, { photoFileIds: [p.id] }, [p]);
  return planned.id;
};
const serverHandsOver = () => {
  const real = api.syncPush.bind(api);
  const sent: string[] = [];
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
    const results: PushResult[] = [];
    // security review of part B: without the phone's clock the server never gives a visit back — always sent
    if (!Number.isFinite(Date.parse(String((meta as { deviceTime?: unknown } | undefined)?.deviceTime)))) sent.push('NO deviceTime');
    for (const op of operations) {
      sent.push(`${op.entity} ${op.action ?? op.op}`);
      results.push(op.entity === 'visit' ? handedOver(op) : (await real([op] as never, meta as never)).results[0]!);
    }
    return { results };
  }) as never);
  return sent;
};
const opsOf = async (id: string) => (await engine.listOperations()).filter((o) => o.entityId === id).sort((a, b) => a.seq - b.seq);

describe('P11-C49: work on a handed-over visit', () => {
  it('each op sent once, kept as handed over; not removable, no retry; the photo goes up', async () => {
    const id = await visitWork();
    const sent = serverHandsOver();
    const presign = jest.spyOn(fileTransport, 'presign');
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    expect(sent.filter((s) => s.startsWith('visit'))).toEqual(['visit check_in', 'visit complete']);
    expect(sent).not.toContain('NO deviceTime');
    const ops = await opsOf(id);
    expect(ops.every(handedOverOf)).toBe(true);
    expect(ops.some((o) => canDiscard(o) || !retryUseless(o))).toBe(false);
    // the visit's photo, sent once (named by the visit's own change, as usual)
    const mine = (await actions.evidenceFiles()).filter((f) => f.ownerEntityId === id);
    expect(mine.map((f) => f.status)).toEqual(['UPLOADED']);
    expect(presign.mock.calls.map((c) => c[0].fileId)).toEqual([mine[0]!.id]);
    expect(JSON.stringify((await opsOf(id)).map((o) => o.payload))).toContain(mine[0]!.id);
    expect((await actions.filesBehindRefusal()).size).toBe(0);
    // not seen yet: still something for the person
    expect((await engine.counts()).failed).toBe(2);
    // part B (71d5333): also a value the server cannot store gets this final answer — the phone keeps its own copy
    const local = await repos.visits.get(id);
    expect([local?.status, local?.notes]).toEqual(['COMPLETED', 'Owner wants the new price list']);
  });

  it('"Seen" with the files confirmed: it goes from the phone, logged', async () => {
    const id = await visitWork();
    serverHandsOver();
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    for (const o of await opsOf(id)) await actions.markHandedOverSeen(o.operationId);
    expect((await engine.unsyncedOpsFor(id)).length).toBe(0);
    expect((await opsOf(id)).map((o) => o.resolution)).toEqual(['DISCARDED', 'DISCARDED']);
    const log = (await repos.opLog.list(10)).filter((l) => l.entityId === id);
    expect(log.map((l) => l.kind)).toEqual(['HANDED_OVER_SEEN', 'HANDED_OVER_SEEN']);
    expect(log[0]!.details).toMatchObject({ details: { reason: 'HANDED_OVER', conflictId: 'c-1', seenAt: expect.any(String) } });
  });

  it('"Seen" before the photo is sent: it stays (not an issue any more) until the server confirmed the photo', async () => {
    const id = await visitWork();
    serverHandsOver();
    const upload = jest.spyOn(fileTransport, 'presign').mockRejectedValue(new ApiError('NETWORK_ERROR', 'down', true));
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    for (const o of await opsOf(id)) await actions.markHandedOverSeen(o.operationId);
    expect((await opsOf(id)).every(handedOverSeen)).toBe(true);
    expect((await engine.counts()).failed).toBe(0);
    expect((await actions.evidenceFiles()).filter((f) => f.ownerEntityId === id).map((f) => f.status)).toEqual(['PENDING_UPLOAD']);
    upload.mockRestore();
    await actions.syncNow(true);
    await fileQueue.run({ force: true });
    await actions.syncNow(true);
    expect((await actions.evidenceFiles()).filter((f) => f.ownerEntityId === id).map((f) => f.status)).toEqual(['UPLOADED']);
    expect((await engine.unsyncedOpsFor(id)).length).toBe(0);
  });

  it('the visit given back to the person: a normal ACCEPTED, nothing kept', async () => {
    const id = await visitWork();
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    expect((await engine.unsyncedOpsFor(id)).length).toBe(0);
    expect((await opsOf(id)).every((o) => o.status === 'SYNCED' && !o.resolution)).toBe(true);
  });

  it('the list of the server: only the rows that parse, first page', async () => {
    const row = { id: 'k1', visitId: 'v1', customerId: 'c1', customerName: 'Shree Traders', plannedDate: '2026-12-29', submittedBy: { id: 'u1', name: 'Me' }, heldBy: { id: 'u9', name: 'Asha Rao' }, handedOverBy: null, handedOverAt: AT, cause: 'AFTER_HANDOVER', refusal: null, op: 'ACTION', action: 'complete', clientTime: AT, workedAt: AT, receivedAt: AT, payload: null, payloadHidden: true, positionsRemoved: true, files: [] };
    expect(parseHandoverConflicts([row, { id: 'broken' }])).toEqual([expect.objectContaining({ id: 'k1', customerName: 'Shree Traders', cause: 'AFTER_HANDOVER' })]);
    expect(parseHandoverConflicts([{ ...row, cause: 'SOMETHING_NEW' }])![0]!.cause).toBeNull();
    expect(parseHandoverConflicts('x')).toBeNull();
    useApp.setState({ online: true });
    expect((await actions.handoverConflicts()).cached?.data).toEqual([]);
  });

  // Security review of part B: malformed values get a final answer instead of "retry" — the phone keeps its copy
  // (a REJECTED one is covered in p11HandoverOrder).
  it.each([
    ['CONFLICT permanent, no server copy', (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'CONFLICT', error: { code: 'CONFLICT', message: 'x', details: { reason: 'MALFORMED', permanent: true } } as never })],
  ])('a final answer %s: nothing of the visit is thrown away on the phone', async (_n, answer) => {
    const id = await visitWork();
    const real = api.syncPush.bind(api);
    jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => ({
      results: await Promise.all(operations.map(async (op) => (op.entity === 'visit' && op.action === 'complete' ? answer(op) : (await real([op] as never, meta as never)).results[0]!))),
    })) as never);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    const complete = (await opsOf(id)).find((o) => o.action === 'complete')!;
    expect([complete.status, complete.resolution]).toEqual(['FAILED', null]);
    expect((await repos.visits.get(id))?.status).toBe('COMPLETED');
    // its own photo (a visit given back by an earlier case is planned again and may be this one, with older files)
    const own = (complete.payload.photoFileIds as string[])[0];
    expect((await actions.evidenceFiles()).filter((f) => f.id === own).map((f) => f.status)).toEqual(['PENDING_UPLOAD']);
  });
});
