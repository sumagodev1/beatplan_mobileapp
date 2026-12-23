/**
 * PHASE7_CONTRACT §9 mobile: customer create offline → sync → server DUPLICATE_SUSPECTED → resolved in the Sync centre
 * (create with a reason / use existing), nothing lost; the mock server mirrors the contract. Also: `beats` is an
 * optional dataset (a server without it does not fail the sync) and the mock serves beats / custom fields / calendar.
 */
import { createMockApi } from '../core/api/mockApi';
import { ApiError } from '../core/api/types';
import { SEED_LOCATION_DISCLOSURE_VERSION } from '../core/authz';
import { createPayload, emptyCustomer } from '../core/customers/record';
import { DUPLICATE_SUSPECTED, SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullDataset, SyncTransport } from '../core/sync/types';
import { demoCustomers } from '../core/api/mockData';

function kvMem() {
  const m = new Map<string, string>();
  return { getItem: async (k: string) => m.get(k) ?? null, setItem: async (k: string, v: string) => void m.set(k, v) };
}
async function server() {
  const api = createMockApi({ kv: kvMem(), platform: 'android', buildNumber: 5, isOnline: () => true, today: () => '2026-12-16', latencyMs: 0 });
  await api.acceptLocationDisclosure({ accepted: true, textVersion: SEED_LOCATION_DISCLOSURE_VERSION ?? 't1' });
  return api;
}
const toTransport = (api: Awaited<ReturnType<typeof server>>): SyncTransport => ({
  push: async (ops) => (await api.syncPush(ops)).results,
  pull: async (ds, c) => {
    try {
      return await api.syncPull(ds, c);
    } catch (e) {
      const err = e as ApiError;
      throw new TransportError(err.code, err.message, err.retryable, err.details as Record<string, unknown>);
    }
  },
});
function applier(): LocalApplier & { accepted: Record<string, unknown>[] } {
  const a = {
    accepted: [] as Record<string, unknown>[],
    async onAccepted(_op: unknown, r: { serverRecord?: Record<string, unknown> }) { if (r.serverRecord) a.accepted.push(r.serverRecord); },
    async applyChanges() {},
    async resetDataset() {},
    async applyServerRecord() {},
  };
  return a;
}
let n = 0;
const uuid = () => `op-${++n}`;
beforeEach(() => (n = 0));

async function setup(datasets: PullDataset[] = []) {
  const api = await server();
  const store = new MemoryOutboxStore();
  const app = applier();
  const engine = new SyncEngine({ store, transport: toTransport(api), applier: app, cursors: new MemoryCursorStore(), uuid, jitter: () => 1, datasets });
  return { api, store, app, engine };
}
const existing = demoCustomers()[0]!;
/** Same phone as demo customer c-1, created offline on the phone. */
const dupInput = () => ({ ...emptyCustomer('local-1'), name: 'Ganesh Kirana New', category: 'A', phone: existing.phone });

