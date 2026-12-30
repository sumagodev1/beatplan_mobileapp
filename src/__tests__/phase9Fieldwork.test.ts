/**
 * PHASE9_CONTRACT mobile wiring (§1 files, §2 notifications / push, §3.2 clock, §5.1 consent, §10.2 / §10.3 sync):
 * pure helpers, the sync engine (deviceTime, optional datasets), the file upload queue and the mock server.
 */
import { isUnknownDataset, SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullResponse, PushMeta, PushRequestItem, SyncTransport } from '../core/sync/types';
import { ApiError } from '../core/api/types';
import { describeError } from '../core/api/errorText';
import { createMockFieldwork, MOCK_TRACKING_REVISION_KEY } from '../core/api/mockFieldwork';
import { clockOffsetMs, clockSkewMinutes, clockToleranceMin, DEFAULT_CLOCK_SKEW_TOLERANCE_MIN } from '../core/fieldwork/clock';
import { evidenceFlagOf, parseNotificationItems, parseTrackingConfig, teamOf, trackingOf, type NotificationItem, type TrackingConfig } from '../core/fieldwork/contract';
import { raiseSessionNumber } from '../core/api/refreshTurn';
import { FileReadError, FileUploadQueue, fileCounts, MemoryFileRefStore, type FileTransport } from '../core/fieldwork/files';
import { linkOf, markReadLocally, mergeNotifications, mockPushToken, pushTokenNeedsRegistration, unreadOf } from '../core/fieldwork/notifications';
import { cancelOp, correctionOp, expenseActionOp, expenseDraftOp, FieldOpError, leaveRequestOp, taskActionOp } from '../core/fieldwork/ops';
import { planFieldChange, fieldRowOfServerRecord } from '../core/fieldwork/records';
import { consentBody, consentReason, isStaleConsent, needsTrackingConsent, queuedConsentStillCurrent, trackingSummary, withLocalConsent } from '../core/fieldwork/tracking';
import { AUTHZ_SEED } from '../core/api/authzSeed.generated';
import { canBeTracked, canExecuteTasks, canPullDataset, canUseLeave, gateAllows, PHASE9_GATE_KEYS, phase9GateSet, pushPermissionsFor } from '../core/authz';
import { ENTITY_MODULE, DATASET_MODULE } from '../core/modules';
import { resolveNavigation } from '../ui/navItems';

const config = (over: Partial<TrackingConfig> = {}): TrackingConfig =>
  parseTrackingConfig({
    mode: 'PERIODIC', periodicMinutes: 15, liveSeconds: null, accuracyThresholdM: 100, trackingDays: 'WORK_DAYS',
    trackingStart: '09:00', trackingEnd: '19:00', workWindowOnly: true, mockLocationAction: 'FLAG', active: false, inactiveReason: 'NOT_CHECKED_IN',
    consent: { required: true, disclosureVersion: 'v1', policyHash: 'h1', accepted: false, acceptedAt: null }, uploadEveryMinutes: 15, batchMaxSamples: 500, serverTime: null,
    ...over,
  })!;

describe('review M11: Phase 9 gates from the seed only', () => {
  it('every gate set is the generated seed\'s; an empty set denies once permissions are known', () => {
    for (const g of PHASE9_GATE_KEYS) expect(phase9GateSet(g)).toEqual((AUTHZ_SEED.gates as Record<string, readonly string[]>)[g]);
    expect(gateAllows({ permissions: ['anything'], authzVersion: 1 }, [])).toBe(false);
    expect(canUseLeave({ permissions: ['visit.execute'], authzVersion: 1 })).toBe(false);
  });
});

