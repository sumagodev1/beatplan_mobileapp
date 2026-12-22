/**
 * Phase 9 simulator re-test (test-results/phase9-retest): a visit check-in after the day was checked out. The phone
 * checks attendance first; a server refusal FORBIDDEN ATTENDANCE_REQUIRED is a refusal (no Retry, removable), and the
 * completion that waits on it never sits QUEUED silently — it is shown as blocked and removed together with its photos.
 */
import { SyncEngine } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { DEPENDENCY_REFUSED, permanentForbidden, type LocalApplier, type OutboxOperation, type PushResult, type SyncTransport } from '../core/sync/types';
import { canDiscard, isFinalRefusal, retryUseless } from '../core/sync/refusals';
import { attendanceGate } from '../core/fieldwork/visitRequirements';
import { describeError } from '../core/api/errorText';
import { ApiError } from '../core/api/types';
import { filesOfRemovedOps, type LocalFileRef } from '../core/fieldwork/files';
import { forbiddenText } from '../ui/syncGroups';
import en from '../i18n/locales/en.json';
import { notificationText } from '../core/fieldwork/notifications';
import { taskRecordSchema } from '../core/fieldwork/contract';

jest.mock('expo-router', () => ({ router: { push: jest.fn() }, useFocusEffect: jest.fn(), useLocalSearchParams: jest.fn(() => ({})) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-status-bar', () => ({ StatusBar: { setStyle: jest.fn() } }));
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'id-1', getRandomBytesAsync: async () => new Uint8Array(32) }));
jest.mock('expo-asset', () => ({ Asset: { fromModule: jest.fn() } }));
jest.mock('../config/env', () => ({
  env: { appEnv: 'test', apiBaseUrl: 'http://localhost/api/v1', apiMode: 'mock', platform: 'ios', appVersion: '1.0.0', buildNumber: 5, mockLatencyMs: 0 },
}));

const ATT = { code: 'FORBIDDEN', message: 'Check in to attendance before starting a visit', details: { reason: 'ATTENDANCE_REQUIRED' } };

