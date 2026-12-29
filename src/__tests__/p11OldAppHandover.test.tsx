/**
 * P11-C59 proof on the app already merged (4dfa951, build 2) against the hand-over server (626cbd8, joint4): the
 * visits tombstone (also repeated, also for a visit never held), the shape-3 full load, the HANDED_OVER answer, and
 * the FORCE_UPDATE that keeps this build away from that server. Test only (not in the app).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { render } from '@testing-library/react-native';
import { actions, api, engine, fileQueue, repos, todayStr, useApp, visitFormDraftKey } from '../core/app';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { NewFileRef } from '../core/fieldwork/files';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { stopApp } from '../testing/stopApp';
import UpdateRequired from '../app/update-required';
import { env } from '../config/env';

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
jest.mock('expo-router', () => {
  const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true) };
  return { router: mockRouter, useRouter: () => mockRouter, useLocalSearchParams: jest.fn(() => ({})), useFocusEffect: jest.fn() };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.setTimeout(60_000);
const LOC = { lat: 19.9975, lng: 73.7898, accuracyM: 10, isMock: false };
let n = 0;
const photo = (): NewFileRef => ({ id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, purpose: 'VISIT_PHOTO' as never, localUri: `file:///evidence/old-${n}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) });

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

/** check-in, completion with a photo, a half-filled form: all on the phone, nothing sent */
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
const handedOver = (op: PushRequestItem): PushResult => ({
  operationId: op.operationId,
  status: 'CONFLICT',
  error: { code: 'CONFLICT', message: 'This visit was handed over to someone else. Your work was kept, the visit was not changed.', details: { reason: 'HANDED_OVER', permanent: true, toUserId: 'u-9', toUserName: 'Asha Rao', handedOverAt: '2026-12-29T05:00:00.000Z', conflictId: 'c-1' } } as never,
});
/** visit pushes: `answer`; everything else to the real mock */
const server = (answer: (op: PushRequestItem) => PushResult) => {
  const real = api.syncPush.bind(api);
  jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => ({
    results: await Promise.all(operations.map(async (op) => (op.entity === 'visit' ? answer(op) : (await real([op] as never, meta as never)).results[0]!))),
  })) as never);
};
const retryLater = (op: PushRequestItem): PushResult => ({ operationId: op.operationId, status: 'RETRYABLE_FAILURE', error: { code: 'INTERNAL_ERROR', message: 'x' } } as never);
/** the visits delta: tombstones for `ids` (every time), the rest as the mock has it */
const tombstones = (ids: string[]) => {
  const real = api.syncPull.bind(api);
  jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
    const r = await real(ds as never, cursor as never);
    if (ds !== 'visits') return r;
    const kept = r.changes.filter((c) => !ids.includes(c.id));
    return { ...r, changes: cursor ? [...kept, ...ids.map((id) => ({ entity: 'visit', id, version: 99, deleted: true }))] : kept };
  }) as never);
};
const sync = async () => { useApp.setState({ online: true }); await actions.syncNow(true); };

describe('4dfa951 (build 2) against the hand-over server', () => {
  it('(d1) tombstones, repeated and for a visit never held, with unsent work: the visit, its changes, its photo and the form draft stay', async () => {
    const { id, photoId } = await visitWork();
    server(retryLater);
    tombstones([id, '11111111-1111-4111-8111-111111111111']);
    await sync(); await sync(); await sync();
    expect(await repos.visits.get(id)).not.toBeNull();
    expect((await repos.visits.get('11111111-1111-4111-8111-111111111111'))).toBeNull();
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
  });
  it('(d1) the full load of shape 3 (resetRequired, then pages) with unsent work: everything stays', async () => {
    const { id, photoId } = await visitWork();
    server(retryLater);
    const real = api.syncPull.bind(api);
    let reset = false;
    jest.spyOn(api, 'syncPull').mockImplementation((async (ds: string, cursor: string | null) => {
      if (ds === 'visits' && cursor && !reset) { reset = true; return { changes: [], nextCursor: '', hasMore: false, resetRequired: true }; }
      const r = await real(ds as never, cursor as never);
      return ds === 'visits' ? { ...r, changes: r.changes.filter((c) => c.id !== id) } : r; // the server does not send it any more
    }) as never);
    await sync();
    expect(reset).toBe(true);
    expect(await repos.visits.get(id)).not.toBeNull();
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
  });
  it('(d2) the HANDED_OVER answer: the records are kept on the server, but this build never uploads the photo', async () => {
    const { id, photoId } = await visitWork();
    server(handedOver);
    tombstones([id]);
    await sync(); await sync();
    const ops = await opsOf(id);
    // what this build stores (the fixture of the e9cbf7b test that reads an older phone's database)
    console.log('OLD-APP-OUTBOX ' + JSON.stringify(ops.map((o) => ({ action: o.action, op: o.op, status: o.status, lastErrorCode: o.lastErrorCode, lastErrorDetails: o.lastErrorDetails, dependsOn: o.dependsOn ?? null }))));
    expect(ops.every((o) => o.status === 'FAILED')).toBe(true);
    expect(await repos.visits.get(id)).not.toBeNull();
    await fileQueue.run({ force: true });
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
  });
  it('(d3) "Remove" on that refused change wipes the photo that never reached the server', async () => {
    const { id, photoId } = await visitWork();
    server(handedOver);
    await sync(); await sync();
    const completion = (await opsOf(id)).find((o) => o.action === 'complete')!;
    useApp.setState({ online: true });
    await actions.discardUnsendableOp(completion.operationId);
    expect(await fileOf(photoId)).toBeNull();
  });
  it('(C59) FORCE_UPDATE with unsent work and waiting files: nothing is sent, nothing deleted, no way to sign out or remove on that screen', async () => {
    const { id, photoId } = await visitWork();
    useApp.setState({ online: true });
    const push = jest.spyOn(api, 'syncPush');
    await actions.setMockPolicy({ minimumSupportedBuild: env.buildNumber + 1 }); // build 3 when this build is 2
    expect(useApp.getState().gate?.kind).toBe('FORCE_UPDATE');
    expect(await actions.syncNow(true)).toBeNull();
    expect(push).not.toHaveBeenCalled();
    const screen = render(<UpdateRequired />);
    for (const t of ['logout', 'profile-logout', 'discard-op', 'remove-op', 'sync-screen']) expect(screen.queryByTestId(t)).toBeNull();
    expect(screen.getByTestId('force-update-screen')).toBeTruthy();
    screen.unmount();
    expect((await opsOf(id)).map((o) => o.status)).toEqual(['QUEUED', 'QUEUED']);
    expect((await fileOf(photoId))?.status).toBe('PENDING_UPLOAD');
    expect((await actions.loadDraft(visitFormDraftKey(id, 'visit_form')))?.values).toEqual({ a: 'half typed' });
  });
});
