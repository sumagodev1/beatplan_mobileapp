/**
 * Joint4 (server 626cbd8): the incremental visits pull sends a tombstone for a visit that went to somebody else —
 * repeatedly, also for a visit this phone never had — and the visits dataset goes to shape revision 3 (one full load
 * per phone). Proof against those shapes on this build: (a) a tombstone with unsent work (check-in, completion with a
 * photo in the queue, a half-filled form): nothing is lost, and the person is told where the visit went; (b) the
 * visit is open on the screen when the tombstone comes; (c) the full load with unsent work, interrupted between pages;
 * P11-C59 (1) a database of an older build kept by FORCE_UPDATE (queued work, waiting files) sends here and uploads.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, render, screen } from '@testing-library/react-native';
import { actions, api, engine, fileQueue, fileTransport, repos, todayStr, useApp, visitFormDraftKey } from '../core/app';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { NewFileRef } from '../core/fieldwork/files';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { handedOver as isHandedOver } from '../core/sync/types';
import { canDiscard } from '../core/sync/refusals';
import { stopApp } from '../testing/stopApp';
import i18n from '../i18n';
import VisitScreen from '../app/(app)/visit/[id]';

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

const { useLocalSearchParams } = jest.requireMock('expo-router') as { useLocalSearchParams: jest.Mock };
jest.setTimeout(60_000);
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
let n = 0;
const photo = (): NewFileRef => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, purpose: 'VISIT_PHOTO' as never, localUri: `file:///evidence/tomb-${n}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });
const NEVER_HAD = '11111111-1111-4111-8111-111111111111';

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
  await AsyncStorage.setItem(MOCK_RESET_ATTENDANCE_KEY, '1');
});
afterEach(async () => {
  jest.restoreAllMocks();
  await actions.setMockPolicy(null);
});

const visitWork = async () => {
  await actions.attendanceCheckIn(LOC);
  const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
  await actions.checkInVisit(planned.id, LOC);
  const p = photo();
  await actions.completeVisit(planned.id, 'ORDER', 'Owner wants the new price list', LOC, { photoFileIds: [p.id] }, [p]);
  await actions.saveDraft(visitFormDraftKey(planned.id, 'visit_form'), { a: 'half typed' }, []);
  return { id: planned.id, photoId: p.id };
};
const opsOf = async (id: string) => (await engine.listOperations()).filter((o) => o.entityId === id).sort((a, b) => a.seq - b.seq);
const fileOf = async (id: string) => (await actions.evidenceFiles()).find((f) => f.id === id) ?? null;
const HANDED = { reason: 'HANDED_OVER', permanent: true, toUserId: 'u-9', toUserName: 'Asha Rao', handedOverAt: '2026-12-29T05:00:00.000Z', conflictId: 'c-1' };
const handedOver = (op: PushRequestItem): PushResult => ({
  operationId: op.operationId, status: 'CONFLICT',
  error: { code: 'CONFLICT', message: 'This visit was handed over to someone else. Your work was kept, the visit was not changed.', details: HANDED } as never,
});
const retryLater = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } } as never);
const server = (answer: (op: PushRequestItem) => PushResult) => {
  if (jest.isMockFunction(api.syncPush)) (api.syncPush as unknown as jest.SpyInstance).mockRestore();
  const real = api.syncPush.bind(api);
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => ({
    results: await Promise.all(operations.map(async (op) => (op.entity === 'visit' ? answer(op) : (await real([op] as never, meta as never)).results[0]!))),
  })) as never);
};
/** the visits delta: tombstones for `ids` on every incremental pull (626cbd8 may repeat them) */
const tombstones = (ids: string[]) => {
  if (jest.isMockFunction(api.syncPull)) (api.syncPull as unknown as jest.SpyInstance).mockRestore();
  const real = api.syncPull.bind(api);
  jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
    const r = await real(ds as never, cursor as never);
    if (ds !== 'visits') return r;
    // the visit is somebody else's now: a full load does not send it, an incremental pull sends its tombstone
    const kept = r.changes.filter((c) => !ids.includes(c.id));
    return { ...r, changes: cursor ? [...kept, ...ids.map((id) => ({ entity: 'visit', id, version: 99, deleted: true }))] : kept };
  }) as never);
};
const sync = async () => { useApp.setState({ online: true }); await actions.syncNow(true); };
const uploadsOf = (spy: jest.SpyInstance, fileId: string) => spy.mock.calls.filter((c) => JSON.stringify(c).includes(fileId)).length;