describe('§5.1 tracking consent helpers', () => {
  it('asks when required and not accepted; never without a config (older server)', () => {
    expect(needsTrackingConsent(config())).toBe(true);
    expect(needsTrackingConsent(config({ consent: { required: true, disclosureVersion: 'v1', policyHash: 'h1', accepted: true, acceptedAt: null } }))).toBe(false);
    expect(needsTrackingConsent(config({ consent: { required: false, disclosureVersion: 'v1', policyHash: 'h1', accepted: false, acceptedAt: null } }))).toBe(false);
    expect(needsTrackingConsent(null)).toBe(false);
  });
  it('sends exactly the pair the server showed; the notice says which half changed', () => {
    const c = config();
    const at = new Date('2026-12-29T06:30:00.000Z');
    expect(consentBody(c, 'shown', at)).toEqual({ disclosureVersion: 'v1', policyHash: 'h1', deviceAcceptedAt: '2026-12-29T06:30:00.000Z' });
    // §11.5: null = any version → the version the phone showed is sent; only the policy hash decides.
    const anyVersion = config({ consent: { required: true, disclosureVersion: null, policyHash: 'h1', accepted: false, acceptedAt: null } });
    expect(consentBody(anyVersion, 'shown', at)).toMatchObject({ disclosureVersion: 'shown', policyHash: 'h1' });
    expect(queuedConsentStillCurrent({ disclosureVersion: 'old', policyHash: 'h1' }, anyVersion)).toBe(true);
    expect(consentReason(anyVersion, { disclosureVersion: 'old', policyHash: 'h1', acceptedAt: 1 })).toBe('FIRST');
    expect(consentReason(c, null)).toBe('FIRST');
    expect(consentReason(c, { disclosureVersion: 'v0', policyHash: 'h1', acceptedAt: 1 })).toBe('TEXT_CHANGED');
    expect(consentReason(c, { disclosureVersion: 'v1', policyHash: 'h0', acceptedAt: 1 })).toBe('POLICY_CHANGED');
  });
  it('an offline acceptance counts only while the pair is current', () => {
    const c = config();
    expect(queuedConsentStillCurrent({ disclosureVersion: 'v1', policyHash: 'h1' }, c)).toBe(true);
    expect(withLocalConsent(c, { disclosureVersion: 'v1', policyHash: 'h1' }).consent.accepted).toBe(true);
    expect(queuedConsentStillCurrent({ disclosureVersion: 'v1', policyHash: 'h0' }, c)).toBe(false);
    expect(withLocalConsent(c, { disclosureVersion: 'v1', policyHash: 'h0' }).consent.accepted).toBe(false);
  });
  it('STALE_VERSION is recognised in both detail shapes', () => {
    expect(isStaleConsent(new ApiError('VALIDATION_FAILED', 'x', false, [{ path: 'policyHash', code: 'STALE_VERSION' }]))).toBe(true);
    expect(isStaleConsent(new ApiError('VALIDATION_FAILED', 'x', false, { issues: [{ code: 'STALE_VERSION' }] }))).toBe(true);
    expect(isStaleConsent(new ApiError('VALIDATION_FAILED', 'x', false, [{ code: 'REQUIRED' }]))).toBe(false);
  });
  it('summary lines show only what the policy sets', () => {
    expect(trackingSummary(config()).map((l) => l.key)).toEqual(['mode', 'interval', 'hours', 'days', 'window']);
    expect(trackingSummary(config({ mode: 'CHECKIN_ONLY', trackingStart: null, trackingDays: null, workWindowOnly: false })).map((l) => l.key)).toEqual(['mode']);
    // P10-S7: iPhone says it records by movement (~50 m), not "about every N minutes"
    expect(trackingSummary(config(), 'ios').find((l) => l.key.startsWith('interval'))).toEqual({ key: 'intervalIos', text: 'iosMinutes', params: { count: config().periodicMinutes!, metres: 50 } });
  });
  it('malformed config / bootstrap blocks → null (the Phase 4 flow applies)', () => {
    expect(parseTrackingConfig({ mode: 1 })).toBeNull();
    expect(trackingOf({})).toBeNull();
    expect(teamOf({ team: { hasTeam: true, directCount: 3, subtreeCount: 7 } })).toEqual({ hasTeam: true, directCount: 3, subtreeCount: 7 });
    expect(teamOf({ team: 'x' })).toBeNull();
  });
});

describe('§3.2 clock offset', () => {
  it('offset = phone − server; warning only beyond tolerance (policy or default 10)', () => {
    const server = '2026-12-21T10:00:00.000Z';
    expect(clockOffsetMs(server, Date.parse(server) + 15 * 60_000)).toBe(15 * 60_000);
    expect(clockOffsetMs('nope', 1)).toBeNull();
    expect(clockToleranceMin(undefined)).toBe(DEFAULT_CLOCK_SKEW_TOLERANCE_MIN);
    expect(clockToleranceMin(5)).toBe(5);
    expect(clockSkewMinutes(15 * 60_000, 10)).toBe(15);
    expect(clockSkewMinutes(-12 * 60_000, 10)).toBe(-12);
    expect(clockSkewMinutes(5 * 60_000, 10)).toBeNull();
    expect(clockSkewMinutes(null, 10)).toBeNull();
  });
});

describe('§2 notifications helpers', () => {
  const n = (id: string, readAt: string | null = null, createdAt = '2026-12-21T10:00:00Z'): NotificationItem =>
    ({ id, eventCode: 'E', eventLabels: null, templateKey: 't', title: id, body: '', titleLabels: {}, bodyLabels: {}, link: null, urgent: false, mandatory: false, readAt, createdAt });
  it('first page replaces (server wins), later pages append without duplicates', () => {
    expect(mergeNotifications([n('a'), n('b')], [n('c')], true).map((x) => x.id)).toEqual(['c']);
    expect(mergeNotifications([n('a')], [n('a', 'r'), n('b')], false).map((x) => [x.id, x.readAt])).toEqual([['a', 'r'], ['b', null]]);
  });
  it('mark read locally (ids or all) and count unread', () => {
    const list = [n('a'), n('b'), n('c', 'x')];
    expect(unreadOf(markReadLocally(list, ['a'], 'now'))).toBe(1);
    expect(unreadOf(markReadLocally(list, null, 'now'))).toBe(0);
    expect(markReadLocally(list, null, 'now')[2]!.readAt).toBe('x'); // already read keeps its time
  });
  it('a bad row never hides the others', () => {
    expect(parseNotificationItems([{ id: 'ok' }, { nope: true }, 3]).map((x) => x.id)).toEqual(['ok']);
  });
  it('links are routes only; unknown routes open nothing', () => {
    expect(linkOf({ route: 'issues', params: {} })?.pathname).toBe('/(app)/issues');
    expect(linkOf({ route: 'customer', params: { id: 'c-1' } })).toEqual({ pathname: '/(app)/customer/[id]', params: { id: 'c-1' } });
    expect(linkOf({ route: 'nowhere', params: {} })).toBeNull();
    expect(linkOf(null)).toBeNull();
    // backend 80324c8: plan.submitted reaches the owner's manager → the approvals inbox (not "My plan")
    expect(linkOf({ route: 'plans', params: { id: 'p-1' } }, 'plan.submitted')).toEqual({ pathname: '/(app)/approvals' });
    expect(linkOf({ route: 'plans', params: { id: 'p-1' } }, 'plan.published')).toEqual({ pathname: '/(app)/plans', params: { plan: 'p-1' } });
  });
  it('mock push token: per device, registered again only when token or user changed', () => {
    const t = mockPushToken('dev-1');
    expect(t).toEqual({ provider: 'MOCK', token: 'mock-push-dev-1' });
    expect(pushTokenNeedsRegistration(null, t.token, 'u-1')).toBe(true);
    expect(pushTokenNeedsRegistration({ id: 'p', token: t.token, userId: 'u-1' }, t.token, 'u-1')).toBe(false);
    expect(pushTokenNeedsRegistration({ id: 'p', token: t.token, userId: 'u-1' }, t.token, 'u-2')).toBe(true);
  });
});

