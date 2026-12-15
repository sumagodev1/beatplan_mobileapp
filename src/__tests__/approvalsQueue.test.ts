/**
 * PHASE6_CONTRACT §5/§8: approvals on the phone — decisions queued in the outbox (offline), sent once with their
 * operationId (kill / resume never duplicates), server wins (decided elsewhere → visible CONFLICT, only "keep server"),
 * plus the mock approvals server's contract (module, permissions, boxes, delegation, ALL mode, reasons, self-approval).
 */
import { SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullResponse, PushRequestItem, PushResult } from '../core/sync/types';
import {
  approvalOperation, canActOn, localDecision, parseApprovalDetail, parseInboxPage, pushApprovalOp, pushMixed, reasonError, type ApprovalTransportApi,
} from '../core/approvals';
import { createMockApprovals, mockDecideElsewhere, mockResetApprovals } from '../core/api/mockApprovals';
import { ApiError } from '../core/api/types';
import { APPROVAL_ACT_PERMISSIONS, APPROVAL_INBOX_PERMISSIONS, pushPermissionsFor } from '../core/authz';
import { ENTITY_MODULE } from '../core/modules';

function memoryKv() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v), m };
}

const MANAGER = { id: 'u-2', permissions: ['approval.inbox.view', 'approval.request.act'] };

function setup(opts: { user?: { id: string; permissions: string[] }; modules?: string[] } = {}) {
  const kv = memoryKv();
  let user = opts.user ?? MANAGER;
  let modules = opts.modules ?? ['approvals'];
  let online = true;
  const server = createMockApprovals({ kv, now: () => Date.parse('2026-12-15T09:00:00Z'), user: async () => user, modules: async () => modules });
  const calls: { id: string; operationId: string }[] = [];
  const api: ApprovalTransportApi = {
    async approvalAction(id, body) {
      if (!online) throw new ApiError('NETWORK_ERROR', 'offline', true);
      calls.push({ id, operationId: body.operationId });
      return server.act(id, body);
    },
    async approvalRequest(id) {
      return server.request(id);
    },
  };
  const syncPushed: PushRequestItem[] = [];
  const applied: Record<string, unknown>[] = [];
  const applier: LocalApplier = {
    async onAccepted(_op, r) {
      if (r.serverRecord) applied.push(r.serverRecord);
    },
    async applyChanges() {},
    async resetDataset() {},
    async applyServerRecord(_e, r) {
      applied.push({ ...r, resolved: true });
    },
  };
  let n = 0;
  const store = new MemoryOutboxStore();
  const mkEngine = (s: MemoryOutboxStore) =>
    new SyncEngine({
      store: s,
      cursors: new MemoryCursorStore(),
      applier,
      uuid: () => `op-${++n}`,
      datasets: [],
      transport: {
        push: (ops) =>
          online
            ? pushMixed(ops, async (rest) => {
                syncPushed.push(...rest);
                return rest.map((o): PushResult => ({ operationId: o.operationId, status: 'ACCEPTED', serverVersion: 1 }));
              }, api)
            : Promise.reject(new TransportError('NETWORK_ERROR', 'offline')),
        pull: async (): Promise<PullResponse> => ({ changes: [], nextCursor: 'x', hasMore: false, resetRequired: false }),
      },
    });
  return {
    kv, server, api, calls, syncPushed, applied, store, engine: mkEngine(store), mkEngine,
    setOnline: (v: boolean) => (online = v),
    setUser: (u: { id: string; permissions: string[] }) => (user = u),
    setModules: (m: string[]) => (modules = m),
  };
}

