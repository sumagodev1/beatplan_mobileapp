/**
 * P11-M71: a draft typed for a visit that left this phone. The Sync centre's hand-over card lists it (which visit, who
 * has it now when known, started but not sent); Open is read only, Discard is asked first; never sent and never
 * deleted by itself; when the visit comes back the draft is the visit's again. Gone (tombstone, full load), seen
 * (handed-over work settled: the name), back again, offline discard, sign-out.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, fileQueue, repos, todayStr, useApp, visitFormDraftKey } from '../core/app';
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

jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});

jest.setTimeout(60_000);
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
let n = 0;
const photo = (): NewFileRef => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, purpose: 'VISIT_PHOTO' as never, localUri: `file:///evidence/left-${n}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });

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
  await engine.whenIdle(15_000);
  const d = await getDb();
  await d.runAsync('DELETE FROM outbox', []);
  await d.runAsync('DELETE FROM attendance', []);
  await d.runAsync("DELETE FROM field_records WHERE entity IN ('form_draft', 'visit_left')", []);
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
});
afterEach(() => jest.restoreAllMocks());

const planned = async () => {
  await actions.attendanceCheckIn(LOC);
  return (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
};
const typeForm = (id: string) => actions.saveDraft(visitFormDraftKey(id, 'visit_form'), { a: 'half typed' }, []);
const HANDED = { reason: 'HANDED_OVER', permanent: true, toUserId: 'u-9', toUserName: 'Asha Rao', handedOverAt: '2026-12-29T05:00:00.000Z', conflictId: 'c-1' };
const handedOver = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'CONFLICT', error: { code: 'CONFLICT', message: 'x', details: HANDED } as never });
const server = (answer: (op: PushRequestItem) => PushResult) => {
  if (jest.isMockFunction(api.syncPush)) (api.syncPush as unknown as jest.SpyInstance).mockRestore();
  const real = api.syncPush.bind(api);
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => ({
    results: await Promise.all(operations.map(async (op) => (op.entity === 'visit' ? answer(op) : (await real([op] as never, meta as never)).results[0]!))),
  })) as never);
};
/** the visit is somebody else's: a full load leaves it out, an incremental pull sends its tombstone */
const gone = (ids: string[]) => {
  if (jest.isMockFunction(api.syncPull)) (api.syncPull as unknown as jest.SpyInstance).mockRestore();
  const real = api.syncPull.bind(api);
  jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
    const r = await real(ds as never, cursor as never);
    if (ds !== 'visits') return r;
    const kept = r.changes.filter((c) => !ids.includes(c.id));
    return { ...r, changes: cursor ? [...kept, ...ids.map((id) => ({ entity: 'visit', id, version: 99, deleted: true }))] : kept };
  }) as never);
};
const back = () => {
  if (jest.isMockFunction(api.syncPull)) (api.syncPull as unknown as jest.SpyInstance).mockRestore();
};
const sync = async () => { useApp.setState({ online: true }); await actions.syncNow(true); };