describe('§10.3 Phase 9 records + ops', () => {
  it('pulled changes: local work wins until pushed; tombstones delete; unknown entities are kept', () => {
    expect(planFieldChange('tasks', { entity: 'task', id: 't1', version: 2, record: { id: 't1' } } as never, true)).toEqual({ kind: 'skip', reason: 'LOCAL_WORK' });
    expect(planFieldChange('tasks', { entity: 'task', id: 't1', deleted: true } as never, false)).toEqual({ kind: 'delete', entity: 'task', id: 't1' });
    expect(planFieldChange('leave', { entity: 'leave_balance_v2', id: 'b', record: { id: 'b', version: 3 } } as never, false)).toMatchObject({ kind: 'upsert', row: { entity: 'leave_balance_v2', dataset: 'leave', version: 3 } });
    expect(fieldRowOfServerRecord('expense_claim', { id: 'e1', version: 4 }, 'x')).toMatchObject({ dataset: 'expenses', version: 4 });
    // Review L7: an unknown entity is never filed under a pull dataset (a reset of that dataset would wipe it).
    expect(fieldRowOfServerRecord('future_thing', { id: 'z1' }, 'x').dataset).toBe('unknown');
  });
  it('op builders: operation per action, validation before queueing', () => {
    const leave = leaveRequestOp('l1', { typeCode: 'CL', fromDate: '2026-12-22', toDate: '2026-12-23', reason: 'Trip' });
    expect(leave.op).toMatchObject({ entity: 'leave_request', entityId: 'l1', op: 'CREATE', baseVersion: null });
    expect(leave.local?.dataset).toBe('leave');
    expect(() => leaveRequestOp('l2', { typeCode: 'CL', fromDate: '2026-12-23', toDate: '2026-12-22', reason: 'x' })).toThrow(FieldOpError);
    expect(() => correctionOp('c1', { date: '2026-12-30', kind: 'MISSED_CHECK_IN', reasonCode: 'FORGOT' } as never, '2026-12-21')).toThrow(FieldOpError);
    expect(cancelOp('leave_request', 'l1', 2).op).toMatchObject({ op: 'ACTION', action: 'cancel', baseVersion: 2 });
    expect(taskActionOp('t1', 'submit', 3, { evidenceFileIds: ['f1'] }).op).toMatchObject({ entity: 'task', action: 'submit', baseVersion: 3, payload: { evidenceFileIds: ['f1'] } });
    // simulator M10: the local copy moves to the target state (chain offline); without a target nothing local changes
    expect(taskActionOp('t1', 'accept', 3, {}, { current: { id: 't1', status: 'OPEN', title: 'x' }, status: 'ACCEPTED', statusCategory: 'IN_PROGRESS' }).local).toEqual({ entity: 'task', id: 't1', dataset: 'tasks', record: { id: 't1', status: 'ACCEPTED', statusCategory: 'IN_PROGRESS', statusLabels: null, title: 'x' } });
    expect(taskActionOp('t1', 'accept', 3).local).toBeNull();
    const draft = { periodFrom: '2026-12-01', periodTo: '2026-12-21', items: [] };
    expect(expenseDraftOp('e1', draft, null).op.op).toBe('CREATE');
    expect(expenseDraftOp('e1', draft, { version: 2 }).op).toMatchObject({ op: 'UPDATE', baseVersion: 2 });
    expect(expenseActionOp('e1', 'submit', 3).op).toMatchObject({ op: 'ACTION', action: 'submit' });
  });
  it('evidence flag of a record: upload pending / evidence missing', () => {
    expect(evidenceFlagOf({ flags: ['EVIDENCE_MISSING'] })).toBe('missing');
    expect(evidenceFlagOf({ flags: [] })).toBeNull();
  });
  it('entities / datasets belong to modules; gates fail closed without permissions', () => {
    expect(ENTITY_MODULE.task).toBe('tasks');
    expect(ENTITY_MODULE.leave_request).toBe('attendance');
    expect(DATASET_MODULE.expenses).toBe('expenses');
    const none = { permissions: [] as string[], authzVersion: 1 };
    expect(canUseLeave(none)).toBe(false);
    expect(canExecuteTasks(none)).toBe(false);
    expect(canBeTracked({ permissions: ['att.record.mark'], authzVersion: 1 })).toBe(true);
    expect(canPullDataset({ permissions: ['task.record.view'], authzVersion: 1 } as never, 'tasks')).toBe(true);
    expect(canPullDataset(none as never, 'tasks')).toBe(false);
    expect(pushPermissionsFor({ entity: 'task', op: 'ACTION' }).length).toBeGreaterThan(0);
  });
  it('the inbox is in the drawer whenever the notifications module is on', () => {
    expect(resolveNavigation({ permissions: [], modules: ['notifications'] }).drawer.some((e) => e.key === 'notifications')).toBe(true);
    expect(resolveNavigation({ permissions: [], modules: ['visits'] }).drawer.some((e) => e.key === 'notifications')).toBe(false);
  });
});

