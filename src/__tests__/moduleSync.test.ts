/**
 * PHASE3_CONTRACT §4 on the phone: a push answered BLOCKED_BY_POLICY / MODULE_NOT_ENABLED is kept (not failed,
 * not lost) and re-sent once the module is enabled again; a pull answered 403 MODULE_NOT_ENABLED stops pulling
 * that module only (no session end).
 */
import { MODULE_NOT_ENABLED, SUBSCRIPTION_EXPIRED, SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullDataset, PullResponse, PushResult, SyncTransport } from '../core/sync/types';
import { attentionTotal, isHeldOp, issueTotal, unsyncedTotal } from '../core/sync/types';

const applier: LocalApplier = { onAccepted: async () => {}, applyChanges: async () => {}, resetDataset: async () => {}, applyServerRecord: async () => {} };

/** Server with a set of disabled modules (customer → customers, visit → visits, attendance → attendance). */
function moduleServer() {
  const disabled = new Set<string>();
  const recorded: string[] = [];
  const pulls: PullDataset[] = [];
  const moduleOf: Record<string, string> = { customer: 'customers', visit: 'visits', attendance: 'attendance', customers: 'customers', visits: 'visits' };
  const transport: SyncTransport = {
    async push(ops) {
      return ops.map((op): PushResult => {
        if (disabled.has(moduleOf[op.entity]!)) {
          return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: MODULE_NOT_ENABLED, message: 'Module not enabled' } };
        }
        recorded.push(op.operationId);
        return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: 1 };
      });
    },
    async pull(ds): Promise<PullResponse> {
      pulls.push(ds);
      if (moduleOf[ds] && disabled.has(moduleOf[ds]!)) throw new TransportError(MODULE_NOT_ENABLED, 'Module not enabled', false);
      return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
    },
  };
  return { transport, disabled, recorded, pulls };
}

let n = 0;
function setup(datasets: PullDataset[] = []) {
  const server = moduleServer();
  const store = new MemoryOutboxStore();
  let modules: string[] | null = ['customers', 'visits', 'attendance'];
  const onModuleDisabled = jest.fn();
  const engine = new SyncEngine({
    store, applier, cursors: new MemoryCursorStore(), transport: server.transport, uuid: () => `op-${++n}`, jitter: () => 1, datasets,
    modules: () => modules, onModuleDisabled,
  });
  return { server, store, engine, onModuleDisabled, setModules: (m: string[] | null) => (modules = m) };
}

