/**
 * P11-C49 question (coordinator, 2026-12-29): a visit is handed to someone else while its first person worked on it
 * offline. The visit's operations go out one after the other; when the check-in is answered CONFLICT with
 * details.permanent true (reason HANDED_OVER, no serverRecord), are the later ones of that visit still sent?
 * Real migrations (node:sqlite), the real engine and outbox, the mock server behind a spy.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { actions, api, engine, fileQueue, repos, todayStr, useApp } from '../core/app';
import { MOCK_RESET_ATTENDANCE_KEY } from '../core/api/mockApi';
import { getDb } from '../core/db/database';
import type { NewFileRef } from '../core/fieldwork/files';
import type { PushRequestItem, PushResult } from '../core/sync/types';
import { stopApp } from '../testing/stopApp';
import { pendingWorkList } from '../ui/logout';
import i18n from '../i18n';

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

describe('P11-C49: the check-in of a handed-over visit is refused for good — what happens to the rest', () => {
  // P11-C49 (server 1ab8f41): the CONFLICT answer HANDED_OVER means "you may upload now" — the visit stays the parent.
  it('notes and completion still go out, each once; the photo of the visit goes up too (the server takes it)', async () => {
    await actions.attendanceCheckIn(LOC);
    const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
    expect(planned).toBeTruthy();
    await actions.checkInVisit(planned.id, LOC);
    await actions.completeVisit(planned.id, 'ORDER', 'Owner wants the new price list', LOC, {}, [photo()]);

    const real = api.syncPush.bind(api);
    const sent: string[] = [];
    jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
      const results: PushResult[] = [];
      for (const op of operations) {
        sent.push(`${op.entity} ${op.action ?? op.op}`);
        // the server keeps every op of the handed-over visit in a conflict record
        results.push(op.entity === 'visit' ? handedOver(op) : (await real([op] as never, meta as never)).results[0]!);
      }
      return { results };
    }) as never);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);

    expect(sent).toEqual(expect.arrayContaining(['visit check_in', 'visit complete']));
    const visitOps = (await engine.listOperations()).filter((o) => o.entityId === planned.id).sort((a, b) => a.seq - b.seq);
    expect(visitOps.map((o) => [o.action, o.status, o.lastErrorCode])).toEqual([['check_in', 'FAILED', 'CONFLICT'], ['complete', 'FAILED', 'CONFLICT']]);
    // sent once each: no endless retry
    expect(sent.filter((s) => s.startsWith('visit')).length).toBe(2);

    const report = await fileQueue.run({ force: true });
    expect(report.waiting).toBe(0);
    expect((await actions.evidenceFiles()).filter((f) => f.ownerEntityId === planned.id).map((f) => f.status)).toEqual(['UPLOADED']);
  });

  // Coordinator's wider question: the same for other permanent refusals of the completion (the check-in accepted).
  const refusals: [string, (op: PushRequestItem) => PushResult][] = [
    ['VALIDATION_FAILED', (op) => ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'x', details: [{ path: 'outcome', code: 'NOT_ALLOWED' }] } as never })],
    ['INVALID_TRANSITION (visit closed by the manager)', (op) => ({ operationId: op.operationId, status: 'REJECTED', error: { code: 'INVALID_TRANSITION', message: 'x', details: { from: 'CANCELLED' } } as never })],
    ['FORBIDDEN permanent (module off for good)', (op) => ({ operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: 'MODULE_NOT_ENABLED', message: 'x', details: { module: 'visits', permanent: true } } as never })],
  ];
  it.each(refusals)('completion refused %s: sent once, refused for good, its photo waits for ever', async (_name, answer) => {
    await actions.attendanceCheckIn(LOC);
    const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
    await actions.checkInVisit(planned.id, LOC);
    await actions.completeVisit(planned.id, 'ORDER', 'notes', LOC, {}, [photo()]);
    const real = api.syncPush.bind(api);
    const sent: string[] = [];
    jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => {
      const results: PushResult[] = [];
      for (const op of operations) {
        sent.push(`${op.entity} ${op.action ?? op.op}`);
        results.push(op.entity === 'visit' && op.action === 'complete' ? answer(op) : (await real([op] as never, meta as never)).results[0]!);
      }
      return { results };
    }) as never);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    await actions.syncNow(true);
    const complete = (await engine.listOperations()).find((o) => o.entityId === planned.id && o.action === 'complete')!;
    expect(complete.status).toBe('FAILED');
    // a final answer: the phone keeps its copy of the visit (security review of part B)
    expect((await repos.visits.get(planned.id))?.status).toBe('COMPLETED');
    expect(sent.filter((x) => x === 'visit complete').length).toBe(1);
    const report = await fileQueue.run({ force: true });
    expect(report.waiting).toBeGreaterThan(0);
    const mine = (await actions.evidenceFiles()).filter((f) => f.status !== 'UPLOADED');
    expect(mine.map((f) => f.status)).toEqual(['PENDING_UPLOAD']);
    // the Sync screen is told why (and where to): the file waits for this refused change
    expect([...(await actions.filesBehindRefusal()).entries()]).toEqual([[mine[0]!.id, expect.objectContaining({ entity: 'visit', entityId: planned.id, kind: 'REFUSED' })]]);
    // what Remove would delete for good: the notes and the photo
    expect(await actions.unsendableLoss(complete.operationId)).toEqual({ files: 1, notes: true });
  });

  it('sign-out: the question before counts the refused change and its photo; a session that ends keeps them', async () => {
    await actions.attendanceCheckIn(LOC);
    const planned = (await repos.visits.listForDate(todayStr())).find((v) => v.status === 'PLANNED')!;
    await actions.checkInVisit(planned.id, LOC);
    await actions.completeVisit(planned.id, 'ORDER', 'notes', LOC, {}, [photo()]);
    const real = api.syncPush.bind(api);
    jest.spyOn(api, 'syncPush').mockImplementation((async (operations: PushRequestItem[], meta?: unknown) => ({
      results: await Promise.all(operations.map(async (op) => (op.entity === 'visit' && op.action === 'complete' ? refusals[1]![1](op) : (await real([op] as never, meta as never)).results[0]!))),
    })) as never);
    useApp.setState({ online: true });
    await actions.syncNow(true);
    const work = await actions.pendingWork();
    expect(work.ops).toBeGreaterThanOrEqual(1);
    expect(work.files).toBe(1);
    await i18n.changeLanguage('en');
    expect(pendingWorkList(i18n.t.bind(i18n) as never, work)).toContain('1 photo or file');
    // the session ends (expired / revoked without a wipe): logout(false) keeps the database and the files
    await actions.logout(false);
    const d = await getDb();
    const left = await d.getAllAsync<{ status: string; last_error_code: string }>("SELECT status, last_error_code FROM outbox WHERE entity = 'visit' AND action = 'complete'");
    expect(left).toEqual([{ status: 'FAILED', last_error_code: 'INVALID_TRANSITION' }]);
    expect((await d.getAllAsync<{ status: string }>("SELECT status FROM files WHERE status <> 'UPLOADED'")).map((f) => f.status)).toEqual(['PENDING_UPLOAD']);
  });
});
