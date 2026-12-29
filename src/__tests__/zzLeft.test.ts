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

describe('zz left drafts', () => {
  it('D1 handed to Asha and settled, back, then away again without a name: not "Asha" any more', async () => {
    const v = await planned();
    await actions.checkInVisit(v.id, LOC);
    await typeForm(v.id);
    server(handedOver); gone([v.id]);
    await sync(); await sync();
    for (const o of (await engine.listOperations()).filter((x) => x.entityId === v.id)) await actions.markHandedOverSeen(o.operationId);
    await sync();
    expect((await actions.leftVisitDrafts())[0]?.toUserName).toBe('Asha Rao');
    back(); await engine.refetchDataset('visits'); await sync();
    expect(await repos.visits.get(v.id)).not.toBeNull();
    gone([v.id]); await sync();
    expect(await repos.visits.get(v.id)).toBeNull();
    expect((await actions.leftVisitDrafts()).map((d) => d.toUserName)).toEqual([null]);
  });
  it('D2 typed in the last 2 s before the visit left: the first save comes after it — still listed', async () => {
    const v = await planned();
    gone([v.id]); await sync();
    expect(await repos.visits.get(v.id)).toBeNull();
    await typeForm(v.id); // the open form's flush when its screen closes
    expect((await actions.leftVisitDrafts()).map((d) => d.visitId)).toEqual([v.id]);
  });
  it('D3 the customer left with the visit in the same sync: the line still names it', async () => {
    const v = await planned();
    const name = (await repos.visits.listForDate(todayStr())).find((x) => x.id === v.id)!.customerName;
    expect(name).toEqual(expect.any(String));
    const d = await getDb();
    await d.runAsync("UPDATE visits SET data = json_set(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.customerName', ?) WHERE id = ?", [name!, v.id]);
    await typeForm(v.id);
    await d.runAsync('DELETE FROM customers WHERE id = ?', [v.customerId]); // customers are pulled before visits
    expect((await repos.visits.listForDate(todayStr())).find((x) => x.id === v.id)!.customerName).toBe(name);
    const { syncRepos } = jest.requireActual('../core/app') as { syncRepos?: { applier: { applyChanges: (ds: string, c: unknown[]) => Promise<void> } } };
    if (syncRepos) await syncRepos.applier.applyChanges('visits', [{ entity: 'visit', id: v.id, version: 99, deleted: true }]);
    else { gone([v.id]); await sync(); }
    expect((await actions.leftVisitDrafts()).map((x) => x.customerName)).toEqual([name]);
  });
  it('D4 a "missed" draft (reason, remark) of a visit that left is listed too', async () => {
    const v = await planned();
    await actions.saveDraft(`visit:missed:${v.id}`, { choice: 'OTHER', notes: 'shop was closed' }, []);
    gone([v.id]); await sync();
    expect((await actions.pendingWork()).drafts).toBe(1);
    expect((await actions.leftVisitDrafts()).map((d) => d.visitId)).toEqual([v.id]);
  });
});
import { sessionVault } from '../core/db/sessionVault';
import { PreviousUserDataError } from '../core/app';
import { ApiError } from '../core/api/types';
describe('zz other person', () => {
  const vals = { subject: { kind: 'NODE' }, period: { from: '2026-12-28', to: '2026-12-29', kind: 'WEEK' }, currency: 'INR', generatedAt: 'a', asOf: 'a', omitted: [], items: [{ code: 'x', label: 'X', unit: 'COUNT', direction: 'UP', value: '5.00', definitionVersion: 1 }] };
  const teamCopy = async () => {
    const boot = useApp.getState().bootstrap!;
    useApp.setState({ online: true, bootstrap: { ...boot, permissions: [...boot.permissions, 'dashboard.team.view'] } });
    jest.spyOn(api, 'kpiValues').mockResolvedValue(vals as never);
    jest.spyOn(api, 'kpiBreakdown').mockRejectedValue(new ApiError('FORBIDDEN', 'x', false));
    await actions.teamFigures({ period: 'THIS_WEEK', teamId: null });
    return (await (await getDb()).getAllAsync<{ key: string }>("SELECT key FROM session_vault WHERE key LIKE '%teamFigures%'", [])).length;
  };
  it('E1 the session ends without a wipe, another person signs in: asked first, never shown; after "discard" nothing is left', async () => {
    const v = await planned();
    await typeForm(v.id);
    gone([v.id]); await sync();
    expect(await actions.leftVisitDrafts()).toHaveLength(1);
    expect(await teamCopy()).toBeGreaterThan(0);
    await actions.lockFallbackToLogin();
    for (let i = 0; i < 100 && useApp.getState().session === 'signedIn'; i++) await new Promise((r) => setTimeout(r, 20));
    expect(useApp.getState().session).not.toBe('signedIn');
    const me = api.me.bind(api);
    jest.spyOn(api, 'me').mockImplementation(async () => { const m = await me(); return { ...m, user: { ...m.user, id: 'somebody-else' } }; });
    await actions.discover('DEMO');
    const e = await actions.passwordLogin('9876543210', 'Demo@1234').then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(PreviousUserDataError);
    expect(useApp.getState().session).not.toBe('signedIn');
    await actions.discardPreviousUserDataAndContinue().catch(() => undefined);
    expect(await actions.leftVisitDrafts()).toEqual([]);
    expect(await actions.loadDraft(visitFormDraftKey(v.id, 'visit_form'))).toBeNull();
    expect((await (await getDb()).getAllAsync<{ key: string }>("SELECT key FROM session_vault WHERE key LIKE '%teamFigures%'", [])).length).toBe(0);
    void sessionVault;
  });
});
