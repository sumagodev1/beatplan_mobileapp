/**
 * PHASE3_CONTRACT §4 on the phone: a push answered BLOCKED_BY_POLICY / MODULE_NOT_ENABLED is kept (not failed,
 * not lost) and re-sent once the module is enabled again; a pull answered 403 MODULE_NOT_ENABLED stops pulling
 * that module only (no session end).
 */
import { MODULE_NOT_ENABLED, SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullDataset, PullResponse, PushResult, SyncTransport } from '../core/sync/types';
import { unsyncedTotal } from '../core/sync/types';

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
    expect(counts).toEqual({ pending: 0, failed: 0, conflicts: 0, blocked: 1 });
    expect(unsyncedTotal(counts)).toBe(1);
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
    expect(await engine.releaseWaitingForModules()).toBe(0);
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