describe('sync engine: deviceTime + optional Phase 9 datasets', () => {
  const applier: LocalApplier = { async onAccepted() {}, async applyChanges() {}, async resetDataset() {}, async applyServerRecord() {} };
  it('every push carries the phone time (server corrects clock skew)', async () => {
    const metas: (PushMeta | undefined)[] = [];
    const transport: SyncTransport = {
      async push(ops: PushRequestItem[], meta?: PushMeta) {
        metas.push(meta);
        return ops.map((o) => ({ operationId: o.operationId, status: 'ACCEPTED' as const, serverVersion: 1, serverRecord: { id: o.entityId, version: 1 } }));
      },
      async pull(): Promise<PullResponse> {
        return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
      },
    };
    let i = 0;
    const engine = new SyncEngine({ store: new MemoryOutboxStore(), transport, applier, cursors: new MemoryCursorStore(), uuid: () => `op-${++i}`, jitter: () => 1, datasets: [], now: () => Date.parse('2026-12-21T10:00:00Z') });
    await engine.enqueue({ entity: 'leave_request', entityId: 'l1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    expect(metas).toEqual([{ deviceTime: '2026-12-21T10:00:00.000Z' }]);
  });
  it('an older server that does not know a Phase 9 dataset: skipped, the others still pull', async () => {
    const pulled: string[] = [];
    const transport: SyncTransport = {
      async push() {
        return [];
      },
      async pull(ds: string): Promise<PullResponse> {
        if (ds === 'tasks') throw new TransportError('VALIDATION_FAILED', 'dataset: unknown', false, [{ path: 'dataset', code: 'INVALID' }] as never);
        pulled.push(ds);
        return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
      },
    };
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), transport, applier, cursors: new MemoryCursorStore(), uuid: () => 'x', jitter: () => 1,
      datasets: ['customers', 'tasks', 'leave'], optionalDatasets: ['tasks', 'leave'],
    });
    const report = await engine.syncNow();
    expect(report.error).toBeFalsy();
    expect(report.skippedDatasets).toContain('tasks');
    expect(pulled).toEqual(['customers', 'leave']);
  });
  it('review M8: any other validation error of an optional dataset (bad cursor) is NOT read as an older server', async () => {
    expect(isUnknownDataset('VALIDATION_FAILED', [{ path: 'cursor', code: 'INVALID' }])).toBe(false);
    expect(isUnknownDataset('NOT_FOUND', undefined)).toBe(false);
    expect(isUnknownDataset('VALIDATION_FAILED', { issues: [{ path: 'dataset', code: 'INVALID' }] })).toBe(true);
    const transport: SyncTransport = {
      async push() {
        return [];
      },
      async pull(ds: string): Promise<PullResponse> {
        if (ds === 'tasks') throw new TransportError('VALIDATION_FAILED', 'cursor', false, [{ path: 'cursor', code: 'INVALID' }] as never);
        return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
      },
    };
    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), transport, applier, cursors: new MemoryCursorStore(), uuid: () => 'x', jitter: () => 1,
      datasets: ['tasks'], optionalDatasets: ['tasks'],
    });
    const report = await engine.syncNow();
    expect(report.error).toBe('VALIDATION_FAILED');
    expect(report.skippedDatasets ?? []).not.toContain('tasks');
  });
});