describe('(a) a tombstone with unsent work', () => {
  it('repeated, and for a visit never held: the visit, its changes, the photo and the half-filled form stay', async () => {
    const { id, photoId } = await visitWork();
    server(retryLater);
    tombstones([id, NEVER_HAD]);
    await sync(); await sync(); await sync();
    expect(await repos.visits.get(id)).not.toBeNull();
    expect(await repos.visits.get(NEVER_HAD)).toBeNull();
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
  });
  it('then the push: HANDED_OVER, the Sync card says to whom, the photo is uploaded; after Seen the visit goes, the form draft stays', async () => {
    const { id, photoId } = await visitWork();
    server(retryLater);
    tombstones([id]);
    await sync();
    server(handedOver);
    const presign = jest.spyOn(fileTransport, 'presign');
    await sync(); await sync();
    const ops = await opsOf(id);
    expect(ops.every(isHandedOver)).toBe(true);
    expect(ops[0]!.lastErrorDetails).toMatchObject({ toUserName: 'Asha Rao' });
    expect(i18n.t('sync.handedOver', { name: 'Asha Rao', date: 'x' })).toContain('Asha Rao');
    await fileQueue.run({ force: true });
    expect(uploadsOf(presign, photoId)).toBeGreaterThan(0);
    expect((await fileOf(photoId))?.status).toBe('UPLOADED');
    for (const o of ops) await actions.markHandedOverSeen(o.operationId);
    await sync();
    expect((await opsOf(id)).filter((o) => o.status !== 'SYNCED')).toHaveLength(0);
    expect(await repos.visits.get(id)).toBeNull();
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
  });
});

describe('(b) the visit is open on the screen when the tombstone comes', () => {
  it('with unsent work: the screen keeps showing it', async () => {
    const { id } = await visitWork();
    useLocalSearchParams.mockReturnValue({ id });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-status')).toBeTruthy();
    server(retryLater);
    tombstones([id]);
    await act(async () => { await sync(); });
    expect(await screen.findByTestId('visit-status')).toBeTruthy();
    expect(screen.queryByText(i18n.t('visit.notFound'))).toBeNull();
  });
  it('without work on the phone: the screen says it is not here any more (no crash, a way back)', async () => {
    await actions.attendanceCheckIn(LOC);
    const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
    useLocalSearchParams.mockReturnValue({ id: planned.id });
    render(<VisitScreen />);
    expect(await screen.findByTestId('visit-status')).toBeTruthy();
    server(retryLater);
    tombstones([planned.id]);
    await act(async () => { await sync(); });
    expect(await repos.visits.get(planned.id)).toBeNull();
    expect(await screen.findByText(i18n.t('visit.notFound'), {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByTestId('visit-back')).toBeTruthy();
  });
});

describe('(c) the full load of shape 3 with unsent work', () => {
  it('interrupted between pages: nothing goes; finished: only visits without work that the server does not send go', async () => {
    const { id, photoId } = await visitWork();
    server(retryLater);
    const others = (await repos.visits.listForDate(todayStr())).filter((v) => v.id !== id);
    expect(others.length).toBeGreaterThan(1);
    const [kept, gone] = [others[0]!, others[1]!];
    let step = 0;
    if (jest.isMockFunction(api.syncPull)) (api.syncPull as unknown as jest.SpyInstance).mockRestore();
    const real = api.syncPull.bind(api);
    jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
      if (ds !== 'visits') return real(ds as never, cursor as never);
      step++;
      if (step === 1) return { changes: [], nextCursor: '', hasMore: false, resetRequired: true };
      const all = (await real(ds as never, null as never)).changes.filter((c) => c.id !== id && c.id !== gone.id);
      if (step === 2) return { changes: all.filter((c) => c.id === kept.id), nextCursor: 'page-2', hasMore: true, resetRequired: false };
      if (step === 3) throw Object.assign(new Error('Network unavailable'), { code: 'NETWORK_ERROR', retryable: true });
      return { changes: all.filter((c) => c.id !== kept.id), nextCursor: 'end', hasMore: false, resetRequired: false };
    }) as never);
    await sync(); // reset, page 1, then the connection drops
    expect(step).toBe(3);
    for (const v of [id, kept.id, gone.id]) expect(await repos.visits.get(v)).not.toBeNull();
    await sync(); // goes on from page 2 and finishes
    expect(step).toBe(4);
    expect(await repos.visits.get(id)).not.toBeNull();
    expect(await repos.visits.get(kept.id)).not.toBeNull();
    expect(await repos.visits.get(gone.id)).toBeNull();
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
  });
});

