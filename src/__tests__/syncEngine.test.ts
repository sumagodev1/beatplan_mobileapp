import { SyncEngine, TransportError } from '../core/sync/syncEngine';
import { MemoryCursorStore, MemoryOutboxStore } from '../core/sync/memoryStores';
import type { LocalApplier, PullResponse, PushRequestItem, PushResult, SyncTransport } from '../core/sync/types';
import { backoffDelayMs } from '../core/sync/backoff';
import { retryUseless } from '../core/sync/refusals';

/** A fake idempotent server. */
function fakeServer() {
  const processed = new Map<string, PushResult>();
  const versions = new Map<string, number>();
  const applied: PushRequestItem[] = [];
  let mode: 'ok' | 'down' = 'ok';
  const overrides = new Map<string, PushResult['status']>();
  const transport: SyncTransport = {
    async push(ops) {
      if (mode === 'down') throw new TransportError('NETWORK_ERROR', 'offline');
      return ops.map((op) => {
        const prior = processed.get(op.operationId);
        if (prior) return { ...prior, status: 'DUPLICATE_ALREADY_PROCESSED' as const };
        const forced = overrides.get(op.operationId) ?? overrides.get(op.entityId);
        if (forced === 'RETRYABLE_FAILURE') return { operationId: op.operationId, status: forced };
        if (forced && forced !== 'CONFLICT') {
          const r = { operationId: op.operationId, status: forced, error: { code: 'VALIDATION_FAILED', message: 'bad' } };
          processed.set(op.operationId, r);
          return r;
        }
        const current = versions.get(op.entityId) ?? 0;
        if (forced === 'CONFLICT' || (op.op !== 'CREATE' && op.baseVersion !== null && op.baseVersion !== current)) {
          return { operationId: op.operationId, status: 'CONFLICT' as const, serverVersion: current, serverRecord: { id: op.entityId, version: current, notes: 'server' } };
        }
        const v = current + 1;
        versions.set(op.entityId, v);
        applied.push(op);
        const r: PushResult = { operationId: op.operationId, status: 'ACCEPTED', serverVersion: v, serverRecord: { id: op.entityId, version: v } };
        processed.set(op.operationId, r);
        return r;
      });
    },
    async pull(): Promise<PullResponse> {
      if (mode === 'down') throw new TransportError('NETWORK_ERROR', 'offline');
      return { changes: [], nextCursor: 'c1', hasMore: false, resetRequired: false };
    },
  };
  return { transport, applied, versions, overrides, setMode: (m: 'ok' | 'down') => (mode = m) };
}

function applierSpy(): LocalApplier & { accepted: string[]; serverApplied: unknown[] } {
  const a = {
    accepted: [] as string[],
    serverApplied: [] as unknown[],
    async onAccepted(op: { operationId: string }) { a.accepted.push(op.operationId); },
    async applyChanges() {},
    async resetDataset() {},
    async applyServerRecord(_e: unknown, r: unknown) { a.serverApplied.push(r); },
  };
  return a;
}

let n = 0;
const uuid = () => `op-${++n}`;

function setup(opts: { now?: () => number } = {}) {
  const server = fakeServer();
  const store = new MemoryOutboxStore();
  const applier = applierSpy();
  const engine = new SyncEngine({ store, transport: server.transport, applier, cursors: new MemoryCursorStore(), uuid, jitter: () => 1, datasets: ['customers'], ...opts });
  return { server, store, applier, engine };
}

beforeEach(() => (n = 0));