describe('push BLOCKED_BY_POLICY (module switched off)', () => {
  it('keeps the op on the phone (not failed), counts it as unsynced work, and does not re-push it while off', async () => {
    const { engine, server, store, setModules } = setup();
    server.disabled.add('attendance');
    setModules(['customers', 'visits']);
    const op = await engine.enqueue({ entity: 'attendance', entityId: 'a1', op: 'CREATE', payload: {}, baseVersion: null });
    const r = await engine.syncNow();
    expect(r).toMatchObject({ blocked: 1, failed: 0 });
    expect(await store.get(op.operationId)).toMatchObject({ status: 'BLOCKED_BY_POLICY', lastErrorCode: MODULE_NOT_ENABLED });
    const counts = await engine.counts();
    // On hold, not an issue: own count, out of the red / alert totals, still unsynced work (M-M1).
    expect(counts).toEqual({ pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 1 });
    expect(unsyncedTotal(counts)).toBe(1);
    expect(attentionTotal(counts)).toBe(0);
    expect(issueTotal(counts)).toBe(0);
    // Next runs while the module is still off: nothing is pushed again, nothing is lost.
    const again = await engine.syncNow({ force: true });
    expect(again.pushed).toBe(0);
    expect(await store.listAll()).toHaveLength(1);
    expect(server.recorded).toEqual([]);
  });

  it('is re-queued and sent automatically once the bootstrap says the module is back', async () => {
    const { engine, server, store, setModules } = setup();
    server.disabled.add('attendance');
    setModules(['customers', 'visits']);
    const op = await engine.enqueue({ entity: 'attendance', entityId: 'a1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    server.disabled.delete('attendance');
    setModules(['customers', 'visits', 'attendance']);
    const r = await engine.syncNow();
    expect(r.accepted).toBe(1);
    expect(server.recorded).toEqual([op.operationId]); // same operation id: idempotent, no duplicate
    expect((await store.get(op.operationId))?.status).toBe('SYNCED');
  });

  it('unknown module set (old cached bootstrap) → keeps waiting; manual retry still possible', async () => {
    const { engine, server, store, setModules } = setup();
    server.disabled.add('customers');
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    setModules(null);
    expect(await engine.releaseHeld()).toBe(0);
    expect((await store.get(op.operationId))?.status).toBe('BLOCKED_BY_POLICY');
    server.disabled.delete('customers');
    await engine.retry(op.operationId);
    expect((await engine.syncNow()).accepted).toBe(1);
  });

  it('other ops of enabled modules are not held up', async () => {
    const { engine, server, setModules } = setup();
    server.disabled.add('attendance');
    setModules(['customers', 'visits']);
    await engine.enqueue({ entity: 'attendance', entityId: 'a1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    const r = await engine.syncNow();
    expect(r).toMatchObject({ accepted: 1, blocked: 1 });
  });
});

describe('pull 403 MODULE_NOT_ENABLED', () => {
  it('stops pulling that module only, tells the app, and the run does not fail', async () => {
    const { engine, server, onModuleDisabled } = setup(['masters', 'customers', 'visits']);
    server.disabled.add('customers');
    const r = await engine.syncNow();
    expect(r.error).toBeUndefined();
    expect(r.skipped).toBeUndefined();
    expect(r.skippedDatasets).toEqual(['customers']);
    expect(server.pulls).toEqual(['masters', 'customers', 'visits']);
    expect(onModuleDisabled).toHaveBeenCalledWith('customers');
  });

  it('a dataset of a module the bootstrap already lists as off is not requested at all', async () => {
    const { engine, server, onModuleDisabled, setModules } = setup(['masters', 'customers', 'visits']);
    setModules(['visits']);
    const r = await engine.syncNow();
    expect(server.pulls).toEqual(['masters', 'visits']);
    expect(r.skippedDatasets).toEqual(['customers']);
    expect(onModuleDisabled).not.toHaveBeenCalled();
  });

  it('other pull errors still fail the run (unchanged)', async () => {
    const store = new MemoryOutboxStore();
    const engine = new SyncEngine({
      store, applier, cursors: new MemoryCursorStore(), uuid: () => 'x', datasets: ['customers'],
      transport: { push: async () => [], pull: async () => { throw new TransportError('NETWORK_ERROR', 'offline'); } },
    });
    expect((await engine.syncNow()).error).toBe('NETWORK_ERROR');
  });
});

/** Decision (a): subscription not active → push BLOCKED_BY_POLICY / SUBSCRIPTION_EXPIRED, bootstrap modules []. */
function subscriptionServer() {
  let active = true;
  const recorded: string[] = [];
  const pulls: PullDataset[] = [];
  const transport: SyncTransport = {
    async push(ops) {
      return ops.map((op): PushResult => {
        if (!active) return { operationId: op.operationId, status: 'BLOCKED_BY_POLICY', error: { code: SUBSCRIPTION_EXPIRED, message: 'Subscription is not active' } };
        recorded.push(op.operationId);
        return { operationId: op.operationId, status: 'ACCEPTED', serverVersion: 1 };
      });
    },
    async pull(ds): Promise<PullResponse> {
      pulls.push(ds);
      if (!active && ds !== 'masters') throw new TransportError(SUBSCRIPTION_EXPIRED, 'Subscription is not active', false);
      return { changes: [], nextCursor: 'c', hasMore: false, resetRequired: false };
    },
  };
  return { transport, recorded, pulls, setActive: (v: boolean) => (active = v) };
}

function setupSubscription(opts: { withFlag?: boolean; datasets?: PullDataset[] } = {}) {
  const server = subscriptionServer();
  const store = new MemoryOutboxStore();
  const boot: { modules: string[]; subscriptionActive: boolean } = { modules: ['customers', 'visits', 'attendance'], subscriptionActive: true };
  const onSubscriptionInactive = jest.fn(() => {
    boot.subscriptionActive = false;
    boot.modules = [];
  });
  const engine = new SyncEngine({
    store, applier, cursors: new MemoryCursorStore(), transport: server.transport, uuid: () => `sub-${++n}`, jitter: () => 1, datasets: opts.datasets ?? [],
    modules: () => boot.modules,
    ...(opts.withFlag === false ? {} : { subscriptionActive: () => boot.subscriptionActive }),
    onSubscriptionInactive,
  });
  return { server, store, engine, boot, onSubscriptionInactive };
}

describe('push BLOCKED_BY_POLICY / SUBSCRIPTION_EXPIRED (subscription not active)', () => {
  it('is held like MODULE_NOT_ENABLED: kept, on hold (not an issue), app told, not re-sent while inactive', async () => {
    const { engine, server, store, onSubscriptionInactive } = setupSubscription();
    server.setActive(false);
    const op = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: {}, baseVersion: 1 });
    const r = await engine.syncNow();
    expect(r).toMatchObject({ blocked: 1, failed: 0 });
    const stored = await store.get(op.operationId);
    expect(stored).toMatchObject({ status: 'BLOCKED_BY_POLICY', lastErrorCode: SUBSCRIPTION_EXPIRED });
    expect(isHeldOp(stored!)).toBe(true);
    expect(onSubscriptionInactive).toHaveBeenCalled();
    const counts = await engine.counts();
    expect(counts).toMatchObject({ held: 1, blocked: 0, failed: 0 });
    expect(unsyncedTotal(counts)).toBe(1);
    expect(attentionTotal(counts)).toBe(0);
    expect((await engine.syncNow({ force: true })).pushed).toBe(0);
    expect(await engine.releaseHeld()).toBe(0);
  });

  it('is released with the SAME operationId on the bootstrap refresh that says subscriptionActive: true', async () => {
    const { engine, server, store, boot } = setupSubscription();
    server.setActive(false);
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c9', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    server.setActive(true);
    // Server active again but the phone's bootstrap is not refreshed yet: still held.
    expect((await engine.syncNow()).pushed).toBe(0);
    boot.subscriptionActive = true;
    boot.modules = ['customers', 'visits', 'attendance'];
    const r = await engine.syncNow();
    expect(r.accepted).toBe(1);
    expect(server.recorded).toEqual([op.operationId]);
    expect((await store.get(op.operationId))?.status).toBe('SYNCED');
  });

  it('active again but the op\'s module is still off → stays held', async () => {
    const { engine, server, boot } = setupSubscription();
    server.setActive(false);
    await engine.enqueue({ entity: 'attendance', entityId: 'a7', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    boot.subscriptionActive = true;
    boot.modules = ['customers', 'visits'];
    expect(await engine.releaseHeld()).toBe(0);
  });

  it('missing subscriptionActive (older server / no flag) counts as active', async () => {
    const { engine, server, store, boot } = setupSubscription({ withFlag: false });
    server.setActive(false);
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    server.setActive(true);
    boot.modules = ['customers'];
    expect(await engine.releaseHeld()).toBe(1);
    expect((await engine.syncNow()).accepted).toBe(1);
    expect((await store.get(op.operationId))?.status).toBe('SYNCED');
  });

  it('a later op of the same record is held behind it (never overtakes) and both go once, in order', async () => {
    const { engine, server, store, boot } = setupSubscription();
    server.setActive(false);
    const a = await engine.enqueue({ entity: 'customer', entityId: 'c2', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    const b = await engine.enqueue({ entity: 'customer', entityId: 'c2', op: 'UPDATE', payload: {}, baseVersion: 1 });
    await engine.syncNow();
    expect(await store.get(b.operationId)).toMatchObject({ status: 'BLOCKED_BY_POLICY', lastErrorCode: SUBSCRIPTION_EXPIRED });
    server.setActive(true);
    boot.subscriptionActive = true;
    boot.modules = ['customers'];
    await engine.syncNow();
    expect(server.recorded).toEqual([a.operationId, b.operationId]);
  });

  it('pull 403 SUBSCRIPTION_EXPIRED skips the dataset, tells the app, and the run does not fail', async () => {
    const { engine, server, onSubscriptionInactive } = setupSubscription({ datasets: ['masters', 'customers', 'visits'] });
    server.setActive(false);
    const r = await engine.syncNow();
    expect(r.error).toBeUndefined();
    expect(onSubscriptionInactive).toHaveBeenCalled();
    // After the first 403 the app marked modules [] → the remaining module datasets are not requested.
    expect(server.pulls).toEqual(['masters', 'customers']);
    expect(r.skippedDatasets).toEqual(['customers', 'visits']);
  });
});

describe('push MODULE_NOT_ENABLED tells the app (bootstrap was stale)', () => {
  it('calls onModuleDisabled with the op\'s module', async () => {
    const { engine, server, onModuleDisabled } = setup();
    server.disabled.add('visits');
    await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: {}, baseVersion: 1 });
    await engine.syncNow();
    expect(onModuleDisabled).toHaveBeenCalledWith('visits');
  });
});