describe('attendance first on the phone', () => {
  it('needs an open attendance day unless the policy says requireAttendance: false', () => {
    expect(attendanceGate({}, null)).toBe('ATTENDANCE_REQUIRED');
    expect(attendanceGate(undefined, { checkInAt: null, checkOutAt: null })).toBe('ATTENDANCE_REQUIRED');
    expect(attendanceGate({ requireAttendance: true }, { checkInAt: '2026-12-22T03:30:00Z', checkOutAt: '2026-12-22T12:00:00Z' })).toBe('DAY_CHECKED_OUT');
    expect(attendanceGate({ requireAttendance: true }, { checkInAt: '2026-12-22T03:30:00Z', checkOutAt: null })).toBeNull();
    expect(attendanceGate({ requireAttendance: false }, null)).toBeNull();
  });
  it('readable texts: ATTENDANCE_REQUIRED and DAY_CHECKED_OUT, in the error and on the Sync card', () => {
    expect(describeError(new ApiError('FORBIDDEN', '', false, { reason: 'ATTENDANCE_REQUIRED' }))).toEqual({ key: 'errors.field.ATTENDANCE_REQUIRED' });
    expect(describeError(new ApiError('FORBIDDEN', '', false, { reason: 'DAY_CHECKED_OUT' }))).toEqual({ key: 'errors.field.DAY_CHECKED_OUT' });
    expect((en as { errors: { field: Record<string, string> } }).errors.field.DAY_CHECKED_OUT).toBeTruthy();
    expect(forbiddenText({ lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' } })).toEqual({ key: 'errors.field.ATTENDANCE_REQUIRED', code: 'FORBIDDEN · ATTENDANCE_REQUIRED', disclosure: false });
    // a permission refusal keeps its own text (the admin can grant it; Retry stays)
    expect(forbiddenText({ lastErrorCode: 'FORBIDDEN', lastErrorDetails: { permission: 'visit.execute' } })?.key).toBe('sync.forbiddenPermission');
  });
});

const op = (over: Partial<OutboxOperation>) => ({
  operationId: 'o1', seq: 1, entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1, dependsOn: null, status: 'FAILED', attempts: 1,
  nextAttemptAt: 0, clientTime: '', createdAt: 1, updatedAt: 1, resolution: null, lastErrorCode: 'FORBIDDEN', lastErrorMessage: null, lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' }, ...over,
}) as OutboxOperation;

describe('refusal rules', () => {
  it('a permanent FORBIDDEN reason: no Retry, removable, final; a permission is not', () => {
    expect(permanentForbidden('FORBIDDEN', { reason: 'ATTENDANCE_REQUIRED' })).toBe(true);
    expect(permanentForbidden('FORBIDDEN', { permission: 'x', reason: 'ATTENDANCE_REQUIRED' })).toBe(false);
    expect(permanentForbidden('FORBIDDEN', { reason: 'LOCATION_DISCLOSURE' })).toBe(false);
    expect(retryUseless(op({}))).toBe(true);
    expect(canDiscard(op({}))).toBe(true);
    expect(isFinalRefusal(op({}))).toBe(true);
    expect(retryUseless(op({ lastErrorDetails: { permission: 'visit.execute' } }))).toBe(false);
    expect(isFinalRefusal(op({ lastErrorCode: 'DUPLICATE_SUSPECTED', lastErrorDetails: null }))).toBe(false);
    expect(isFinalRefusal(op({ lastErrorCode: 'EVIDENCE_REQUIRED', lastErrorDetails: { missing: ['gps'] } }))).toBe(false);
    expect(isFinalRefusal(op({ lastErrorCode: 'EVIDENCE_REQUIRED', lastErrorDetails: { missing: ['photo'] } }))).toBe(true);
    const dep = op({ operationId: 'o2', lastErrorCode: DEPENDENCY_REFUSED, lastErrorDetails: { dependsOn: 'o1' } });
    expect(retryUseless(dep)).toBe(true);
    expect(canDiscard(dep)).toBe(true);
  });
  it('the photos of removed changes: ids named in their payloads, or owned by a record with nothing left to send', () => {
    const f = (id: string, parentId: string, status: LocalFileRef['status'] = 'PENDING_UPLOAD') => ({ id, parentId, ownerEntityId: null, status, localUri: `file:///${id}` }) as LocalFileRef;
    const files = [f('p1', 'v1'), f('p2', 'v1', 'UPLOADED'), f('p3', 'v2'), f('p4', 'v3')];
    expect(filesOfRemovedOps(files, [{ status: 'COMPLETED', photoFileIds: ['p1', 'p2'] }], new Set()).map((x) => x.id)).toEqual(['p1']);
    expect(filesOfRemovedOps(files, [], new Set(['v2'])).map((x) => x.id)).toEqual(['p3']);
  });
});

function engineWith(answers: Record<string, PushResult['status'] | 'FORBIDDEN_ATT'>) {
  const store = new MemoryOutboxStore();
  const sent: string[] = [];
  const transport: SyncTransport = {
    async push(ops) {
      return ops.map((o) => {
        sent.push(o.operationId);
        const a = answers[o.operationId];
        if (a === 'FORBIDDEN_ATT') return { operationId: o.operationId, status: 'BLOCKED_BY_POLICY' as const, error: ATT };
        return { operationId: o.operationId, status: 'ACCEPTED' as const, serverVersion: 2, serverRecord: { id: o.entityId, version: 2 } };
      });
    },
    async pull() {
      return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
    },
  };
  const applier: LocalApplier = { async onAccepted() {}, async applyChanges() {}, async resetDataset() {}, async applyServerRecord() {} };
  let n = 0;
  const engine = new SyncEngine({ store, cursors: new MemoryCursorStore(), applier, transport, uuid: () => `op-${++n}`, isFinalRefusal, datasets: [] } as never);
  return { engine, store, sent };
}

describe('engine: a refused check-in and the completion waiting on it', () => {
  it('FORBIDDEN ATTENDANCE_REQUIRED (sent as BLOCKED_BY_POLICY) is a refusal; the completion becomes DEPENDENCY_REFUSED, never sent', async () => {
    const { engine, sent } = engineWith({ 'op-1': 'FORBIDDEN_ATT' });
    const ci = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1 });
    const done = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: { photoFileIds: ['p1'] }, baseVersion: 1, dependsOn: ci.operationId });
    await engine.syncNow();
    await engine.syncNow();
    const ops = await engine.listOperations();
    expect(ops.find((o) => o.operationId === ci.operationId)).toMatchObject({ status: 'FAILED', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' } });
    expect(ops.find((o) => o.operationId === done.operationId)).toMatchObject({ status: 'FAILED', lastErrorCode: DEPENDENCY_REFUSED, lastErrorDetails: { dependsOn: ci.operationId, refusedCode: 'FORBIDDEN' } });
    expect(sent).toEqual([ci.operationId]);
    expect((await engine.dependentsOf(ci.operationId)).map((o) => o.operationId)).toEqual([done.operationId]);
    expect((await engine.counts()).pending).toBe(0);
  });
  it('an op kept BLOCKED_BY_POLICY by an older build for that reason is settled as refused on the next sync', async () => {
    const { engine, store } = engineWith({});
    const ci = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1 });
    await store.update(ci.operationId, { status: 'BLOCKED_BY_POLICY', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'ATTENDANCE_REQUIRED' } });
    const done = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: {}, baseVersion: 1, dependsOn: ci.operationId });
    await engine.syncNow();
    const ops = await engine.listOperations();
    expect(ops.find((o) => o.operationId === ci.operationId)?.status).toBe('FAILED');
    expect(ops.find((o) => o.operationId === done.operationId)?.lastErrorCode).toBe(DEPENDENCY_REFUSED);
  });
  it('removing the refused change first: the waiting one is shown as refused too (never QUEUED forever)', async () => {
    const { engine } = engineWith({ 'op-1': 'FORBIDDEN_ATT' });
    const ci = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1 });
    await engine.syncNow();
    const done = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: {}, baseVersion: 1, dependsOn: ci.operationId });
    await engine.discard(ci.operationId, () => true);
    await engine.syncNow();
    expect((await engine.listOperations()).find((o) => o.operationId === done.operationId)).toMatchObject({ status: 'FAILED', lastErrorCode: DEPENDENCY_REFUSED });
  });
});