describe('§1 file upload queue (files after data, never deleted)', () => {
  function setup(transport: Partial<FileTransport> = {}, parentSynced: (id: string) => Promise<boolean> = async () => true) {
    const store = new MemoryFileRefStore();
    const calls: string[] = [];
    const t: FileTransport = {
      async presign(body) {
        calls.push(`presign:${body.fileId}`);
        return { fileId: body.fileId!, method: 'PUT', url: `mock://${body.fileId}`, headers: {}, expiresAt: '', maxBytes: 1e9, status: 'PENDING_UPLOAD' };
      },
      async put(_t, f) {
        calls.push(`put:${f.id}`);
      },
      async complete(id) {
        calls.push(`complete:${id}`);
        return { id, purpose: 'TASK_EVIDENCE', status: 'READY', flags: [] };
      },
      async get(id) {
        calls.push(`get:${id}`);
        return { status: 'READY' };
      },
      ...transport,
    };
    let i = 0;
    const q = new FileUploadQueue({ store, transport: t, parentSynced, uuid: () => `u${++i}`, now: () => 1_000, jitter: () => 1 });
    return { store, q, calls };
  }
  const file = (id: string, parentId: string | null = 't1') => ({ id, purpose: 'TASK_EVIDENCE' as const, localUri: `file:///${id}.jpg`, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), parentType: parentId ? 'task' : null, parentId });

  it('waits for its record to reach the server, then presign → PUT → complete', async () => {
    let synced = false;
    const { store, q, calls } = setup({}, async () => synced);
    await q.add(file('f1'));
    expect((await q.run()).waiting).toBe(1);
    expect(calls).toEqual([]);
    synced = true;
    expect((await q.run()).uploaded).toBe(1);
    expect(calls).toEqual(['presign:f1', 'put:f1', 'complete:f1']);
    expect((await store.get('f1'))?.status).toBe('UPLOADED');
  });
  it('signed out while the first of two goes up: neither goes on under the next person; the first person back, each goes up once', async () => {
    let signedOut = false;
    const { store, q, calls } = setup({ async put() { if (!signedOut) raiseSessionNumber(); signedOut = true; } });
    await q.add(file('f1'));
    await q.add(file('f2'));
    await q.run();
    expect(calls.filter((c) => c.startsWith('presign'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('complete'))).toEqual([]);
    expect((await store.listAll()).map((f) => [f.status, f.attempts])).toEqual([['PENDING_UPLOAD', 1], ['PENDING_UPLOAD', 0]]);
    await q.run();
    await q.run();
    expect(calls.filter((c) => c.startsWith('complete')).sort()).toEqual(['complete:f1', 'complete:f2']);
    expect((await store.listAll()).every((f) => f.status === 'UPLOADED')).toBe(true);
  });
  // Review of 85cd624 (must 3): the bytes can take minutes, and another person's `complete` or `get` answers NOT_FOUND
  it.each<[string, Partial<FileTransport>]>([
    ['the bytes arrive', { async put() { raiseSessionNumber(); } }],
    ['the bytes fail', { async put() { raiseSessionNumber(); throw new ApiError('NETWORK_ERROR', 'x', true); } }],
    ['the file cannot be read any more', { async put() { raiseSessionNumber(); throw new FileReadError(); } }],
    ['the upload is refused', { async presign() { raiseSessionNumber(); throw new ApiError('NOT_FOUND', 'x', false); } }],
    ['the last step fails with "not known whether it was saved"', { async complete() { raiseSessionNumber(); throw new ApiError('CONFLICT', 'x', false, { reason: 'RESULT_UNKNOWN' }, 409); } }],
    ['the last step says "already finished"', { async complete() { raiseSessionNumber(); throw new ApiError('CONFLICT', 'x', false, { reason: 'NOT_PENDING' }, 409); } }],
  ])('another person signs in, then %s: nothing more is asked in their name, the photo waits as it was', async (_n, transport) => {
    const { store, q, calls } = setup(transport);
    await q.add(file('f1'));
    await q.add(file('f2'));
    const r = await q.run();
    expect(r).toMatchObject({ failed: 0, missing: 0 });
    expect(calls.filter((c) => /^(complete|get)|f2$/.test(c))).toEqual([]);
    expect(await store.get('f1')).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 1, lastError: null, nextAttemptAt: 0 });
    expect(await store.get('f2')).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 0 });
  });
  it('file gone from the phone → LOCAL_MISSING (kept, shown as evidence missing)', async () => {
    const { store, q } = setup({ async put() { throw new FileReadError(); } });
    await q.add(file('f1'));
    expect((await q.run()).missing).toBe(1);
    expect((await store.get('f1'))?.status).toBe('LOCAL_MISSING');
    expect(fileCounts(await store.listAll())).toEqual({ pending: 0, failed: 0, missing: 1, held: 0 });
  });
  it('offline → stays pending with backoff; permanent refusal → FAILED; retry puts it back', async () => {
    const offline = setup({ async presign() { throw new ApiError('NETWORK_ERROR', 'offline', true); } });
    await offline.q.add(file('f1'));
    await offline.q.add(file('f2'));
    const r = await offline.q.run();
    expect(r.retrying).toBe(1); // stops after the first network failure
    expect((await offline.store.get('f1'))?.status).toBe('PENDING_UPLOAD');

    const refused = setup({ async presign() { throw new ApiError('STORAGE_LIMIT_EXCEEDED', 'full', false); } });
    await refused.q.add(file('f1'));
    expect((await refused.q.run()).failed).toBe(1);
    expect((await refused.store.get('f1'))?.status).toBe('FAILED');
    await refused.q.retry('f1');
    expect((await refused.store.get('f1'))?.status).toBe('PENDING_UPLOAD');
  });
  it('review H5: a READY ticket (app died after complete) → UPLOADED without PUT / complete', async () => {
    const { store, q, calls } = setup({
      async presign(body) {
        calls.push(`presign:${body.fileId}`);
        return { fileId: body.fileId!, method: 'PUT', url: 'mock://x', headers: {}, expiresAt: '', maxBytes: 1e9, status: 'READY' };
      },
    });
    await q.add(file('f1'));
    expect((await q.run()).uploaded).toBe(1);
    expect(calls).toEqual(['presign:f1']);
    expect((await store.get('f1'))?.status).toBe('UPLOADED');
  });
  it('review H5: complete refused CONFLICT NOT_PENDING → success when GET /files/:id says READY; FAILED otherwise', async () => {
    const notPending = async () => { throw new ApiError('CONFLICT', 'not pending', false, { reason: 'NOT_PENDING' }); };
    const ok = setup({ complete: notPending });
    await ok.q.add(file('f1'));
    expect((await ok.q.run()).uploaded).toBe(1);
    expect(ok.calls).toEqual(['presign:f1', 'put:f1', 'get:f1']);
    expect((await ok.store.get('f1'))?.status).toBe('UPLOADED');
    const bad = setup({ complete: notPending, async get() { return { status: 'QUARANTINED' }; } });
    await bad.q.add(file('f1'));
    expect((await bad.q.run()).failed).toBe(1);
    expect((await bad.store.get('f1'))?.status).toBe('FAILED');
  });
  it('review H6: waits on the owner record (claim) when the parent is a child (expense item); NOT_FOUND while unsynced = waiting', async () => {
    const seen: string[] = [];
    let ownerSynced = false;
    const { store, q } = setup({}, async (id: string) => (seen.push(id), ownerSynced));
    await q.add({ ...file('r1', 'item-1'), parentType: 'expense_item', ownerEntityId: 'claim-1' });
    expect((await q.run()).waiting).toBe(1);
    expect(seen).toEqual(['claim-1']);
    // Synced as far as the phone knows, but the server does not see the parent yet → back to waiting, never FAILED.
    let synced = true;
    const racing = setup({ async presign() { synced = false; throw new ApiError('NOT_FOUND', 'parent', false); } }, async () => synced);
    await racing.q.add({ ...file('r2', 'item-2'), parentType: 'expense_item', ownerEntityId: 'claim-2' });
    expect((await racing.q.run()).waiting).toBe(1);
    expect((await racing.store.get('r2'))).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 0 });
    ownerSynced = true;
    expect((await q.run()).uploaded).toBe(1);
    expect((await store.get('r1'))?.status).toBe('UPLOADED');
  });
  it('review M8: the local copy is released once the server has the bytes (and only then)', async () => {
    const store = new MemoryFileRefStore();
    const released: string[] = [];
    let fail = true;
    const t = {
      presign: async (body: { fileId?: string }) => ({ fileId: body.fileId!, method: 'PUT', url: 'mock://x', headers: {}, expiresAt: '', maxBytes: 1e9, status: 'PENDING_UPLOAD' }),
      put: async () => {
        if (fail) throw Object.assign(new Error('net'), { code: 'NETWORK_ERROR', retryable: true });
      },
      complete: async (id: string) => ({ id, purpose: 'TASK_EVIDENCE', status: 'READY', flags: [] }),
      get: async () => ({ status: 'READY' }),
    } as unknown as FileTransport;
    const q = new FileUploadQueue({ store, transport: t, parentSynced: async () => true, uuid: () => 'u', now: () => 1_000, jitter: () => 1, onUploaded: (f) => void released.push(f.localUri) });
    await q.add(file('f7', null));
    await q.run({ force: true });
    expect(released).toEqual([]);
    fail = false;
    await q.run({ force: true });
    expect(released).toEqual(['file:///f7.jpg']);
    expect((await store.get('f7'))?.status).toBe('UPLOADED');
  });
  it('review M8: a file whose scan is still running (complete → PENDING_UPLOAD) keeps its local copy', async () => {
    const store = new MemoryFileRefStore();
    const released: string[] = [];
    const t = {
      presign: async (body: { fileId?: string }) => ({ fileId: body.fileId!, method: 'PUT', url: 'mock://x', headers: {}, expiresAt: '', maxBytes: 1e9, status: 'PENDING_UPLOAD' }),
      put: async () => undefined,
      complete: async (id: string) => ({ id, purpose: 'TASK_EVIDENCE', status: 'PENDING_UPLOAD', flags: [] }),
      get: async () => ({ status: 'PENDING_UPLOAD' }),
    } as unknown as FileTransport;
    const q = new FileUploadQueue({ store, transport: t, parentSynced: async () => true, uuid: () => 'u', now: () => 1_000, jitter: () => 1, onUploaded: (f) => void released.push(f.localUri) });
    await q.add(file('f8', null));
    await q.run({ force: true });
    expect((await store.get('f8'))?.status).toBe('UPLOADED');
    expect(released).toEqual([]);
  });
  it('app killed mid-upload → UPLOADING goes back to the queue', async () => {
    const store = new MemoryFileRefStore();
    await store.insert({ ...(await new FileUploadQueue({ store: new MemoryFileRefStore(), transport: {} as FileTransport, parentSynced: async () => true, uuid: () => 'x' }).add(file('f9'))), status: 'UPLOADING' });
    expect(await store.resetInFlight()).toBe(1);
    expect(await store.get('f9')).toMatchObject({ status: 'PENDING_UPLOAD', attempts: 1 });
  });
});