describe('approvals inbox (mock server mirrors the contract)', () => {
  it('mine and delegated boxes for the manager; nothing for others', async () => {
    const t = setup();
    const mine = await t.server.inbox('mine');
    const delegated = await t.server.inbox('delegated');
    expect(mine.items.map((i) => i.id)).toEqual(['apr-1002', 'apr-1001', 'apr-1004']);
    expect(delegated.items.map((i) => i.id)).toEqual(['apr-1003']);
    expect(delegated.items[0]).toMatchObject({ delegated: true, delegatedFrom: { id: 'u-4' }, canAct: true });
    t.setUser({ id: 'u-1', permissions: ['approval.inbox.view'] });
    expect((await t.server.inbox('mine')).items).toEqual([]);
  });

  it('403 MODULE_NOT_ENABLED without the module, 403 FORBIDDEN without the permission', async () => {
    const t = setup({ modules: [] });
    await expect(t.server.inbox('mine')).rejects.toMatchObject({ code: 'MODULE_NOT_ENABLED', status: 403 });
    t.setModules(['approvals']);
    t.setUser({ id: 'u-2', permissions: [] });
    await expect(t.server.inbox('mine')).rejects.toMatchObject({ code: 'FORBIDDEN', details: { permission: 'approval.inbox.view' } });
    t.setUser({ id: 'u-2', permissions: ['approval.inbox.view'] });
    await expect(t.server.act('apr-1001', { action: 'APPROVE', comment: null, operationId: 'x', version: 1 })).rejects.toMatchObject({
      code: 'FORBIDDEN', details: { permission: 'approval.request.act' },
    });
  });

  it('detail parses (summary, record, steps, history) and the wire parser tolerates junk', async () => {
    const t = setup();
    const d = parseApprovalDetail(await t.server.request('apr-1001'));
    expect(d.record?.formKey).toBe('asset');
    expect(d.steps.map((s) => s.status)).toEqual(['PENDING', 'WAITING']);
    expect(d.history[0]).toMatchObject({ action: 'SUBMITTED', actor: { name: 'Rahul Patil' } });
    const page = parseInboxPage({ items: [{ id: 'a', version: 1, status: 'PENDING', extraField: 1 }, { nope: true }], nextCursor: 'c2' });
    expect(page).toMatchObject({ nextCursor: 'c2', dropped: 1 });
    expect(page.items[0]).toMatchObject({ id: 'a', extraField: 1, entityKey: '' });
    await expect(t.server.request('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reasons: reject / return need one (phone check and server 400)', async () => {
    expect(reasonError('APPROVE', '')).toBeNull();
    expect(reasonError('REJECT', '  ')).toBe('REQUIRED');
    expect(reasonError('RETURN', 'x'.repeat(1001))).toBe('TOO_LONG');
    const t = setup();
    await expect(t.server.act('apr-1001', { action: 'REJECT', comment: ' ', operationId: 'r1', version: 1 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED', details: { field: 'comment' },
    });
  });

  it('ANY step moves on; ALL step needs everyone; self-approval refused', async () => {
    const t = setup();
    const r1 = await t.server.act('apr-1001', { action: 'APPROVE', comment: null, operationId: 'a1', version: 1 });
    expect(r1.request).toMatchObject({ status: 'PENDING', version: 2, stepOrder: 2, canAct: false });
    const r4 = await t.server.act('apr-1004', { action: 'APPROVE', comment: null, operationId: 'a4', version: 1 });
    expect(r4.request.status).toBe('PENDING'); // u-3 has not approved yet
    t.setUser({ id: 'u-3', permissions: MANAGER.permissions });
    const r4b = await t.server.act('apr-1004', { action: 'APPROVE', comment: null, operationId: 'a4b', version: 2 });
    expect(r4b.request.status).toBe('APPROVED');
    t.setUser({ id: 'u-4', permissions: MANAGER.permissions });
    await expect(t.server.act('apr-1003', { action: 'APPROVE', comment: null, operationId: 's1', version: 1 })).rejects.toMatchObject({ code: 'SELF_APPROVAL_FORBIDDEN' });
  });

  it('a delegate decides for the delegator (history says on behalf of)', async () => {
    const t = setup();
    const r = await t.server.act('apr-1003', { action: 'RETURN', comment: 'Attach the invoice', operationId: 'd1', version: 1 });
    expect(r.request.status).toBe('RETURNED');
    t.setUser({ id: 'u-2', permissions: MANAGER.permissions });
    const d = await t.server.request('apr-1003');
    expect(d.history.at(-1)).toMatchObject({ action: 'RETURNED', actor: { id: 'u-2' }, onBehalfOf: { id: 'u-4' }, comment: 'Attach the invoice' });
  });
});

describe('push mapping (pushApprovalOp)', () => {
  const op = (over: Partial<PushRequestItem> = {}): PushRequestItem => ({
    operationId: 'op-1', entity: 'approval', entityId: 'apr-1', op: 'ACTION', action: 'APPROVE', payload: { action: 'APPROVE' }, baseVersion: 3, clientTime: '', ...over,
  });
  const summary = { id: 'apr-1', version: 4, status: 'APPROVED' };
  it.each([
    ['ok', async () => ({ request: summary }), 'ACCEPTED'],
    ['replayed', async () => ({ request: summary, replayed: true }), 'DUPLICATE_ALREADY_PROCESSED'],
    ['409 with current', async () => { throw new ApiError('CONFLICT', 'x', false, { request: summary }, 409); }, 'CONFLICT'],
    ['unknown 409 code', async () => { throw new ApiError('UNKNOWN', 'x', false, undefined, 409); }, 'CONFLICT'],
    ['already decided', async () => { throw new ApiError('APPROVAL_ALREADY_DECIDED', 'x', false, undefined, 409); }, 'CONFLICT'],
    ['403 not approver', async () => { throw new ApiError('NOT_APPROVER', 'x', false, undefined, 403); }, 'REJECTED'],
    ['400 validation', async () => { throw new ApiError('VALIDATION_FAILED', 'x', false, { field: 'comment' }, 400); }, 'REJECTED'],
    ['module off', async () => { throw new ApiError('MODULE_NOT_ENABLED', 'x', false, undefined, 403); }, 'BLOCKED_BY_POLICY'],
    ['network', async () => { throw new ApiError('NETWORK_ERROR', 'x', true); }, 'RETRYABLE_FAILURE'],
    ['5xx', async () => { throw new ApiError('INTERNAL_ERROR', 'x', true, undefined, 503); }, 'RETRYABLE_FAILURE'],
  ] as const)('%s → %s', async (_n, act, status) => {
    const api: ApprovalTransportApi = { approvalAction: act as ApprovalTransportApi['approvalAction'], approvalRequest: async () => summary };
    const r = await pushApprovalOp(api, op());
    expect(r.status).toBe(status);
    if (status === 'CONFLICT') expect(r.serverRecord).toMatchObject({ status: 'APPROVED', version: 4 });
  });
  it('blocking codes stop the run (rethrown)', async () => {
    const api: ApprovalTransportApi = { approvalAction: async () => { throw new ApiError('FORCE_UPDATE_REQUIRED', 'x', false); }, approvalRequest: async () => summary };
    await expect(pushApprovalOp(api, op())).rejects.toMatchObject({ code: 'FORCE_UPDATE_REQUIRED' });
  });
  it('the local title is not sent', () => {
    expect(approvalOperation({ id: 'a', version: 2, recordTitle: 'Laptop' }, 'APPROVE', ' ok ').payload).toEqual({ action: 'APPROVE', comment: 'ok', name: 'Laptop' });
  });
  it('sends action, comment, operationId and the base version', async () => {
    const seen: unknown[] = [];
    const api: ApprovalTransportApi = { approvalAction: async (id, body) => (seen.push({ id, ...body }), { request: summary }), approvalRequest: async () => summary };
    await pushApprovalOp(api, op({ action: 'REJECT', payload: { action: 'REJECT', comment: 'Too costly', name: 'Laptop' } }));
    expect(seen).toEqual([{ id: 'apr-1', action: 'REJECT', comment: 'Too costly', operationId: 'op-1', version: 3 }]);
  });
});

describe('offline queue through the outbox', () => {
  it('queued offline, nothing sent; sent once online with the same operationId', async () => {
    const t = setup();
    t.setOnline(false);
    const op = await t.engine.enqueue(approvalOperation({ id: 'apr-1002', version: 1 }, 'APPROVE', ''));
    const offline = await t.engine.syncNow();
    expect(offline.error).toBe('NETWORK_ERROR');
    expect(t.calls).toEqual([]);
    expect((await t.store.get(op.operationId))!.status).toBe('QUEUED');
    t.setOnline(true);
    await t.engine.syncNow({ force: true });
    expect(t.calls).toEqual([{ id: 'apr-1002', operationId: op.operationId }]);
    expect((await t.store.get(op.operationId))!.status).toBe('SYNCED');
    expect(t.applied.at(-1)).toMatchObject({ id: 'apr-1002', status: 'APPROVED', version: 2 });
    expect(t.syncPushed).toEqual([]); // never sent to /mobile/sync/push
  });

  it('app killed after the server applied it: resent with the same id, applied once (replayed)', async () => {
    const t = setup();
    const op = await t.engine.enqueue(approvalOperation({ id: 'apr-1002', version: 1 }, 'REJECT', 'Budget closed'));
    // The response was lost: the server applied it, the phone still has it SYNCING.
    await t.server.act('apr-1002', { action: 'REJECT', comment: 'Budget closed', operationId: op.operationId, version: 1 });
    await t.store.update(op.operationId, { status: 'SYNCING' });
    const restarted = t.store.snapshot();
    const engine2 = t.mkEngine(restarted);
    expect(await engine2.recoverAfterRestart()).toBe(1);
    await engine2.syncNow();
    expect((await restarted.get(op.operationId))!.status).toBe('SYNCED');
    const d = await t.server.request('apr-1002');
    expect(d.history.filter((h) => h.action === 'REJECTED')).toHaveLength(1);
    expect(d.version).toBe(2);
  });

  it('decided by someone else while offline → CONFLICT visible; server wins (no keep-mine)', async () => {
    const t = setup();
    t.setOnline(false);
    const op = await t.engine.enqueue(approvalOperation({ id: 'apr-1002', version: 1 }, 'APPROVE', ''));
    expect(await mockDecideElsewhere(t.kv, 'u-2', Date.now, 'apr-1002')).toBe('apr-1002');
    t.setOnline(true);
    const report = await t.engine.syncNow({ force: true });
    expect(report.conflicts).toBe(1);
    const stored = (await t.store.get(op.operationId))!;
    expect(stored).toMatchObject({ status: 'CONFLICT', lastErrorCode: 'CONFLICT' });
    expect(stored.serverRecord).toMatchObject({ status: 'APPROVED', version: 2 });
    expect(await t.engine.counts()).toMatchObject({ conflicts: 1 });
    // A later decision on the same request waits behind the conflict (record order kept).
    const later = await t.engine.enqueue(approvalOperation({ id: 'apr-1002', version: 2 }, 'RETURN', 'x'));
    await t.engine.syncNow({ force: true });
    expect((await t.store.get(later.operationId))!.status).toBe('QUEUED');
    // Keep mine is not possible for approvals; keep server applies the server copy.
    expect(await t.engine.resolveConflict(op.operationId, 'KEEP_MINE')).toBeNull();
    expect((await t.store.get(op.operationId))!.status).toBe('CONFLICT');
    await t.engine.resolveConflict(op.operationId, 'KEEP_SERVER');
    expect(await t.store.get(op.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'SERVER_WON' });
    expect(t.applied.at(-1)).toMatchObject({ id: 'apr-1002', status: 'APPROVED', resolved: true });
  });

  it('stale version (request moved to another step) is a conflict too', async () => {
    const t = setup();
    const op = await t.engine.enqueue(approvalOperation({ id: 'apr-1004', version: 0 }, 'APPROVE', ''));
    await t.engine.syncNow();
    expect((await t.store.get(op.operationId))!.status).toBe('CONFLICT');
  });

  it('refused by the server (e.g. not an approver any more) stays visible as FAILED with its code', async () => {
    const t = setup();
    await mockResetApprovals(t.kv);
    t.setUser({ id: 'u-9', permissions: MANAGER.permissions });
    const op = await t.engine.enqueue(approvalOperation({ id: 'apr-1002', version: 1 }, 'APPROVE', ''));
    await t.engine.syncNow();
    expect(await t.store.get(op.operationId)).toMatchObject({ status: 'FAILED', lastErrorCode: 'NOT_FOUND' });
    const all = await t.engine.listOperations();
    expect(localDecision(all, 'apr-1002')?.operationId).toBe(op.operationId);
  });

  it('mixed batch: field ops still go to sync push, approvals to their endpoint', async () => {
    const t = setup();
    await t.engine.enqueue({ entity: 'visit', entityId: 'v-1', op: 'UPDATE', payload: { notes: 'x' }, baseVersion: 1 });
    await t.engine.enqueue(approvalOperation({ id: 'apr-1002', version: 1 }, 'APPROVE', ''));
    await t.engine.syncNow();
    expect(t.syncPushed.map((o) => o.entity)).toEqual(['visit']);
    expect(t.calls.map((c) => c.id)).toEqual(['apr-1002']);
  });
});

describe('authorization / module wiring', () => {
  it('approval ops need approval.request.act and belong to module approvals', () => {
    expect(pushPermissionsFor({ entity: 'approval', op: 'ACTION' })).toEqual(APPROVAL_ACT_PERMISSIONS);
    expect(APPROVAL_INBOX_PERMISSIONS).toContain('approval.inbox.view');
    expect(ENTITY_MODULE.approval).toBe('approvals');
  });
  it('canActOn: pending and not refused by the server flag', () => {
    expect(canActOn({ status: 'PENDING' })).toBe(true);
    expect(canActOn({ status: 'PENDING', canAct: false })).toBe(false);
    expect(canActOn({ status: 'APPROVED', canAct: true })).toBe(false);
  });
});