describe('customer duplicate: server is the authority, the user resolves in Sync', () => {
  it('a suspected duplicate waits under Issues with its candidates; plain retry does not resend it', async () => {
    const { engine } = await setup();
    const op = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: createPayload(dupInput()), baseVersion: null });
    const r = await engine.syncNow();
    expect(r.failed).toBe(1);
    const failed = (await engine.listOperations()).find((o) => o.operationId === op.operationId)!;
    expect(failed).toMatchObject({ status: 'FAILED', lastErrorCode: DUPLICATE_SUSPECTED });
    expect((failed.lastErrorDetails as { candidates: { id: string; matchedOn: string[] }[] }).candidates[0]).toMatchObject({ id: 'c-1', matchedOn: ['phone'] });
    await engine.retry(op.operationId);
    expect((await engine.listOperations())[0]!.status).toBe('FAILED');
    expect((await engine.counts()).failed).toBe(1);
  });

  it('create with a reason: new operationId, same place in the queue, override sent → accepted', async () => {
    const { engine, app } = await setup();
    const first = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: createPayload(dupInput()), baseVersion: null });
    const follow = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'UPDATE', payload: { address: 'Shop 4' }, baseVersion: null, dependsOn: first.operationId });
    await engine.syncNow();
    const resent = await engine.resolveDuplicate(first.operationId, { kind: 'CREATE_WITH_REASON', reason: 'DIFFERENT_BRANCH', candidateIds: ['c-1'] });
    expect(resent!.operationId).not.toBe(first.operationId);
    expect(resent!.seq).toBe(first.seq);
    expect(resent!.payload.duplicateOverride).toEqual({ reason: 'DIFFERENT_BRANCH', candidateIds: ['c-1'] });
    // The follower now depends on the re-keyed op.
    expect((await engine.listOperations()).find((o) => o.operationId === follow.operationId)!.dependsOn).toBe(resent!.operationId);
    const r = await engine.syncNow();
    expect(r.accepted).toBeGreaterThanOrEqual(1);
    const all = await engine.listOperations();
    expect(all.find((o) => o.operationId === resent!.operationId)!.status).toBe('SYNCED');
    // Server-owned fields come back (code, verification, territory).
    expect(app.accepted[0]).toMatchObject({ id: 'local-1', status: 'ACTIVE', verificationStatus: 'PENDING_VERIFICATION', code: expect.stringMatching(/^OUT-/) });
    expect(app.accepted[0]).not.toHaveProperty('duplicateOverride');
  });

  it('use existing: the op and later ops of that local record close (USED_EXISTING); references are repointed and re-keyed', async () => {
    const { engine } = await setup();
    const first = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: createPayload(dupInput()), baseVersion: null });
    await engine.syncNow();
    const upd = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'UPDATE', payload: { address: 'x' }, baseVersion: null, dependsOn: first.operationId });
    const visit = await engine.enqueue({ entity: 'visit', entityId: 'v-new', op: 'CREATE', payload: { customerId: 'local-1', plannedDate: '2026-12-16' }, baseVersion: null, dependsOn: first.operationId });
    const done = await engine.resolveDuplicate(first.operationId, { kind: 'USE_EXISTING', existingId: 'c-1' });
    expect(done).toMatchObject({ status: 'SYNCED', resolution: 'USED_EXISTING' });
    const all = await engine.listOperations();
    expect(all.find((o) => o.operationId === upd.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'USED_EXISTING' });
    // The visit is repointed in the same step, under a NEW operationId, and no longer waits for the closed CREATE.
    expect(all.find((o) => o.operationId === visit.operationId)).toBeUndefined();
    const moved = all.find((o) => o.entityId === 'v-new')!;
    expect(moved).toMatchObject({ status: 'QUEUED', dependsOn: null, payload: { customerId: 'c-1' } });
    expect(await engine.repointCustomer('local-1', 'c-1')).toBe(0);
    // A second answer does nothing (not a pending duplicate any more).
    expect(await engine.resolveDuplicate(first.operationId, { kind: 'USE_EXISTING', existingId: 'c-2' })).toBeNull();
  });

  it('review M2: use existing repoints nested references too (expense items[].customerId, a form\'s context.customerId)', async () => {
    const { engine } = await setup();
    const first = await engine.enqueue({ entity: 'customer', entityId: 'local-1', op: 'CREATE', payload: createPayload(dupInput()), baseVersion: null });
    await engine.syncNow();
    const claim = await engine.enqueue({ entity: 'expense_claim', entityId: 'cl-1', op: 'CREATE', payload: { items: [{ id: 'i1', customerId: 'local-1', amount: 5 }, { id: 'i2', customerId: 'c-9' }] }, baseVersion: null, dependsOn: first.operationId });
    const form = await engine.enqueue({ entity: 'form_submission', entityId: 'fs-1', op: 'CREATE', payload: { formKey: 'audit', values: { x: 1 }, context: { customerId: 'local-1' } }, baseVersion: null });
    await engine.resolveDuplicate(first.operationId, { kind: 'USE_EXISTING', existingId: 'c-1' });
    const all = await engine.listOperations();
    expect(all.find((o) => o.operationId === claim.operationId || o.operationId === form.operationId)).toBeUndefined(); // re-keyed
    expect(all.find((o) => o.entityId === 'cl-1')).toMatchObject({ dependsOn: null, payload: { items: [{ id: 'i1', customerId: 'c-1', amount: 5 }, { id: 'i2', customerId: 'c-9' }] } });
    expect(all.find((o) => o.entityId === 'fs-1')).toMatchObject({ payload: { context: { customerId: 'c-1' } } });
    expect(JSON.stringify(all.filter((o) => o.status !== 'SYNCED').map((o) => o.payload))).not.toContain('local-1');
  });

  it('a duplicate carried as CONFLICT is treated the same (never "server wins")', async () => {
    const store = new MemoryOutboxStore();
    const engine = new SyncEngine({
      store, applier: applier(), cursors: new MemoryCursorStore(), uuid, datasets: [],
      transport: {
        push: async (ops) => ops.map((o) => ({ operationId: o.operationId, status: 'CONFLICT' as const, serverRecord: { id: 'c-1' }, error: { code: DUPLICATE_SUSPECTED, message: 'dup', details: { candidates: [] } } })),
        pull: async () => ({ changes: [], nextCursor: '', hasMore: false, resetRequired: false }),
      },
    });
    await engine.enqueue({ entity: 'customer', entityId: 'l', op: 'CREATE', payload: { name: 'n' }, baseVersion: null });
    await engine.syncNow();
    expect((await engine.listOperations())[0]).toMatchObject({ status: 'FAILED', lastErrorCode: DUPLICATE_SUSPECTED, serverRecord: null });
  });

  it('an UPDATE that makes a customer look like another is refused too; without identity changes it is not', async () => {
    const api = await server();
    const dup = await api.syncPush([{ operationId: 'u1', entity: 'customer', entityId: 'c-2', op: 'UPDATE', payload: { phone: existing.phone }, baseVersion: 1, clientTime: '' }]);
    expect(dup.results[0]).toMatchObject({ status: 'REJECTED', error: { code: DUPLICATE_SUSPECTED } });
    const ok = await api.syncPush([{ operationId: 'u2', entity: 'customer', entityId: 'c-2', op: 'UPDATE', payload: { address: 'New road', customData: { shopSize: 'SMALL' } }, baseVersion: 1, clientTime: '' }]);
    expect(ok.results[0]).toMatchObject({ status: 'ACCEPTED', serverRecord: { address: 'New road', customData: { shopSize: 'SMALL' } } });
  });
});

