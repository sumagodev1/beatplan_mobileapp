/**
 * PHASE7_CONTRACT §11.7 on the phone: visit workflow v2 (unplanned entry state, cancel / request reschedule with a
 * required comment, EVIDENCE_REQUIRED resolved from Sync), approval display labels (§11.7.3), daily bootstrap refresh
 * (§11.7.8) and customer status read from the `customer_status` master metadata (§11.5). The mock server mirrors the
 * backend's sync-push rules.
 */
import { createMockApi } from '../core/api/mockApi';
import { ApiError } from '../core/api/types';
import { describeError } from '../core/api/errorText';
import { demoBootstrap, demoMasters } from '../core/api/mockData';
import { MOCK_REVOKED_PERMISSIONS_KEY } from '../core/api/mockAuth';
import { approvalDisplay, approvalSummarySchema, approvalTitle, pickLabel } from '../core/approvals';
import { canCreateUnplannedVisit, SEED_LOCATION_DISCLOSURE_VERSION, VISIT_UNPLANNED_PERMISSION } from '../core/authz';
import { findDuplicates } from '../core/customers/duplicates';
import { isActiveCustomer, isActiveStatus } from '../core/customers/record';
import { bootstrapStale, BOOTSTRAP_MAX_AGE_MS } from '../core/device/heartbeat';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import { SyncEngine } from '../core/sync/syncEngine';
import type { LocalApplier, SyncTransport } from '../core/sync/types';
import type { WorkflowDef } from '../core/api/contracts';
import { actionLabel, availableActions, needsComment, needsGps, transitionFor, unplannedEntryState } from '../core/workflow/workflow';
import { evidenceMissing, evidenceResolvable, forbiddenText } from '../ui/syncGroups';

const wf = demoBootstrap.workflows.visit;
const statuses = demoMasters.filter((m) => m.listKey === 'customer_status');

describe('visit workflow v2 helpers (tenant data)', () => {
  it('UNPLANNED is the unplanned entry state; PLANNED offers cancel / reschedule with a required comment', () => {
    expect(unplannedEntryState(wf)?.code).toBe('UNPLANNED');
    expect(availableActions(wf, 'UNPLANNED')).toEqual(['check_in']);
    expect(availableActions(wf, 'RESCHEDULE_REQUESTED').sort()).toEqual(['cancel', 'check_in']);
    expect(needsComment(transitionFor(wf, 'PLANNED', 'cancel'))).toBe(true);
    expect(needsComment(transitionFor(wf, 'PLANNED', 'request_reschedule'))).toBe(true);
    expect(needsComment(transitionFor(wf, 'PLANNED', 'check_in'))).toBe(false);
    expect(needsGps({ evidence: { gps: true } })).toBe(true);
    expect(needsComment({ evidence: { comment: true } })).toBe(true);
  });
  it('action names come from the transition labels (en / hi / mr)', () => {
    expect(actionLabel(wf, 'request_reschedule', 'en', 'PLANNED')).toBe('Request reschedule');
    expect(actionLabel(wf, 'cancel', 'hi', 'PLANNED')).toBe('रद्द करें');
    expect(actionLabel(wf, 'cancel', 'mr', 'RESCHEDULE_REQUESTED')).toBe('रद्द करा');
    expect(actionLabel(wf, 'check_in', 'en', 'PLANNED')).toBeNull();
  });
  it('a workflow without an extra entry state offers no unplanned visit', () => {
    const v1: WorkflowDef = {
      states: wf.states.filter((s) => ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'MISSED'].includes(s.code)),
      transitions: wf.transitions.filter((t) => ['check_in', 'complete', 'mark_missed'].includes(t.action) && t.from !== 'UNPLANNED' && t.from !== 'RESCHEDULE_REQUESTED'),
    };
    expect(unplannedEntryState(v1)).toBeNull();
  });
  it('unplanned visits need visit.unplanned.create (not just the visit create gate)', () => {
    const boot = (permissions: string[]) => ({ permissions, authzVersion: 1 });
    expect(canCreateUnplannedVisit(boot(['visit.record.create', VISIT_UNPLANNED_PERMISSION]))).toBe(true);
    expect(canCreateUnplannedVisit(boot(['visit.record.create']))).toBe(false);
    expect(canCreateUnplannedVisit(boot([]))).toBe(false);
  });
});