describe('mock server (Phase 9 shapes)', () => {
  function mock(modules = ['gps_tracking', 'notifications', 'tasks', 'expenses', 'attendance']) {
    const mem = new Map<string, string>();
    const kv = {
      getItem: async (k: string) => mem.get(k) ?? null,
      setItem: async (k: string, v: string) => void mem.set(k, v),
      removeItem: async (k: string) => void mem.delete(k),
    };
    const accepted: string[] = [];
    const m = createMockFieldwork({
      kv: kv as never, now: () => Date.parse('2026-12-21T10:00:00Z'), today: () => '2026-12-21',
      user: async () => ({ id: 'u-1', name: 'Demo', permissions: [] }), modules: async () => modules,
      disclosureVersion: async () => 'v1', acceptPhase4Disclosure: async (v) => void accepted.push(v), gpsPolicy: () => ({ mode: 'PERIODIC' }),
    });
    return { m, kv, accepted };
  }
  it('consent: accept the current pair; a policy change asks again; an old pair is STALE', async () => {
    const { m, kv, accepted } = mock();
    const c1 = await m.trackingConfig();
    expect(c1.consent.accepted).toBe(false);
    await m.trackingConsent(consentBody(c1, 'v1'));
    expect(accepted).toEqual(['v1']);
    expect((await m.trackingConfig()).consent.accepted).toBe(true);
    await kv.setItem(MOCK_TRACKING_REVISION_KEY, '1');
    const c2 = await m.trackingConfig();
    expect(c2.consent.accepted).toBe(false);
    expect(c2.consent.policyHash).not.toBe(c1.consent.policyHash);
    await expect(m.trackingConsent(consentBody(c1, 'v1'))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('tracking module off → MODULE_NOT_ENABLED', async () => {
    await expect(mock(['notifications']).m.trackingConfig()).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED' });
  });
  it('notifications: unread count, mark read, push token idempotent', async () => {
    const { m } = mock();
    const before = await m.notificationCount();
    expect(before).toBeGreaterThan(0);
    await m.markRead({ all: true });
    expect(await m.notificationCount()).toBe(0);
    const a = await m.registerPushToken(mockPushToken('d1'));
    const b = await m.registerPushToken(mockPushToken('d1'));
    expect(a.id).toBe(b.id);
  });
  it('pull: deltas after the cursor, then an applied op shows up once', async () => {
    const { m } = mock();
    const first = await m.pull('tasks', null);
    expect(first.changes.length).toBe(2);
    const again = await m.pull('tasks', first.nextCursor);
    expect(again.changes).toEqual([]);
    const task = first.changes.find((c) => (c.record as { status?: string })?.status === 'OPEN')!;
    const res = await m.applyOp({ operationId: 'o1', entity: 'task', entityId: task.id, op: 'ACTION', action: 'accept', payload: {}, baseVersion: 1 } as never);
    expect(res.status).toBe('ACCEPTED');
    expect((await m.pull('tasks', first.nextCursor)).changes.map((c) => c.id)).toEqual([task.id]);
  });
  it('task conflicts are visible (server version moved on); evidence required for merchandising', async () => {
    const { m } = mock();
    const { changes } = await m.pull('tasks', null);
    const merch = changes.find((c) => (c.record as { categoryCode?: string })?.categoryCode === 'MERCHANDISING')!;
    const conflict = await m.applyOp({ operationId: 'o1', entity: 'task', entityId: merch.id, op: 'ACTION', action: 'start', payload: {}, baseVersion: 9 } as never);
    expect(conflict.status).toBe('CONFLICT');
    // Workflow task v2: start only from ACCEPTED.
    const early = await m.applyOp({ operationId: 'o2', entity: 'task', entityId: merch.id, op: 'ACTION', action: 'start', payload: {}, baseVersion: 1 } as never);
    expect(early).toMatchObject({ status: 'REJECTED', error: { code: 'INVALID_TRANSITION' } });
    await m.applyOp({ operationId: 'o3', entity: 'task', entityId: merch.id, op: 'ACTION', action: 'accept', payload: {}, baseVersion: 1 } as never);
    await m.applyOp({ operationId: 'o4', entity: 'task', entityId: merch.id, op: 'ACTION', action: 'start', payload: {}, baseVersion: 2 } as never);
    const noEvidence = await m.applyOp({ operationId: 'o5', entity: 'task', entityId: merch.id, op: 'ACTION', action: 'submit', payload: {}, baseVersion: 3 } as never);
    // §11.7: the category's evidence rule (photo + gps here) names every missing kind.
    expect(noEvidence).toMatchObject({ status: 'REJECTED', error: { code: 'EVIDENCE_REQUIRED', details: { missing: ['photo', 'gps'] } } });
    const ok = await m.applyOp({ operationId: 'o6', entity: 'task', entityId: merch.id, op: 'ACTION', action: 'submit', payload: { evidenceFileIds: ['f-1'], lat: 18.5, lng: 73.8, comment: 'Done' }, baseVersion: 3 } as never);
    expect(ok.status).toBe('ACCEPTED');
    expect(ok.serverRecord).toMatchObject({ status: 'SUBMITTED', attachmentFileIds: ['f-1'], lastComment: 'Done' });
  });
  it('§11.8 expense claim: UPDATE of a non-draft is a visible CONFLICT (NOT_DRAFT); submit needs items; withdraw DRAFT → CANCELLED', async () => {
    const { m } = mock();
    const { changes } = await m.pull('expenses', null);
    const claim = changes[0]!;
    expect((claim.record as { number: string }).number).toMatch(/^CLM-\d{4}-\d{5}$/);
    const id = '00000000-0000-4000-9100-00000000aaaa';
    await m.applyOp({ operationId: 'e1', entity: 'expense_claim', entityId: id, op: 'CREATE', payload: { periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [] }, baseVersion: null } as never);
    const empty = await m.applyOp({ operationId: 'e2', entity: 'expense_claim', entityId: id, op: 'ACTION', action: 'submit', payload: {}, baseVersion: 1 } as never);
    expect(empty).toMatchObject({ status: 'REJECTED', error: { code: 'VALIDATION_FAILED', details: { issues: [{ path: 'items', code: 'EMPTY' }] } } });
    await m.applyOp({ operationId: 'e3', entity: 'expense_claim', entityId: id, op: 'UPDATE', payload: { periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [{ id: 'i1', typeCode: 'TA', date: '2026-12-01', amount: 50 }] }, baseVersion: 1 } as never);
    const sub = await m.applyOp({ operationId: 'e4', entity: 'expense_claim', entityId: id, op: 'ACTION', action: 'submit', payload: {}, baseVersion: 2 } as never);
    expect(sub.serverRecord).toMatchObject({ status: 'SUBMITTED', totalAmount: 50, itemCount: 1 });
    const edit = await m.applyOp({ operationId: 'e5', entity: 'expense_claim', entityId: id, op: 'UPDATE', payload: { periodFrom: '2026-12-01', periodTo: '2026-12-02', items: [] }, baseVersion: 3 } as never);
    expect(edit).toMatchObject({ status: 'CONFLICT', error: { code: 'CONFLICT', details: { reason: 'NOT_DRAFT' } } });
    const back = await m.applyOp({ operationId: 'e6', entity: 'expense_claim', entityId: id, op: 'ACTION', action: 'withdraw', payload: {}, baseVersion: 3 } as never);
    expect(back.serverRecord).toMatchObject({ status: 'DRAFT' });
    const gone = await m.applyOp({ operationId: 'e7', entity: 'expense_claim', entityId: id, op: 'ACTION', action: 'withdraw', payload: {}, baseVersion: 4 } as never);
    expect(gone.serverRecord).toMatchObject({ status: 'CANCELLED' });
  });
  it('files: presign is idempotent by the phone id; the hash must match on complete', async () => {
    const { m } = mock();
    const body = { fileId: 'f1', purpose: 'TASK_EVIDENCE' as const, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64) };
    expect((await m.presignUpload(body)).fileId).toBe('f1');
    expect((await m.presignUpload(body)).fileId).toBe('f1');
    await expect(m.completeFile('f1', 'b'.repeat(64))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await m.completeFile('f1', 'a'.repeat(64))).status).toBe('READY');
    // Review H5: like the server — a READY file answers a ticket with status READY, a second complete is NOT_PENDING.
    expect((await m.presignUpload(body)).status).toBe('READY');
    await expect(m.completeFile('f1', 'a'.repeat(64))).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'NOT_PENDING' } });
    expect((await m.getFile('f1')).status).toBe('READY');
  });
  it('files: a parent the caller cannot see yet → 404 NOT_FOUND (the queue waits for its record)', async () => {
    const { m } = mock();
    const body = { fileId: 'r1', purpose: 'EXPENSE_RECEIPT' as const, mime: 'image/jpeg', sizeBytes: 10, sha256: 'a'.repeat(64), parent: { type: 'expense_item', id: 'item-x' } };
    await expect(m.presignUpload(body)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await m.applyOp({ operationId: 'c1', entity: 'expense_claim', entityId: 'claim-x', op: 'CREATE', payload: { periodFrom: '2026-12-01', periodTo: '2026-12-01', items: [{ id: 'item-x', typeCode: 'TA', date: '2026-12-01', amount: 1 }] }, baseVersion: null } as never);
    expect((await m.presignUpload(body)).status).toBe('PENDING_UPLOAD');
  });
});

