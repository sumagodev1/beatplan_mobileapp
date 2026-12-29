/**
 * Review of 6a1e12d (P11-C49): what becomes of the visit on the phone after handed-over work. (1) After "Seen" the
 * local copy is forgotten and the server's fetched again: a visit that left goes, one that came back is planned again.
 * (3) Before "Seen", a pull that brings the visit back replaces the local copy. (4) The sign-out question does not count
 * work the office already has. (5) Too many files: fixed on the visit. Cases Z1, Z2 and the limit are the reviewer's.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { visitFormDraftKey, fileQueue, fileTransport, actions, api, engine, repos, todayStr, useApp } from '../core/app';
import { completionRefusal } from '../core/sync/refusals';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { NewFileRef } from '../core/fieldwork/files';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { ApiError } from '../core/api/types';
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

const BACK = { status: 'PLANNED', checkInAt: null, checkOutAt: null, completedAt: null, notes: null, outcome: null, outcomeCode: null };
/** the visit handed over, both changes answered, then back with me in the pull (before "Seen") */
const cameBack = async (failPhoto = false) => {
  const id = await visitWork();
  const push = serverHandsOver();
  if (failPhoto) jest.spyOn(fileTransport, 'presign').mockRejectedValue(new ApiError('NETWORK_ERROR', 'down', true));
  const cursors = serverPull(id, { deleted: false, patch: BACK });
  useApp.setState({ online: true });
  await run2();
  await engine.refetchDataset('visits');
  await run2();
  expect((await repos.visits.get(id))?.status).toBe('PLANNED');
  return { id, push, cursors };
};
const pullAgain = async () => { await engine.refetchDataset('visits'); await run2(); };
describe('review 3d78a62', () => {
  it('Y1 a new offline check-in on the visit that came back: a full pull does not overwrite it, before or after Seen of the old work', async () => {
    const { id } = await cameBack();
    useApp.setState({ online: false });
    await actions.checkInVisit(id, LOC);
    expect((await repos.visits.get(id))?.status).toBe('IN_PROGRESS');
    const fresh = (await opsOf(id)).at(-1)!;
    expect([fresh.status, fresh.baseVersion, fresh.dependsOn ?? null]).toEqual(['QUEUED', 9, null]);
    // the push cannot be answered yet; the pull runs and brings the visit
    jest.spyOn(api, 'syncPush').mockImplementation((async (ops: PushRequestItem[]) => ({ results: ops.map((o) => ({ operationId: o.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } })) })) as never);
    useApp.setState({ online: true });
    await pullAgain();
    expect((await repos.visits.get(id))?.status).toBe('IN_PROGRESS');
    for (const o of (await opsOf(id)).slice(0, 2)) await actions.markHandedOverSeen(o.operationId);
    expect((await repos.visits.get(id))?.status).toBe('IN_PROGRESS');
    await pullAgain();
    expect((await repos.visits.get(id))?.status).toBe('IN_PROGRESS');
    expect((await opsOf(id)).filter((o) => o.status !== 'SYNCED').map((o) => [o.action, o.status])).toEqual([['check_in', 'QUEUED']]);
  });
  it.each(['QUEUED', 'SYNCING', 'CONFLICT', 'BLOCKED_BY_POLICY', 'FAILED'])('Y2 one other change of the visit in %s: the local copy stays', async (status) => {
    const { id } = await cameBack();
    useApp.setState({ online: false });
    await actions.checkInVisit(id, LOC);
    const fresh = (await opsOf(id)).at(-1)!;
    await (await getDb()).runAsync('UPDATE outbox SET status = ?, last_error_code = ? WHERE operation_id = ?', [status, status === 'QUEUED' || status === 'SYNCING' ? null : 'CONFLICT', fresh.operationId]);
    const rec = { ...((await repos.visits.get(id)) as object), ...BACK, id, version: 10 };
    await repos.applier.applyChanges('visits', [{ entity: 'visit', id, version: 10, deleted: false, record: rec }] as never);
    expect((await repos.visits.get(id))?.status).toBe('IN_PROGRESS');
  });
  it('Y3 the unsent photo of the old work: kept, waits, and goes after the copy was replaced', async () => {
    const { id } = await cameBack(true);
    const mine = async () => (await actions.evidenceFiles()).filter((f) => f.ownerEntityId === id && !f.localUri.includes('zzz')).at(-1)!;
    expect((await mine()).status).toBe('PENDING_UPLOAD');
    const f = await mine();
    (fileTransport.presign as jest.Mock).mockRestore();
    await fileQueue.run({ force: true });
    expect((await actions.evidenceFiles()).find((x) => x.id === f.id)!.status).toBe('UPLOADED');
  });
  it('Y4 a form draft and a completion draft with a photo of the visit stay', async () => {
    const id = await visitWork();
    const draftPhoto = photo();
    await actions.saveDraft(visitFormDraftKey(id, 'visit_form'), { a: 'typed' }, []);
    await actions.saveDraft(`draft:visit:complete:${id}`, { notes: 'typed too' }, [draftPhoto]);
    serverHandsOver();
    serverPull(id, { deleted: false, patch: BACK });
    useApp.setState({ online: true });
    await run2(); await pullAgain();
    expect((await repos.visits.get(id))?.status).toBe('PLANNED');
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'typed' });
    for (const o of await opsOf(id)) await actions.markHandedOverSeen(o.operationId);
    await run2();
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'typed' });
    expect((await actions.loadDraft(`draft:visit:complete:${id}`))?.files?.length).toBe(1);
  });
  it('Y5 the new check-in is accepted: old work still listed, the visit as the server answered', async () => {
    const { id } = await cameBack();
    useApp.setState({ online: false });
    await actions.checkInVisit(id, LOC);
    jest.spyOn(api, 'syncPush').mockImplementation((async (ops: PushRequestItem[]) => ({ results: ops.map((o) => ({ operationId: o.operationId, status: 'ACCEPTED', serverVersion: 11 })) })) as never);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    console.log('Y5', JSON.stringify((await opsOf(id)).map((o) => [o.action, o.status])), (await repos.visits.get(id))?.status, (await repos.visits.get(id))?.version);
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['FAILED', 'FAILED', 'SYNCED']);
  });
  it('Y6 follow-up asked in the old work: still said on the planned visit?', async () => {
    const id = await visitWork();
    await repos.visits.setExtras(id, { ...(await repos.visits.extras(id)), _followUpRequested: { type: 'TASK', dueDate: '2027-01-05', at: 'x' } });
    serverHandsOver();
    serverPull(id, { deleted: false, patch: BACK });
    useApp.setState({ online: true });
    await run2(); await pullAgain();
    console.log('Y6', (await repos.visits.get(id))?.status, JSON.stringify((await repos.visits.extras(id))._followUpRequested));
  });
  it('Y7 the new completion with its own follow-up was accepted, the old work not yet Seen: the next pull keeps the new request', async () => {
    const { id } = await cameBack();
    useApp.setState({ online: false });
    await actions.checkInVisit(id, LOC);
    await actions.completeVisit(id, 'ORDER', 'second time', LOC, { followUp: { kind: 'TASK', date: '2027-01-08' } as never }, []);
    expect((await repos.visits.extras(id))._followUpRequested).toBeTruthy();
    jest.spyOn(api, 'syncPush').mockImplementation((async (ops: PushRequestItem[]) => ({ results: ops.map((o) => ({ operationId: o.operationId, status: 'ACCEPTED', serverVersion: 11 })) })) as never);
    const rec = { ...((await repos.visits.get(id)) as object), id, version: 12 };
    useApp.setState({ online: true });
    await run2();
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['FAILED', 'FAILED', 'SYNCED', 'SYNCED']);
    await repos.applier.applyChanges('visits', [{ entity: 'visit', id, version: 12, deleted: false, record: rec }] as never);
    expect((await repos.visits.extras(id))._followUpRequested).toBeTruthy();
  });
});