function kvMem() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
async function setup(revoked: string[] = []) {
  const kv = kvMem();
  if (revoked.length) await kv.setItem(MOCK_REVOKED_PERMISSIONS_KEY, JSON.stringify(revoked));
  const api = createMockApi({ kv, platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0 });
  await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  const transport: SyncTransport = { push: async (ops) => (await api.syncPush(ops)).results, pull: async (ds, c) => api.syncPull(ds, c) };
  const accepted: Record<string, unknown>[] = [];
  const applier: LocalApplier = {
    async onAccepted(_op, r) { if (r.serverRecord) accepted.push(r.serverRecord); },
    async applyChanges() {},
    async resetDataset() {},
    async applyServerRecord() {},
  };
  let n = 0;
  const store = new MemoryOutboxStore();
  const engine = new SyncEngine({ store, transport, applier, cursors: new MemoryCursorStore(), uuid: () => `op-${++n}`, jitter: () => 1, datasets: [] });
  return { engine, accepted };
}

describe('sync push visit rules (mock mirrors sync-push.service)', () => {
  it('CREATE with payload.status UNPLANNED starts there; check-in follows', async () => {
    const { engine, accepted } = await setup();
    await engine.enqueue({ entity: 'attendance', entityId: 'att-open', op: 'CREATE', payload: { checkInAt: '2000-01-01T00:00:00.000Z' }, baseVersion: null }); // attendance first
    const create = await engine.enqueue({ entity: 'visit', entityId: 'v-u1', op: 'CREATE', payload: { customerId: 'c-1', plannedDate: '2026-12-16', status: 'UNPLANNED' }, baseVersion: null });
    await engine.enqueue({ entity: 'visit', entityId: 'v-u1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS', checkInLat: 20, checkInLng: 73 }, baseVersion: null, dependsOn: create.operationId });
    const r = await engine.syncNow();
    expect(r.accepted).toBe(3);
    const visits = accepted.filter((a) => (a as { id?: string }).id === 'v-u1');
    expect(visits[0]).toMatchObject({ id: 'v-u1', status: 'UNPLANNED' });
    expect(visits[1]).toMatchObject({ id: 'v-u1', status: 'IN_PROGRESS' });
  });
  it('UNPLANNED without visit.unplanned.create → FORBIDDEN { permission }; a non-entry start state → INVALID_TRANSITION', async () => {
    const { engine } = await setup([VISIT_UNPLANNED_PERMISSION]);
    await engine.enqueue({ entity: 'visit', entityId: 'v-u2', op: 'CREATE', payload: { customerId: 'c-1', plannedDate: '2026-12-16', status: 'UNPLANNED' }, baseVersion: null });
    await engine.enqueue({ entity: 'visit', entityId: 'v-u3', op: 'CREATE', payload: { customerId: 'c-1', plannedDate: '2026-12-16', status: 'IN_PROGRESS' }, baseVersion: null });
    await engine.syncNow();
    const ops = await engine.listOperations();
    expect(ops.find((o) => o.entityId === 'v-u2')).toMatchObject({ status: 'FAILED', lastErrorCode: 'FORBIDDEN', lastErrorDetails: { permission: VISIT_UNPLANNED_PERMISSION } });
    expect(ops.find((o) => o.entityId === 'v-u3')).toMatchObject({ status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION' });
  });
  it('cancel without a comment → EVIDENCE_REQUIRED { missing: [comment] }; adding it from Sync resends under a new id → accepted, comment = notes', async () => {
    const { engine, accepted } = await setup();
    const op = await engine.enqueue({ entity: 'visit', entityId: 'v-2026-12-16-1', op: 'ACTION', action: 'cancel', payload: { status: 'CANCELLED' }, baseVersion: 1 });
    await engine.syncNow();
    const failed = (await engine.listOperations()).find((o) => o.operationId === op.operationId)!;
    expect(failed).toMatchObject({ status: 'FAILED', lastErrorCode: 'EVIDENCE_REQUIRED', lastErrorDetails: { missing: ['comment'] } });
    expect(evidenceMissing(failed)).toEqual(['comment']);
    expect(evidenceResolvable(evidenceMissing(failed))).toBe(true);
    const again = await engine.resubmitWithPayload(op.operationId, { comment: 'Shop closed for renovation' });
    expect(again!.operationId).not.toBe(op.operationId);
    expect(again!.seq).toBe(op.seq);
    expect(again).toMatchObject({ status: 'QUEUED', lastErrorCode: null, payload: { status: 'CANCELLED', comment: 'Shop closed for renovation' } });
    await engine.syncNow();
    expect(accepted.at(-1)).toMatchObject({ status: 'CANCELLED', notes: 'Shop closed for renovation' });
    expect(accepted.at(-1)).not.toHaveProperty('comment');
    // Only a refused op can be resubmitted.
    expect(await engine.resubmitWithPayload(again!.operationId, { comment: 'x' })).toBeNull();
  });
  it('request_reschedule with payload.comment is accepted (RESCHEDULE_REQUESTED), then cancel is possible', async () => {
    const { engine, accepted } = await setup();
    const a = await engine.enqueue({ entity: 'visit', entityId: 'v-2026-12-16-2', op: 'ACTION', action: 'request_reschedule', payload: { status: 'RESCHEDULE_REQUESTED', comment: 'Owner away' }, baseVersion: 1 });
    await engine.enqueue({ entity: 'visit', entityId: 'v-2026-12-16-2', op: 'ACTION', action: 'cancel', payload: { status: 'CANCELLED', comment: 'Closed' }, baseVersion: 1, dependsOn: a.operationId });
    const r = await engine.syncNow();
    expect(r.accepted).toBe(2);
    expect(accepted.map((x) => x.status)).toEqual(['RESCHEDULE_REQUESTED', 'CANCELLED']);
  });
});

describe('Sync: readable evidence / anyOf', () => {
  const op = (code: string, details: Record<string, unknown> | null) => ({ status: 'FAILED' as const, lastErrorCode: code, lastErrorDetails: details });
  it('missing[] (else anyOf[]) is listed; gps + comment are resolvable on the phone, photo is not', () => {
    expect(evidenceMissing(op('EVIDENCE_REQUIRED', { missing: ['gps', 'comment', 'gps'] }))).toEqual(['gps', 'comment']);
    expect(evidenceMissing(op('EVIDENCE_REQUIRED', { anyOf: ['comment'] }))).toEqual(['comment']);
    expect(evidenceMissing(op('EVIDENCE_REQUIRED', null))).toEqual([]);
    expect(evidenceMissing(op('VALIDATION_FAILED', { missing: ['gps'] }))).toBeNull();
    expect(evidenceResolvable(['gps', 'comment'])).toBe(true);
    expect(evidenceResolvable(['photo'])).toBe(false);
    expect(evidenceResolvable([])).toBe(false);
  });
  it('FORBIDDEN by a transition names every permission of anyOf', () => {
    expect(forbiddenText(op('FORBIDDEN', { permission: 'visit.a', anyOf: ['visit.a', 'visit.b'] }))?.code).toBe('FORBIDDEN · visit.a / visit.b');
    expect(forbiddenText(op('FORBIDDEN', { permission: 'visit.a' }))?.code).toBe('FORBIDDEN · visit.a');
  });
  it('local EVIDENCE_REQUIRED errors read as what is needed', () => {
    expect(describeError(new ApiError('EVIDENCE_REQUIRED', '', false, { missing: ['gps'] }))).toEqual({ key: 'errors.EVIDENCE_REQUIRED_gps' });
    expect(describeError(new ApiError('EVIDENCE_REQUIRED', '', false, { missing: ['comment'] }))).toEqual({ key: 'errors.EVIDENCE_REQUIRED_comment' });
    expect(describeError(new ApiError('EVIDENCE_REQUIRED', '', false))).toEqual({ key: 'errors.EVIDENCE_REQUIRED' });
  });
});

describe('approval display labels (§11.7.3)', () => {
  const base = { id: 'a1', title: '', entityKey: 'asset', recordId: 'rec-12345678x', action: 'submit', fromState: 'DRAFT', toState: 'APPROVED', ruleKey: 'asset_purchase' };
  it('server labels win (user language, then English); keys are the fallback; a bad value reads as {}', () => {
    const item = approvalSummarySchema.parse({
      ...base,
      entityLabels: { en: 'Asset', mr: 'मालमत्ता' },
      actionLabels: { en: 'Submit for approval' },
      fromStateLabels: {},
      toStateLabels: 'oops',
    });
    expect(item.ruleLabels).toEqual({});
    expect(item.toStateLabels).toEqual({});
    expect(approvalDisplay(item, 'mr')).toEqual({ entity: 'मालमत्ता', action: 'Submit for approval', from: 'DRAFT', to: 'APPROVED', rule: 'asset_purchase' });
    expect(approvalTitle(item, 'mr')).toBe('मालमत्ता rec-1234');
    expect(pickLabel(undefined, 'hi', 'key')).toBe('key');
  });
  it('an older server without the label fields still parses', () => {
    const item = approvalSummarySchema.parse(base);
    expect(approvalDisplay(item, 'en')).toMatchObject({ entity: 'asset', action: 'submit' });
  });
});

describe('daily bootstrap refresh (§11.7.8)', () => {
  const at = (iso: string) => new Date(iso).getTime();
  it('stale when never stamped, 24 h old, fetched on an earlier day, or the clock went back', () => {
    expect(bootstrapStale(null, Date.now())).toBe(true);
    expect(bootstrapStale(at('2026-12-16T09:00:00'), at('2026-12-16T18:00:00'))).toBe(false);
    expect(bootstrapStale(at('2026-12-16T23:00:00'), at('2026-12-17T07:00:00'))).toBe(true);
    expect(bootstrapStale(at('2026-12-16T09:00:00'), at('2026-12-16T09:00:00') + BOOTSTRAP_MAX_AGE_MS)).toBe(true);
    expect(bootstrapStale(at('2026-12-16T09:00:00'), at('2026-12-16T08:00:00'))).toBe(true);
    expect(bootstrapStale(Number.NaN, Date.now())).toBe(true);
  });
});

describe('customer status from customer_status metadata.active (§11.5)', () => {
  it('metadata decides (CLOSED is inactive too); fallback is the code INACTIVE; no status = active', () => {
    expect(isActiveStatus('ACTIVE', statuses)).toBe(true);
    expect(isActiveStatus('CLOSED', statuses)).toBe(false);
    expect(isActiveStatus('CLOSED', [])).toBe(true);
    expect(isActiveStatus('INACTIVE', null)).toBe(false);
    expect(isActiveStatus(null, statuses)).toBe(true);
    expect(isActiveCustomer({ status: 'ON_HOLD' }, [{ code: 'ON_HOLD', metadata: { active: false } }])).toBe(false);
    expect(isActiveCustomer({ status: 'INACTIVE' }, [{ code: 'INACTIVE', metadata: { active: true } }])).toBe(true);
    expect(isActiveCustomer({ status: 'ACTIVE' }, [{ code: 'ACTIVE', metadata: null }])).toBe(true);
  });
  it('duplicate checks skip customers whose status is inactive by metadata', () => {
    const rows = [{ id: 'x', name: 'Shop', phone: '9876543210', status: 'CLOSED' }];
    expect(findDuplicates({ name: 'Other', phone: '9876543210' }, rows, undefined, statuses)).toEqual([]);
    expect(findDuplicates({ name: 'Other', phone: '9876543210' }, rows)).toHaveLength(1);
  });
});