describe('§11.1–§11.4 refusal texts', () => {
  it('§11.6–§11.8: visit / task / expense refusals, MIN_DURATION / OPTION / EMPTY issues and every evidence kind have their text', () => {
    expect(describeError(new ApiError('BLOCKED_BY_POLICY' as never, 'x', false, { reason: 'OUT_OF_RADIUS', distanceM: 350.6, radiusM: 100 }))).toEqual({ key: 'errors.field.OUT_OF_RADIUS_m', params: { distance: 351, radius: 100 } });
    for (const reason of ['UNPLANNED_NOT_ALLOWED', 'ATTENDANCE_REQUIRED', 'NOT_JOINABLE', 'NOT_ASSIGNEE', 'NOT_DRAFT']) {
      expect(describeError(new ApiError('FORBIDDEN', 'x', false, { reason })).key).toBe(`errors.field.${reason}`);
    }
    expect(describeError(new ApiError('VALIDATION_FAILED', 'x', false, [{ path: 'payload', code: 'MIN_DURATION', params: { minutes: 3.7, required: 10 } }]))).toEqual({ key: 'errors.field.MIN_DURATION_n', params: { minutes: 3, required: 10 } });
    expect(describeError(new ApiError('VALIDATION_FAILED', 'x', false, [{ path: 'payload.purposeCode', code: 'OPTION' }])).key).toBe('errors.field.OPTION');
    expect(describeError(new ApiError('VALIDATION_FAILED', 'x', false, [{ path: 'items', code: 'EMPTY' }])).key).toBe('errors.field.EMPTY');
    // §11.9.8: a field with its own text; any other field or code keeps the general one
    for (const wrap of [(x: unknown) => x, (x: unknown) => ({ issues: x })]) {
      const key = (path: string, code: string) => describeError(new ApiError('VALIDATION_FAILED', 'x', false, wrap([{ path, code }]))).key;
      expect(key('comment', 'REQUIRED')).toBe('errors.EVIDENCE_REQUIRED_comment');
      expect(key('payload.evidenceFileIds.0', 'NOT_ALLOWED')).toBe('errors.field.FILE_NOT_ALLOWED');
      expect(key('comment', 'TOO_LONG')).toBe('errors.VALIDATION_FAILED');
      expect(key('lat', 'NOT_ALLOWED')).toBe('errors.VALIDATION_FAILED');
    }
    for (const kind of ['photo', 'signature', 'form', 'outcome', 'gps', 'comment']) {
      expect(describeError(new ApiError('EVIDENCE_REQUIRED', 'x', false, { missing: [kind] })).key).toBe(`errors.EVIDENCE_REQUIRED_${kind}`);
    }
    expect(describeError(new ApiError('EVIDENCE_REQUIRED', 'x', false, { missing: ['unknown'] })).key).toBe('errors.EVIDENCE_REQUIRED');
  });
  it('details.reason picks its own text (with the numbers the server sent)', () => {
    expect(describeError(new ApiError('BLOCKED_BY_POLICY' as never, 'x', false, { reason: 'OUTSIDE_GEOFENCE', distanceM: 412.4, radiusM: 200 }))).toEqual({ key: 'errors.field.OUTSIDE_GEOFENCE_m', params: { distance: 412, radius: 200 } });
    expect(describeError(new ApiError('CONFLICT', 'x', false, { reason: 'OPEN_DAY_EXISTS', dayId: 'd', date: '2026-12-20' }))).toEqual({ key: 'errors.field.OPEN_DAY_EXISTS_date', params: { date: '2026-12-20' } });
    expect(describeError(new ApiError('FORBIDDEN', 'x', false, { reason: 'MOCK_LOCATION' })).key).toBe('errors.field.MOCK_LOCATION');
    expect(describeError(new ApiError('INSUFFICIENT_BALANCE', 'x', false, { available: 1.5, requested: 3 }))).toEqual({ key: 'errors.INSUFFICIENT_BALANCE_available', params: { available: 1.5 } });
    expect(describeError(new ApiError('CONSENT_REQUIRED', 'x', false)).key).toBe('errors.CONSENT_REQUIRED');
  });
});