describe('backend 9a47ef3 alignment', () => {
  it('REJECTED FORBIDDEN details.permanent: refusal for any reason; unknown reason → generic permanent text', () => {
    expect(permanentForbidden('FORBIDDEN', { reason: 'SOMETHING_NEW', permanent: true })).toBe(true);
    expect(retryUseless(op({ lastErrorDetails: { reason: 'SOMETHING_NEW', permanent: true } }))).toBe(true);
    expect(forbiddenText({ lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'SOMETHING_NEW', permanent: true } })).toEqual({ key: 'errors.FORBIDDEN_permanent', code: 'FORBIDDEN · SOMETHING_NEW', disclosure: false });
    expect(forbiddenText({ lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'DAY_CHECKED_OUT', permanent: true } })?.key).toBe('errors.field.DAY_CHECKED_OUT');
    expect(forbiddenText({ lastErrorCode: 'FORBIDDEN', lastErrorDetails: { reason: 'OFFLINE_NOT_ALLOWED', permanent: true } })?.key).toBe('errors.field.OFFLINE_NOT_ALLOWED');
    expect((en as { errors: { field: Record<string, string> } }).errors.field.OFFLINE_NOT_ALLOWED).not.toMatch(/try again/i);
  });
  it('the engine stores REJECTED FORBIDDEN permanent as refused and the waiting completion as DEPENDENCY_REFUSED', async () => {
    const store = new MemoryOutboxStore();
    const transport: SyncTransport = {
      async push(ops) {
        return ops.map((o) => ({ operationId: o.operationId, status: 'REJECTED' as const, error: { code: 'FORBIDDEN', message: 'checked out', details: { reason: 'DAY_CHECKED_OUT', permanent: true } } }));
      },
      async pull() {
        return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
      },
    };
    const applier: LocalApplier = { async onAccepted() {}, async applyChanges() {}, async resetDataset() {}, async applyServerRecord() {} };
    let n = 0;
    const engine = new SyncEngine({ store, cursors: new MemoryCursorStore(), applier, transport, uuid: () => `op-${++n}`, isFinalRefusal } as never);
    const ci = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1 });
    const done = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: {}, baseVersion: 1, dependsOn: ci.operationId });
    await engine.syncNow();
    await engine.syncNow();
    const ops = await engine.listOperations();
    expect(ops.find((o) => o.operationId === ci.operationId)).toMatchObject({ status: 'FAILED', lastErrorDetails: { reason: 'DAY_CHECKED_OUT', permanent: true } });
    expect(ops.find((o) => o.operationId === done.operationId)?.lastErrorCode).toBe(DEPENDENCY_REFUSED);
  });
  it('notification text in the phone language: titleLabels / bodyLabels, else the sent text', () => {
    const n = { title: 'New task assigned', body: 'Check shelf', titleLabels: { en: 'New task assigned', mr: 'नवीन काम दिले' }, bodyLabels: { mr: 'शेल्फ तपासा' } };
    expect(notificationText(n, 'mr')).toEqual({ title: 'नवीन काम दिले', body: 'शेल्फ तपासा' });
    expect(notificationText(n, 'hi')).toEqual({ title: 'New task assigned', body: 'Check shelf' });
    expect(notificationText({ title: 'T', body: 'B' }, 'mr')).toEqual({ title: 'T', body: 'B' });
  });
  it('a pulled task keeps its latest escalation', () => {
    const t = taskRecordSchema.parse({ id: 't1', status: 'OPEN', version: 2, escalation: { level: 1, escalatedTo: 'u-9', escalatedToName: 'Priya', at: '2026-12-22T10:00:00Z' } });
    expect(t.escalation).toEqual({ level: 1, escalatedTo: 'u-9', escalatedToName: 'Priya', at: '2026-12-22T10:00:00Z' });
    expect(taskRecordSchema.parse({ id: 't2', escalation: 'bad' }).escalation).toBeNull();
  });
});
