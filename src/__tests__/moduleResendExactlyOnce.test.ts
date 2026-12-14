/**
 * Phase 3 test-engineer: an operation held by BLOCKED_BY_POLICY / MODULE_NOT_ENABLED is re-sent with the SAME
 * operationId exactly once after the module is enabled again — across concurrent sync triggers, lost responses,
 * app restarts, and without being overtaken by a later operation of the same record.
 *
 * The fake server is idempotent like beatplan_back: an operationId it has processed is answered
 * DUPLICATE_ALREADY_PROCESSED and never applied twice; blocked operations are not recorded.
 */
import { MODULE_NOT_ENABLED, SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PushRequestItem, PushResult, SyncTransport } from '../core/sync/types';

const applier: LocalApplier = {
  onAccepted: async () => {},
  applyChanges: async () => {},
  resetDataset: async () => {},
  applyServerRecord: async () => {},
};
const MODULE_OF: Record<string, string> = { customer: 'customers', visit: 'visits', attendance: 'attendance' };
const ALL = ['customers', 'visits', 'attendance'];

function idempotentServer() {
  const disabled = new Set<string>();
  const processed = new Map<string, PushRequestItem>();
  const entities = new Set<string>();
  /** Every push attempt the server received, in order (operationId). */
  const received: string[] = [];
  let loseNextResponse = false;
  let delayMs = 0;
  const transport: SyncTransport = {
    async push(ops) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const results = ops.map((op): PushResult => {
        received.push(op.operationId);
        if (disabled.has(MODULE_OF[op.entity]!)) {
          return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: MODULE_NOT_ENABLED, message: 'off' } };
        }
        if (processed.has(op.operationId)) {
          return { operationId: op.operationId, status: 'DUPLICATE_ALREADY_PROCESSED', serverVersion: 1 };
        }
        if (op.op !== 'CREATE' && !entities.has(op.entityId)) {
          return { operationId: op.operationId, status: 'REJECTED', error: { code: 'NOT_FOUND', message: 'Record not found' } };
        }
        processed.set(op.operationId, op);
        entities.add(op.entityId);
        return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: 1 };
      });
      if (loseNextResponse) {
        loseNextResponse = false;
        throw new TransportError('NETWORK_ERROR', 'response lost after the server committed');
      }
      return results;
    },
    async pull() {
      return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
    },
  };
  return {
    transport,
    disabled,
    processed,
    received,
    loseNext: () => (loseNextResponse = true),
    setDelay: (ms: number) => (delayMs = ms),
    timesApplied: (id: string) => (processed.has(id) ? 1 : 0),
  };
}

let seq = 0;
function makeEngine(server: ReturnType<typeof idempotentServer>, store = new MemoryOutboxStore(), modules: { v: string[] | null } = { v: [...ALL] }) {
  let t = 1_000;
  const engine = new SyncEngine({
    store,
    applier,
    cursors: new MemoryCursorStore(),
    transport: server.transport,
    uuid: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    now: () => t,
    jitter: () => 0,
    datasets: [],
    modules: () => modules.v,
  });
  return { engine, store, modules, advance: (ms: number) => (t += ms) };
}

async function heldAttendance() {
  const server = idempotentServer();
  const ctx = makeEngine(server);
  server.disabled.add('attendance');
  const op = await ctx.engine.enqueue({ entity: 'attendance', entityId: 'att-1', op: 'CREATE', payload: { date: '2026-12-14' }, baseVersion: null });
  const r = await ctx.engine.syncNow();
  expect(r.blocked).toBe(1);
  ctx.modules.v = ['customers', 'visits']; // bootstrap refresh: module off
  return { server, ...ctx, op };
}