describe('Phase 7 datasets and mock contract', () => {
  it('beats pull (mock); a refused `beats` pull is a real failure (review M7: no optional-dataset shim)', async () => {
    const { api } = await setup();
    const page = await api.syncPull('beats', null);
    expect(page.changes.map((c) => c.id)).toEqual(['b-1', 'b-2', 'b-3']);
    expect((await api.syncPull('beats', page.nextCursor)).changes).toEqual([]);

    const engine = new SyncEngine({
      store: new MemoryOutboxStore(), applier: applier(), cursors: new MemoryCursorStore(), uuid, datasets: ['beats', 'masters'],
      transport: {
        push: async () => [],
        pull: async (ds) => {
          if (ds === 'beats') throw new TransportError('VALIDATION_FAILED', 'cursor: invalid', false);
          return { changes: [], nextCursor: 'm', hasMore: false, resetRequired: false };
        },
      },
    });
    expect((await engine.syncNow()).error).toBe('VALIDATION_FAILED');
  });

  it('bootstrap carries org settings + calendar; /auth/me the employee profile; custom fields of customers', async () => {
    const api = await server();
    const b = await api.bootstrap();
    expect(b.orgSettings).toMatchObject({ weekStart: 1, workingDays: [1, 2, 3, 4, 5, 6] });
    expect(b.calendar?.holidays.length).toBeGreaterThan(0);
    expect((await api.me()).employeeProfile).toMatchObject({ departmentCode: 'SALES', territory: { code: 'NSK' }, manager: { name: 'Sneha Kulkarni' }, correctionRequest: null });
    expect((await api.customFields('customer')).version).toBe(1);
    expect((await api.customFields('user')).version).toBe(0);
  });

  it('profile confirmation accepts a correction request (validated like the server) and /auth/me shows it OPEN', async () => {
    const api = await server();
    await expect(api.confirmProfile({ name: 'Rahul Patil', correction: { fields: [], note: 'G4' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const res = await api.confirmProfile({ name: 'Rahul Patil', correction: { fields: ['gradeCode'] } });
    expect(res).toMatchObject({ profileConfirmedAt: expect.any(String), correctionRequest: { fields: ['gradeCode'], note: null, status: 'OPEN', resolvedAt: null } });
    // A replay (same request again) keeps the open request.
    await expect(api.confirmProfile({ name: 'Rahul Patil', correction: { fields: ['team'], note: 'x' } })).resolves.toMatchObject({ correctionRequest: { fields: ['gradeCode'] } });
    expect((await api.me()).employeeProfile?.correctionRequest).toMatchObject({ status: 'OPEN', fields: ['gradeCode'] });
  });
});
