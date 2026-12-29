/**
 * Review of 6a1e12d (P11-C49): what becomes of the visit on the phone after handed-over work. (1) After "Seen" the
 * local copy is forgotten and the server's fetched again: a visit that left goes, one that came back is planned again.
 * (3) Before "Seen", a pull that brings the visit back replaces the local copy. (4) The sign-out question does not count
 * work the office already has. (5) Too many files: fixed on the visit. Cases Z1, Z2 and the limit are the reviewer's.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, repos, todayStr, useApp } from '../core/app';
import { completionRefusal } from '../core/sync/refusals';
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


const run2 = async () => { await actions.syncNow(true); await actions.syncNow(true); };
/** the server's delta says what became of the visit, once; a full pull (no cursor) says the same */
const serverPull = (id: string, change: { deleted: boolean; patch?: Record<string, unknown> }) => {
  const real = api.syncPull.bind(api);
  let told = false;
  const cursors: (string | null)[] = [];
  jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
    const r = await real(ds as never, cursor as never);
    if (ds !== 'visits') return r;
    cursors.push(cursor);
    const base = (await repos.visits.get(id)) as Record<string, unknown> | null;
    const rest = r.changes.filter((c) => c.id !== id);
    if (cursor && told) return { ...r, changes: rest };
    told = true;
    if (change.deleted) return { ...r, changes: cursor ? [...rest, { entity: 'visit', id, version: 9, deleted: true }] : rest };
    const orig = r.changes.find((c) => c.id === id)?.record ?? base ?? {};
    return { ...r, changes: [...rest, { entity: 'visit', id, version: 9, deleted: false, record: { ...orig, ...change.patch, id, version: 9 } }] };
  }) as never);
  return cursors;
};
describe('P11-C49 review of 6a1e12d', () => {
  it('Z1 the visit left (tombstone in the pull); Seen, all files sent; it is not on the phone any more', async () => {
    const id = await visitWork();
    serverHandsOver();
    serverPull(id, { deleted: true });
    useApp.setState({ online: true });
    await run2();
    expect((await repos.visits.get(id))?.status).toBe('COMPLETED'); // kept until Seen: the person still reads it
    for (const o of await opsOf(id)) await actions.markHandedOverSeen(o.operationId);
    expect((await engine.unsyncedOpsFor(id)).length).toBe(0);
    await run2();
    expect(await repos.visits.get(id)).toBeNull();
  });
  it('Z2 the visit came back to me (planned for me again); Seen; the phone shows it as planned', async () => {
    const id = await visitWork();
    serverHandsOver();
    serverPull(id, { deleted: false, patch: { status: 'PLANNED', checkInAt: null, checkOutAt: null, notes: null, outcome: null, outcomeCode: null } });
    useApp.setState({ online: true });
    await run2();
    for (const o of await opsOf(id)) await actions.markHandedOverSeen(o.operationId);
    await run2();
    expect((await repos.visits.get(id))?.status).toBe('PLANNED');
  });
  it('(3) before Seen: a pull that brings the visit back shows the server copy; the work stays under Sync', async () => {
    const id = await visitWork();
    serverHandsOver();
    serverPull(id, { deleted: false, patch: { status: 'PLANNED', checkInAt: null, checkOutAt: null, notes: null, outcome: null, outcomeCode: null } });
    useApp.setState({ online: true });
    await run2();
    // the cursor may have been past the change on the first sync (the push answered first): a full pull brings it
    await engine.refetchDataset('visits');
    await run2();
    expect([(await repos.visits.get(id))?.status, (await repos.visits.get(id))?.version]).toEqual(['PLANNED', 9]);
    expect((await opsOf(id)).length).toBe(2);
  });
  it('(4) the sign-out question leaves out work the office already has (its files are counted apart)', async () => {
    await visitWork();
    serverHandsOver();
    useApp.setState({ online: true });
    await run2();
    const w = await actions.pendingWork();
    expect(w.ops).toBe(0);
  });
  it('(5) a completion refused for too many photos or documents is fixed on the visit', () => {
    const op = (path: string) => ({ operationId: 'o', entity: 'visit', entityId: 'v', op: 'ACTION', action: 'complete', status: 'FAILED', payload: {}, lastErrorCode: 'VALIDATION_FAILED', lastErrorDetails: { issues: [{ path, code: 'too_big' }] } }) as never;
    expect(completionRefusal(op('payload.photoFileIds'), true)?.missing).toEqual(['photos_too_many']);
    expect(completionRefusal(op('documentFileIds'), true)?.missing).toEqual(['documents_too_many']);
    expect(completionRefusal(op('payload.customData.x'), true)).toBeNull();
  });
  it('(5) as the server really refuses it (message only, no issues): decided from the change itself', () => {
    const op = (payload: Record<string, unknown>) => ({ operationId: 'o', entity: 'visit', entityId: 'v', op: 'ACTION', action: 'complete', status: 'FAILED', payload, lastErrorCode: 'VALIDATION_FAILED', lastErrorMessage: 'payload.photoFileIds: Too big: expected array to have <=10 items', lastErrorDetails: null }) as never;
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);
    expect(completionRefusal(op({ photoFileIds: ids(12) }), true)?.missing).toEqual(['photos_too_many']);
    expect(completionRefusal(op({ photoFileIds: ids(10), documentFileIds: ids(6) }), true)?.missing).toEqual(['documents_too_many']);
    expect(completionRefusal(op({ photoFileIds: ids(10), documentFileIds: ids(5) }), true)).toBeNull();
  });
});