describe('SyncEngine', () => {
  it('pushes queued ops in order and marks them SYNCED', async () => {
    const { engine, server, store } = setup();
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: { name: 'A' }, baseVersion: null });
    await engine.enqueue({ entity: 'customer', entityId: 'c2', op: 'CREATE', payload: { name: 'B' }, baseVersion: null });
    const report = await engine.syncNow();
    expect(report).toMatchObject({ pushed: 2, accepted: 2, failed: 0 });
    expect(server.applied.map((o) => o.entityId)).toEqual(['c1', 'c2']);
    expect((await store.listAll()).every((o) => o.status === 'SYNCED')).toBe(true);
  });

  it('offline: nothing is lost, ops stay QUEUED with backoff, then sync on reconnect', async () => {
    let now = 1_000;
    const { engine, server, store } = setup({ now: () => now });
    server.setMode('down');
    await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: 0 });
    const r1 = await engine.syncNow();
    expect(r1.error).toBe('NETWORK_ERROR');
    const [op] = await store.listAll();
    expect(op).toMatchObject({ status: 'QUEUED', attempts: 1, lastErrorCode: 'NETWORK_ERROR' });
    expect(op!.nextAttemptAt).toBeGreaterThan(now);

    server.setMode('ok');
    expect((await engine.syncNow()).pushed).toBe(0); // still backing off
    now += 60_000;
    expect((await engine.syncNow()).accepted).toBe(1);
  });

  it('the person signed out during a push (core/api/http.ts "The session changed"): the change waits and goes once when they are back', async () => {
    const { engine, server, store } = setup();
    const push = server.transport.push;
    server.transport.push = async () => { throw new TransportError('CONFLICT', 'The session changed', true); };
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    expect((await store.listAll())[0]).toMatchObject({ status: 'QUEUED', lastErrorCode: 'CONFLICT' });
    server.transport.push = push;
    await engine.recoverAfterRestart(); // every sign-in does this
    await engine.syncNow({ force: true });
    await engine.syncNow({ force: true });
    expect(server.applied).toHaveLength(1);
    expect((await store.listAll())[0]!.status).toBe('SYNCED');
  });

  it('force sync (user tapped Sync now) ignores backoff', async () => {
    const { engine, server } = setup({ now: () => 5 });
    server.setMode('down');
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.syncNow();
    server.setMode('ok');
    expect((await engine.syncNow({ force: true })).accepted).toBe(1);
  });

  it('app killed mid-sync: SYNCING ops are re-queued and the server dedupes (no duplicates)', async () => {
    const { engine, server, store, applier } = setup();
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    // Server processes the request but the app dies before saving the result.
    const [op] = await store.listAll();
    await server.transport.push([{ ...op!, action: null }]);
    await store.update(op!.operationId, { status: 'SYNCING' });

    const restarted = store.snapshot();
    const engine2 = new SyncEngine({ store: restarted, transport: server.transport, applier, cursors: new MemoryCursorStore(), uuid, jitter: () => 1, datasets: [] });
    expect(await engine2.recoverAfterRestart()).toBe(1);
    const report = await engine2.syncNow();
    expect(report.accepted).toBe(1);
    expect(server.applied).toHaveLength(1); // applied exactly once
    expect((await restarted.get(op!.operationId))?.status).toBe('SYNCED');
    void engine;
  });

  it('sequential offline edits to one record do not self-conflict (follower rebase)', async () => {
    const { engine, server, store } = setup();
    server.versions.set('v1', 1);
    await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: {}, baseVersion: 1 });
    await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: {}, baseVersion: 1 });
    const r = await engine.syncNow();
    expect(r).toMatchObject({ accepted: 2, conflicts: 0 });
    expect(server.versions.get('v1')).toBe(3);
    expect((await store.listAll()).map((o) => o.status)).toEqual(['SYNCED', 'SYNCED']);
  });

  it('dependent op waits until its dependency is SYNCED', async () => {
    const { engine, server } = setup();
    const create = await engine.enqueue({ entity: 'attendance', entityId: 'a1', op: 'CREATE', payload: {}, baseVersion: null });
    server.overrides.set(create.operationId, 'RETRYABLE_FAILURE');
    await engine.enqueue({ entity: 'attendance', entityId: 'a2', op: 'UPDATE', payload: {}, baseVersion: null, dependsOn: create.operationId });
    await engine.syncNow({ force: true });
    expect(server.applied).toHaveLength(0);
    server.overrides.clear();
    await engine.syncNow({ force: true });
    expect(server.applied.map((o) => o.entityId)).toEqual(['a1', 'a2']);
  });

  it('a child is never in the same push batch as a parent that is not confirmed yet (the server has no dependsOn)', async () => {
    const { engine, server } = setup();
    const batches: string[][] = [];
    const push = server.transport.push.bind(server.transport);
    server.transport.push = async (ops, meta) => {
      batches.push(ops.map((o) => o.entityId));
      return push(ops, meta);
    };
    const parent = await engine.enqueue({ entity: 'customer', entityId: 'cust', op: 'CREATE', payload: {}, baseVersion: null });
    await engine.enqueue({ entity: 'visit', entityId: 'vis', op: 'CREATE', payload: { customerId: 'cust' }, baseVersion: null, dependsOn: parent.operationId });
    server.overrides.set(parent.operationId, 'RETRYABLE_FAILURE');
    await engine.syncNow();
    expect(batches).toEqual([['cust']]); // the parent failed retryably: the child was never sent
    server.overrides.clear();
    await engine.syncNow({ force: true });
    expect(batches.slice(1)).toEqual([['cust'], ['vis']]); // parent confirmed first, child in a later batch
  });

  it('review M12: details.permanent is honoured for any code — REJECTED CONFLICT STALE_VERSION, BLOCKED_BY_POLICY, CONFLICT RECORD_LOCKED: no Retry', async () => {
    const { engine, server, store } = setup();
    const results = new Map<string, PushResult>();
    const push = server.transport.push.bind(server.transport);
    server.transport.push = async (ops, meta) => {
      const own = ops.filter((o) => results.has(o.entityId));
      const rest = await push(ops.filter((o) => !results.has(o.entityId)), meta);
      return [...rest, ...own.map((o) => ({ ...results.get(o.entityId)!, operationId: o.operationId }))];
    };
    const perm = (code: string, reason: string) => ({ code, message: reason, details: { reason, permanent: true } });
    results.set('r1', { operationId: '', status: 'REJECTED', error: perm('CONFLICT', 'STALE_VERSION') });
    results.set('r2', { operationId: '', status: 'BLOCKED_BY_POLICY', error: perm('CONFLICT', 'PENDING_APPROVAL') });
    results.set('r3', { operationId: '', status: 'CONFLICT', error: perm('CONFLICT', 'RECORD_LOCKED') });
    results.set('r4', { operationId: '', status: 'REJECTED', error: { code: 'CONFLICT', message: 'x', details: { reason: 'STALE_VERSION', permanent: false } } });
    for (const id of ['r1', 'r2', 'r3', 'r4']) await engine.enqueue({ entity: 'entity_record', entityId: id, op: 'UPDATE', payload: {}, baseVersion: 1 });
    await engine.syncNow();
    const byId = new Map((await store.listAll()).map((o) => [o.entityId, o]));
    for (const id of ['r1', 'r2', 'r3']) {
      expect(byId.get(id)).toMatchObject({ status: 'FAILED', lastErrorCode: 'CONFLICT' });
      expect(retryUseless(byId.get(id)!)).toBe(true);
    }
    expect(byId.get('r4')).toMatchObject({ status: 'FAILED' });
    expect(retryUseless(byId.get('r4')!)).toBe(false); // not permanent: Retry stays
  });

  it('REJECTED → FAILED, visible, and manual retry re-queues it', async () => {
    const { engine, server, store } = setup();
    const op = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    server.overrides.set('c1', 'REJECTED');
    const r = await engine.syncNow();
    expect(r.failed).toBe(1);
    expect(await store.get(op.operationId)).toMatchObject({ status: 'FAILED', lastErrorCode: 'VALIDATION_FAILED' });
    expect(await engine.counts()).toEqual({ pending: 0, failed: 1, conflicts: 0, blocked: 0, held: 0 });
    await engine.retry(op.operationId);
    expect((await store.get(op.operationId))?.status).toBe('QUEUED');
  });

  it('BLOCKED_BY_POLICY is kept visible', async () => {
    const { engine, server, store } = setup();
    const op = await engine.enqueue({ entity: 'attendance', entityId: 'a1', op: 'CREATE', payload: {}, baseVersion: null });
    server.overrides.set('a1', 'BLOCKED_BY_POLICY');
    await engine.syncNow();
    expect((await store.get(op.operationId))?.status).toBe('BLOCKED_BY_POLICY');
  });

  it('CONFLICT → keep server: local record replaced, op closed', async () => {
    const { engine, server, store, applier } = setup();
    server.versions.set('v1', 5);
    const op = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'UPDATE', payload: { notes: 'mine' }, baseVersion: 4 });
    expect((await engine.syncNow()).conflicts).toBe(1);
    expect(await store.get(op.operationId)).toMatchObject({ status: 'CONFLICT', serverRecord: { version: 5 } });
    await engine.resolveConflict(op.operationId, 'KEEP_SERVER');
    expect(applier.serverApplied).toEqual([{ id: 'v1', version: 5, notes: 'server' }]);
    expect(await store.get(op.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'SERVER_WON' });
  });

  it('CONFLICT → keep mine: new op on top of server version is accepted', async () => {
    const { engine, server, store } = setup();
    server.versions.set('v1', 5);
    const op = await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'UPDATE', payload: { notes: 'mine' }, baseVersion: 4 });
    await engine.syncNow();
    const again = await engine.resolveConflict(op.operationId, 'KEEP_MINE');
    expect(again).toMatchObject({ baseVersion: 5, status: 'QUEUED' });
    expect(again!.operationId).not.toBe(op.operationId);
    expect((await engine.syncNow()).accepted).toBe(1);
    expect(await store.get(op.operationId)).toMatchObject({ resolution: 'SUPERSEDED' });
  });

  it('single flight: concurrent syncNow calls share one run', async () => {
    const { engine, server } = setup();
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    const [a, b] = await Promise.all([engine.syncNow(), engine.syncNow()]);
    expect(a).toBe(b);
    expect(server.applied).toHaveLength(1);
  });

  it('FORCE_UPDATE_REQUIRED from server stops sync and notifies', async () => {
    const onBlocked = jest.fn();
    const store = new MemoryOutboxStore();
    const engine = new SyncEngine({
      store, applier: applierSpy(), cursors: new MemoryCursorStore(), uuid, datasets: [], onBlocked,
      transport: { push: async () => { throw new TransportError('FORCE_UPDATE_REQUIRED', 'update', false); }, pull: async () => ({ changes: [], nextCursor: '', hasMore: false, resetRequired: false }) },
    });
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'CREATE', payload: {}, baseVersion: null });
    const r = await engine.syncNow();
    expect(r.skipped).toBe('BLOCKED');
    expect(onBlocked).toHaveBeenCalledWith('FORCE_UPDATE_REQUIRED');
    expect((await store.listAll())[0]?.status).toBe('QUEUED'); // kept for after the update
  });

  it('pull follows cursors and handles resetRequired', async () => {
    const store = new MemoryOutboxStore();
    const cursors = new MemoryCursorStore();
    await cursors.set('customers', 'stale');
    const applier = { ...applierSpy(), applyChanges: jest.fn(async () => {}), resetDataset: jest.fn(async () => {}) };
    const pages: PullResponse[] = [
      { changes: [], nextCursor: '', hasMore: false, resetRequired: true },
      { changes: [{ entity: 'customer', id: 'c1', version: 1, deleted: false, record: { id: 'c1' } }], nextCursor: 'p1', hasMore: true, resetRequired: false },
      { changes: [{ entity: 'customer', id: 'c2', version: 1, deleted: true }], nextCursor: 'p2', hasMore: false, resetRequired: false },
    ];
    const pull = jest.fn(async () => pages.shift()!);
    const engine = new SyncEngine({ store, cursors, applier, uuid, datasets: ['customers'], transport: { push: async () => [], pull } });
    const r = await engine.syncNow();
    expect(applier.resetDataset).toHaveBeenCalledWith('customers');
    expect(applier.applyChanges).toHaveBeenCalledTimes(2);
    expect(r.pulled).toBe(2);
    expect(await cursors.get('customers')).toBe('p2');
    expect(pull.mock.calls.map((c) => (c as unknown[])[1])).toEqual(['stale', null, 'p1']);
  });
});