describe('P11-C59 (1) after FORCE_UPDATE: the database an older build kept', () => {
  it('queued work and waiting files (as build 2 left them) are sent here, answered HANDED_OVER, and the photo is uploaded', async () => {
    const { id, photoId } = await visitWork();
    // build 2 under FORCE_UPDATE: nothing went (same tables, no migration between 4dfa951 and this build)
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
    server(handedOver);
    const presign = jest.spyOn(fileTransport, 'presign');
    await sync(); await sync();
    expect((await opsOf(id)).every(isHandedOver)).toBe(true);
    await fileQueue.run({ force: true });
    expect(uploadsOf(presign, photoId)).toBeGreaterThan(0);
    expect((await fileOf(photoId))?.status).toBe('UPLOADED');
  });
});

describe('P11-C59 (2) and (3): the refusal an older build already stored', () => {
  /** exactly what 4dfa951 stores for the HANDED_OVER answer (p11OldAppHandover.test.tsx on 4dfa951, OLD-APP-OUTBOX) */
  const asBuild2Stored = async (id: string) => {
    const d = await getDb();
    await d.runAsync(
      "UPDATE outbox SET status = 'FAILED', attempts = 1, last_error_code = 'CONFLICT', last_error_message = ?, last_error_details = ? WHERE entity_id = ?",
      ['This visit was handed over to someone else. Your work was kept, the visit was not changed.', JSON.stringify(HANDED), id],
    );
  };
  it('(2) is recognised as handed over (Seen, never Remove, never sent again) and its photo is uploaded after all', async () => {
    const { id, photoId } = await visitWork();
    await asBuild2Stored(id);
    const ops = await opsOf(id);
    expect(ops.every(isHandedOver)).toBe(true);
    expect(ops.some(canDiscard)).toBe(false);
    const push = jest.spyOn(api, 'syncPush');
    const presign = jest.spyOn(fileTransport, 'presign');
    await sync();
    expect(push.mock.calls.flatMap((c) => c[0]).filter((o) => o.entityId === id)).toHaveLength(0);
    await fileQueue.run({ force: true });
    expect(uploadsOf(presign, photoId)).toBeGreaterThan(0);
    expect((await fileOf(photoId))?.status).toBe('UPLOADED');
  });
  it('(3) Remove: never offered for handed-over work; where it is offered, the files that go are counted for the question first', async () => {
    const { id, photoId } = await visitWork();
    await asBuild2Stored(id);
    expect((await opsOf(id)).some(canDiscard)).toBe(false);
    // another refusal of the same completion (not handed over): Remove is offered, and the question names the photo
    const completion = (await opsOf(id)).find((o) => o.action === 'complete')!;
    const d = await getDb();
    await d.runAsync("UPDATE outbox SET last_error_code = 'VALIDATION_FAILED', last_error_details = ? WHERE operation_id = ?", [JSON.stringify({ issues: [{ path: 'x', code: 'INVALID' }] }), completion.operationId]);
    expect(canDiscard((await opsOf(id)).find((o) => o.operationId === completion.operationId)!)).toBe(true);
    expect(await actions.unsendableLoss(completion.operationId)).toEqual({ files: 1, notes: true });
    expect(i18n.t('sync.discardLossBoth', { count: 1, manager: 'manager' })).toMatch(/deleted from this phone for good/);
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
  });
});