describe('held operation re-sent exactly once after the module is enabled again', () => {
  it('concurrent sync triggers (reconnect + foreground + timer) send it once', async () => {
    const { server, engine, modules, store, op } = await heldAttendance();
    server.disabled.delete('attendance');
    modules.v = [...ALL];
    server.setDelay(20);
    const reports = await Promise.all([engine.syncNow(), engine.syncNow(), engine.syncNow()]);
    // single flight: every caller gets the one in-flight run's report
    expect(new Set(reports).size).toBe(1);
    expect(reports[0]!.accepted).toBe(1);
    const sends = server.received.filter((id) => id === op.operationId);
    expect(sends).toHaveLength(2); // the blocked attempt + exactly one re-send
    expect(server.timesApplied(op.operationId)).toBe(1);
    expect((await store.get(op.operationId))?.status).toBe('SYNCED');
  });

  it('once SYNCED it is never sent again, however often sync runs', async () => {
    const { server, engine, modules, op } = await heldAttendance();
    server.disabled.delete('attendance');
    modules.v = [...ALL];
    await engine.syncNow();
    for (let i = 0; i < 5; i++) await engine.syncNow({ force: true });
    expect(server.received.filter((id) => id === op.operationId)).toHaveLength(2);
  });

  it('response lost after the server committed → retried with the SAME operationId → DUPLICATE_ALREADY_PROCESSED, applied once', async () => {
    const { server, engine, modules, store, op, advance } = await heldAttendance();
    server.disabled.delete('attendance');
    modules.v = [...ALL];
    server.loseNext();
    const first = await engine.syncNow();
    expect(first.error).toBe('NETWORK_ERROR');
    const queued = await store.get(op.operationId);
    expect(queued).toMatchObject({ status: 'QUEUED', operationId: op.operationId });
    advance(10 * 60_000);
    const second = await engine.syncNow();
    expect(second.accepted).toBe(1);
    expect(server.timesApplied(op.operationId)).toBe(1);
    expect(new Set(server.received)).toEqual(new Set([op.operationId])); // never a new id
    expect((await store.get(op.operationId))?.status).toBe('SYNCED');
  });

  it('survives an app restart while held: the restored outbox re-sends the same operationId once', async () => {
    const { server, store, op } = await heldAttendance();
    const restored = store.snapshot();
    const after = makeEngine(server, restored, { v: [...ALL] });
    server.disabled.delete('attendance');
    await after.engine.recoverAfterRestart();
    const r = await after.engine.syncNow();
    expect(r.accepted).toBe(1);
    expect(server.timesApplied(op.operationId)).toBe(1);
    expect(server.received.filter((id) => id === op.operationId)).toHaveLength(2);
    expect(await restored.listAll()).toHaveLength(1); // no copy with a new id
  });

  it('still disabled on the server although the bootstrap says enabled → blocked again, not failed, nothing recorded', async () => {
    const { server, engine, modules, store, op } = await heldAttendance();
    modules.v = [...ALL]; // stale / early bootstrap
    const r = await engine.syncNow();
    expect(r).toMatchObject({ blocked: 1, failed: 0 });
    expect((await store.get(op.operationId))?.status).toBe('BLOCKED_BY_POLICY');
    expect(server.timesApplied(op.operationId)).toBe(0);
  });

  it('held ops of several records are re-sent in their original order, each once', async () => {
    const server = idempotentServer();
    const { engine, modules } = makeEngine(server);
    server.disabled.add('attendance');
    const a = await engine.enqueue({ entity: 'attendance', entityId: 'att-A', op: 'CREATE', payload: {}, baseVersion: null });
    const b = await engine.enqueue({ entity: 'attendance', entityId: 'att-B', op: 'CREATE', payload: {}, baseVersion: null });
    const c = await engine.enqueue({ entity: 'attendance', entityId: 'att-A', op: 'ACTION', action: 'CHECK_OUT', payload: {}, baseVersion: 1 });
    await engine.syncNow();
    modules.v = ['customers', 'visits'];
    server.received.length = 0;
    server.disabled.delete('attendance');
    modules.v = [...ALL];
    const r = await engine.syncNow();
    expect(r.accepted).toBe(3);
    expect(server.received).toEqual([a.operationId, b.operationId, c.operationId]);
  });

  /**
   * BUG (src/core/sync/syncEngine.ts pushAll): per-record ordering only looks at ops in the current QUEUED batch.
   * A later op of the same record (here a check-out the user re-queued with "Retry" in the Sync centre) is pushed
   * while the earlier CREATE is still held as BLOCKED_BY_POLICY (bootstrap not refreshed yet) → the server rejects it
   * (NOT_FOUND) and the phone marks the user's check-out FAILED. A later op must wait while any earlier op of the same
   * record is not SYNCED.
   */
  it('a later op of the same record never overtakes the held one', async () => {
    const server = idempotentServer();
    const { engine, modules, store } = makeEngine(server);
    server.disabled.add('attendance');
    const create = await engine.enqueue({ entity: 'attendance', entityId: 'att-Z', op: 'CREATE', payload: {}, baseVersion: null });
    const checkout = await engine.enqueue({ entity: 'attendance', entityId: 'att-Z', op: 'ACTION', action: 'CHECK_OUT', payload: {}, baseVersion: 1 });
    await engine.syncNow();
    expect((await store.get(create.operationId))?.status).toBe('BLOCKED_BY_POLICY');
    expect((await store.get(checkout.operationId))?.status).toBe('BLOCKED_BY_POLICY');
    modules.v = ['customers', 'visits']; // phone learns: module off
    await engine.retry(checkout.operationId); // user taps Retry on the check-out
    server.disabled.delete('attendance'); // re-enabled on the server; phone bootstrap not refreshed yet
    await engine.syncNow();
    expect((await store.get(checkout.operationId))?.status).not.toBe('FAILED');
    // When the bootstrap catches up both go through, in order, once each.
    modules.v = [...ALL];
    await engine.syncNow({ force: true });
    expect((await store.get(create.operationId))?.status).toBe('SYNCED');
    expect((await store.get(checkout.operationId))?.status).toBe('SYNCED');
    expect(server.timesApplied(create.operationId)).toBe(1);
    expect(server.timesApplied(checkout.operationId)).toBe(1);
  });
});