describe('backoffDelayMs', () => {
  it('grows exponentially and is capped', () => {
    expect(backoffDelayMs(1, { jitter: () => 1 })).toBe(2_000);
    expect(backoffDelayMs(3, { jitter: () => 1 })).toBe(8_000);
    expect(backoffDelayMs(50, { jitter: () => 1 })).toBe(15 * 60_000);
    expect(backoffDelayMs(3, { jitter: () => 0 })).toBe(4_000);
  });
});

describe('sim run 2 M4: several offline edits of one record behind a conflict', () => {
  const three = async (engine: SyncEngine, server: ReturnType<typeof fakeServer>) => {
    server.versions.set('c1', 5); // someone else changed it: the server is at 5, my edits start from 4
    const a = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { name: 'A' }, baseVersion: 4 });
    const b = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '1' }, baseVersion: 4 });
    const c = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { city: 'Pune' }, baseVersion: 4 });
    await engine.syncNow();
    return { a, b, c };
  };

  it('keep mine once: the re-sent change goes first, the later edits follow on its result — one question, not three', async () => {
    const { engine, server, store } = setup();
    const { a } = await three(engine, server);
    expect((await store.listAll()).filter((o) => o.status === 'CONFLICT').map((o) => o.operationId)).toEqual([a.operationId]);
    const next = await engine.resolveConflict(a.operationId, 'KEEP_MINE');
    await engine.syncNow();
    const open = (await store.listAll()).filter((o) => o.status !== 'SYNCED');
    expect(open).toEqual([]);
    expect(server.applied.map((o) => o.payload)).toEqual([{ name: 'A' }, { phone: '1' }, { city: 'Pune' }]);
    expect(server.applied[0]!.operationId).toBe(next!.operationId);
  });

  it('discard once: the server copy plus my newer edits on the phone; the later edits go through on the server version', async () => {
    const { engine, server, store, applier } = setup();
    const { a } = await three(engine, server);
    await engine.resolveConflict(a.operationId, 'KEEP_SERVER');
    expect(applier.serverApplied.at(-1)).toEqual({ id: 'c1', version: 5, notes: 'server', phone: '1', city: 'Pune' });
    await engine.syncNow();
    expect((await store.listAll()).filter((o) => o.status !== 'SYNCED')).toEqual([]);
    expect(server.applied.map((o) => o.payload)).toEqual([{ phone: '1' }, { city: 'Pune' }]);
  });
});