describe('a draft of a visit that left the phone', () => {
  it('gone by a tombstone: listed without a name (form, started, not sent), never sent, never deleted by itself', async () => {
    const v = await planned();
    await typeForm(v.id);
    const push = jest.spyOn(api, 'syncPush');
    gone([v.id]);
    await sync(); await sync(); await sync();
    expect(await repos.visits.get(v.id)).toBeNull();
    const left = await actions.leftVisitDrafts();
    expect(left).toEqual([expect.objectContaining({ visitId: v.id, draftKey: visitFormDraftKey(v.id, 'visit_form'), kind: 'form', formKey: 'visit_form', toUserName: null, plannedDate: v.plannedDate })]);
    expect(left[0]!.customerName).toEqual(expect.any(String));
    expect(push.mock.calls.flatMap((c) => c[0]).filter((o) => o.entityId === v.id)).toHaveLength(0);
    expect(await actions.pruneDeadDrafts()).toBe(0);
    expect((await actions.loadDraft(visitFormDraftKey(v.id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
    const open = await actions.leftVisitDraft(left[0]!.draftKey);
    expect(open?.values).toEqual({ a: 'half typed' });
  });
  it('gone by the full load (resetRequired): listed too', async () => {
    const v = await planned();
    await typeForm(v.id);
    if (jest.isMockFunction(api.syncPull)) (api.syncPull as unknown as jest.SpyInstance).mockRestore();
    const real = api.syncPull.bind(api);
    let reset = false;
    jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
      if (ds === 'visits' && cursor && !reset) { reset = true; return { changes: [], nextCursor: '', hasMore: false, resetRequired: true }; }
      const r = await real(ds as never, cursor as never);
      return ds === 'visits' ? { ...r, changes: r.changes.filter((c) => c.id !== v.id) } : r;
    }) as never);
    await sync();
    expect(reset).toBe(true);
    expect(await repos.visits.get(v.id)).toBeNull();
    expect((await actions.leftVisitDrafts()).map((d) => d.visitId)).toEqual([v.id]);
  });
  it('seen: handed-over work settled — listed with who has the visit now; the completion draft too', async () => {
    const v = await planned();
    await actions.checkInVisit(v.id, LOC);
    await typeForm(v.id);
    await actions.saveDraft(`visit:complete:${v.id}`, { notes: 'typed for complete' }, [photo()]);
    server(handedOver);
    gone([v.id]);
    await sync(); await sync();
    expect(await actions.leftVisitDrafts()).toEqual([]); // still on the phone: its handed-over card says it
    for (const o of (await engine.listOperations()).filter((x) => x.entityId === v.id)) await actions.markHandedOverSeen(o.operationId);
    await fileQueue.run({ force: true });
    await sync();
    expect(await repos.visits.get(v.id)).toBeNull();
    const left = await actions.leftVisitDrafts();
    expect(left.map((d) => [d.kind, d.toUserName]).sort()).toEqual([['complete', 'Asha Rao'], ['form', 'Asha Rao']]);
  });
  it("back again: the visit is on the phone again — off the list, the draft is the visit's (editable as normal)", async () => {
    const v = await planned();
    await typeForm(v.id);
    gone([v.id]);
    await sync();
    expect(await actions.leftVisitDrafts()).toHaveLength(1);
    back();
    await engine.refetchDataset('visits');
    await sync();
    expect(await repos.visits.get(v.id)).not.toBeNull();
    expect(await actions.leftVisitDrafts()).toEqual([]);
    expect(await actions.leftVisitDraft(visitFormDraftKey(v.id, 'visit_form'))).toBeNull();
    expect((await actions.loadDraft(visitFormDraftKey(v.id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
    await actions.saveDraft(visitFormDraftKey(v.id, 'visit_form'), { a: 'edited again' }, []);
    expect((await actions.loadDraft(visitFormDraftKey(v.id, 'visit_form')))?.values).toEqual({ a: 'edited again' });
  });
  it('Discard (offline): the draft and what was kept about its visit go; logged', async () => {
    const v = await planned();
    await typeForm(v.id);
    gone([v.id]);
    await sync();
    useApp.setState({ online: false });
    const key = visitFormDraftKey(v.id, 'visit_form');
    expect(await actions.discardLeftVisitDraft(key)).toBe(true);
    expect(await actions.loadDraft(key)).toBeNull();
    expect(await actions.leftVisitDrafts()).toEqual([]);
    expect(await (await getDb()).getFirstAsync("SELECT 1 AS x FROM field_records WHERE entity = 'visit_left' AND id = ?", [v.id])).toBeNull();
    expect(await (await getDb()).getFirstAsync("SELECT kind FROM op_log WHERE kind = 'DISCARDED_LEFT_DRAFT' AND entity_id = ?", [v.id])).toEqual({ kind: 'DISCARDED_LEFT_DRAFT' });
    expect(await actions.discardLeftVisitDraft(key)).toBe(false);
  });
  it('a visit that leaves without a draft leaves nothing behind', async () => {
    const v = await planned();
    gone([v.id]);
    await sync();
    expect(await (await getDb()).getFirstAsync("SELECT 1 AS x FROM field_records WHERE entity = 'visit_left' AND id = ?", [v.id])).toBeNull();
  });
  it('sign-out (wipe): nothing of it is left on the phone', async () => {
    const v = await planned();
    await typeForm(v.id);
    gone([v.id]);
    await sync();
    expect(await actions.leftVisitDrafts()).toHaveLength(1);
    await actions.logout(true);
    await actions.discover('DEMO');
    await actions.passwordLogin('9876543210', 'Demo@1234');
    await actions.acceptLocationDisclosure();
    expect(await actions.leftVisitDrafts()).toEqual([]);
    expect(await actions.loadDraft(visitFormDraftKey(v.id, 'visit_form'))).toBeNull();
  });
});
