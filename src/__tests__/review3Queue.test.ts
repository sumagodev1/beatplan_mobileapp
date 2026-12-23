/**
 * Code review 3 (PHASE10_CODE_REVIEW3.md) A and F on the real migrations (node:sqlite stand-in), the real outbox store
 * (newest first from listAll, like the phone) and the real local applier, with a small server that keeps versions:
 *  - A: three and more later edits of a record behind a conflict are settled by ONE answer (Keep mine or Discard) and
 *    reach the server in the order they were made — customer, visit, attendance (break start, break end, check-out,
 *    next-day check-in) and a record waiting on another one. The answer is one transaction (a crash in the middle
 *    leaves the conflict as it was). A queue stored by an earlier build in a circle is released at start in order.
 *  - F: after Discard the phone shows the server's copy with every later queued change re-applied as it was queued.
 */
import { getDb, wipeDatabase } from '../core/db/database';
import { SqliteCursorStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import { createRepositories } from '../core/db/repositories';
import { SyncEngine } from '../core/sync/syncEngine';
import type { OutboxOperation, PushRequestItem, PushResult, SyncTransport } from '../core/sync/types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(5)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

type SRec = Record<string, unknown> & { id: string; version: number };

/** Versions, conflicts and the order changes arrive in; idempotent by operation id like the real server. */
export class FakeServer {
  recs = new Map<string, SRec>();
  processed = new Map<string, PushResult>();
  log: string[] = [];
  push(ops: PushRequestItem[]): PushResult[] {
    return ops.map((op) => {
      const prior = this.processed.get(op.operationId);
      if (prior) return { ...prior, status: 'DUPLICATE_ALREADY_PROCESSED' };
      const r = this.apply(op);
      this.processed.set(op.operationId, r);
      return r;
    });
  }
  private apply(op: PushRequestItem): PushResult {
    const id = op.operationId;
    let rec = this.recs.get(op.entityId);
    if (op.op === 'CREATE') {
      if (rec) return { operationId: id, status: 'CONFLICT', serverVersion: rec.version, serverRecord: { ...rec }, error: { code: 'CONFLICT', message: 'exists' } };
      if (op.entity === 'attendance') {
        const open = [...this.recs.values()].find((r) => r.date && !r.checkOutAt && r.checkInAt);
        if (open) return { operationId: id, status: 'REJECTED', error: { code: 'CONFLICT', message: 'open day', details: { reason: 'OPEN_DAY_EXISTS' } } };
      }
      rec = { ...op.payload, id: op.entityId, version: 1 } as SRec;
      this.recs.set(op.entityId, rec);
      this.log.push(`${op.entityId}:CREATE`);
      return { operationId: id, status: 'ACCEPTED', serverVersion: 1, serverRecord: { ...rec } };
    }
    if (!rec) return { operationId: id, status: 'REJECTED', error: { code: 'NOT_FOUND', message: 'no record' } };
    if (op.baseVersion !== rec.version) return { operationId: id, status: 'CONFLICT', serverVersion: rec.version, serverRecord: { ...rec }, error: { code: 'CONFLICT', message: 'changed' } };
    if (op.op === 'UPDATE') {
      if (op.entity === 'attendance' && op.payload.checkOut) Object.assign(rec, { checkOutAt: op.clientTime, checkOutLat: op.payload.checkOutLat ?? null });
      else Object.assign(rec, op.payload);
    } else if (op.action === 'break_start') rec.onBreakSince = op.clientTime;
    else if (op.action === 'break_end') rec.onBreakSince = null;
    else if (op.action === 'check_in') Object.assign(rec, { status: 'IN_PROGRESS', checkInAt: op.clientTime });
    else if (op.action === 'complete') Object.assign(rec, { status: 'DONE', outcome: op.payload.outcome, completedAt: op.clientTime });
    rec.version += 1;
    this.log.push(`${op.entityId}:${op.action ?? JSON.stringify(op.payload)}`);
    return { operationId: id, status: 'ACCEPTED', serverVersion: rec.version, serverRecord: { ...rec } };
  }
  /** Someone else changes the record (a manager on the web). */
  touch(id: string, patch: Record<string, unknown> = {}) {
    const r = this.recs.get(id)!;
    Object.assign(r, patch, { version: r.version + 1 });
  }
}

let n = 0;
async function setup(opts: { crashOnInsert?: () => boolean } = {}) {
  await wipeDatabase();
  const db = await getDb();
  const repos = createRepositories(getDb);
  const real = new SqliteOutboxStore(getDb);
  const store = Object.assign(Object.create(Object.getPrototypeOf(real)) as SqliteOutboxStore, real, {
    insert: async (op: OutboxOperation) => {
      if (opts.crashOnInsert?.()) throw new Error('app killed');
      return real.insert(op);
    },
  });
  const server = new FakeServer();
  const transport: SyncTransport = { push: async (ops) => server.push(ops), pull: async () => ({ changes: [], nextCursor: 'x', hasMore: false, resetRequired: false }) };
  const engine = new SyncEngine({
    store, transport, cursors: new SqliteCursorStore(getDb), applier: repos.applier, uuid: () => `op-${++n}`, jitter: () => 0,
    transaction: async <T,>(fn: () => Promise<T>) => {
      let out: T | undefined;
      await db.withTransactionAsync(async () => {
        out = await fn();
      });
      return out as T;
    },
  });
  /** Push, answer every conflict with `choice`, push again — until nothing is open. Returns the questions asked. */
  const settle = async (choice: 'KEEP_MINE' | 'KEEP_SERVER', between?: () => Promise<void>) => {
    let asked = 0;
    for (let i = 0; i < 10; i++) {
      await engine.syncNow({ force: true, pull: false });
      const conflicts = (await store.listAll()).filter((o) => o.status === 'CONFLICT');
      if (!conflicts.length) break;
      for (const c of conflicts) {
        asked++;
        await engine.resolveConflict(c.operationId, choice);
      }
      await between?.();
    }
    return asked;
  };
  const open = async () => (await store.listAll()).filter((o) => o.status !== 'SYNCED');
  return { db, repos, store, server, engine, settle, open };
}

const customer = (id: string, version: number, phone: string) => ({ id, name: 'Ganesh Kirana', phone, version });

describe('A: one answer settles a record with three and more later edits, in the order they were made', () => {
  it.each([3, 4, 5])('customer, %i edits — Keep mine: asked once, every edit sent in order, newest on the server', async (edits) => {
    const { repos, server, engine, settle, open } = await setup();
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    await repos.applier.applyServerRecord('customer', customer('c1', 4, 'old'));
    const phones = Array.from({ length: edits }, (_, i) => String(111 * (i + 1)));
    for (const phone of phones) await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone }, baseVersion: 4 });
    expect(await settle('KEEP_MINE')).toBe(1);
    expect(await open()).toEqual([]);
    expect(server.log).toEqual(phones.map((p) => `c1:${JSON.stringify({ phone: p })}`));
    expect(server.recs.get('c1')!.phone).toBe(phones.at(-1));
    expect((await repos.customers.get('c1'))!.phone).toBe(phones.at(-1));
  });

  it.each([3, 4])('customer, %i edits — Discard: asked once, the later edits go, the phone shows them at once (F)', async (edits) => {
    const { repos, server, engine, store, open } = await setup();
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    await repos.applier.applyServerRecord('customer', customer('c1', 4, 'old'));
    const phones = Array.from({ length: edits }, (_, i) => String(111 * (i + 1)));
    for (const phone of phones) await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone }, baseVersion: 4 });
    await engine.syncNow({ force: true, pull: false });
    const [conflict] = (await store.listAll()).filter((o) => o.status === 'CONFLICT');
    await engine.resolveConflict(conflict!.operationId, 'KEEP_SERVER');
    expect((await repos.customers.get('c1'))!.phone).toBe(phones.at(-1)); // still queued, still shown
    await engine.syncNow({ force: true, pull: false });
    expect((await store.listAll()).filter((o) => o.status === 'CONFLICT')).toEqual([]);
    expect(await open()).toEqual([]);
    expect(server.log).toEqual(phones.slice(1).map((p) => `c1:${JSON.stringify({ phone: p })}`));
  });

  it('a visit: check-in, completion and a note behind a conflict — Keep mine sends them in order; Discard keeps showing them (F)', async () => {
    for (const choice of ['KEEP_MINE', 'KEEP_SERVER'] as const) {
      const { repos, server, engine, settle, open } = await setup();
      const v = { id: 'v1', customerId: 'c1', plannedDate: '2026-12-23', sequence: 1, status: 'PLANNED', version: 1 };
      server.recs.set('v1', { ...v } as SRec);
      await repos.applier.applyServerRecord('visit', v);
      server.touch('v1', { notes: 'from the web' });
      await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'check_in', payload: { status: 'IN_PROGRESS' }, baseVersion: 1, localChange: { status: 'IN_PROGRESS', checkInAt: '2026-12-23T09:00:00.000Z' } });
      await engine.enqueue({
        entity: 'visit', entityId: 'v1', op: 'ACTION', action: 'complete', payload: { status: 'DONE', outcome: 'ORDER' }, baseVersion: 1,
        localChange: { status: 'DONE', outcome: 'ORDER', completedAt: '2026-12-23T09:30:00.000Z', _followUpRequested: { kind: 'TASK', at: '2026-12-23T09:30:00.000Z' } },
      });
      await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'UPDATE', payload: { notes: 'mine' }, baseVersion: 1 });
      if (choice === 'KEEP_SERVER') {
        await engine.syncNow({ force: true, pull: false });
        const c = (await open()).find((o) => o.status === 'CONFLICT')!;
        expect(c.action).toBe('check_in');
        await engine.resolveConflict(c.operationId, 'KEEP_SERVER');
        // F: the completion and the note are still queued, so the phone still shows them over the server's copy
        expect(await repos.visits.get('v1')).toMatchObject({ status: 'DONE', outcome: 'ORDER', notes: 'mine', version: 2 });
        expect((await repos.visits.extras('v1'))._followUpRequested).toEqual({ kind: 'TASK', at: '2026-12-23T09:30:00.000Z' });
      }
      expect(await settle(choice)).toBe(choice === 'KEEP_MINE' ? 1 : 0);
      expect(await open()).toEqual([]);
      expect(server.log).toEqual([...(choice === 'KEEP_MINE' ? ['v1:check_in'] : []), 'v1:complete', `v1:${JSON.stringify({ notes: 'mine' })}`]);
    }
  });

  it('attendance: break start, break end, check-out and the next day\'s check-in behind a conflict — nothing stays stuck', async () => {
    for (const choice of ['KEEP_MINE', 'KEEP_SERVER'] as const) {
      const { repos, server, engine, settle, open, db } = await setup();
      const d1 = { id: 'd1', userId: 'u1', date: '2026-12-22', checkInAt: '2026-12-22T09:00:00.000Z', checkOutAt: null, version: 1 };
      server.recs.set('d1', { ...d1 } as SRec);
      await repos.applier.applyServerRecord('attendance', d1);
      server.touch('d1', { note: 'manager correction' });
      const start = await engine.enqueue({ entity: 'attendance', entityId: 'd1', op: 'ACTION', action: 'break_start', payload: {}, baseVersion: 1, clientTime: '2026-12-22T13:00:00.000Z' });
      const end = await engine.enqueue({ entity: 'attendance', entityId: 'd1', op: 'ACTION', action: 'break_end', payload: {}, baseVersion: 1, dependsOn: start.operationId, clientTime: '2026-12-22T13:30:00.000Z' });
      const out = await engine.enqueue({
        entity: 'attendance', entityId: 'd1', op: 'UPDATE', payload: { checkOut: true, checkOutLat: 18.5 }, baseVersion: 1, clientTime: '2026-12-22T18:00:00.000Z',
        localChange: { checkOutAt: '2026-12-22T18:00:00.000Z', checkOutLat: 18.5, checkOutLng: 73.8 },
      });
      await engine.enqueue({ entity: 'attendance', entityId: 'd2', op: 'CREATE', payload: { date: '2026-12-23', checkInAt: '2026-12-23T09:00:00.000Z' }, baseVersion: null, dependsOn: out.operationId, clientTime: '2026-12-23T09:00:00.000Z' });
      void end;
      if (choice === 'KEEP_SERVER') {
        await engine.syncNow({ force: true, pull: false });
        const c = (await open()).find((o) => o.status === 'CONFLICT')!;
        expect(c.action).toBe('break_start');
        await engine.resolveConflict(c.operationId, 'KEEP_SERVER');
        // F: the check-out is still queued: the day still shows checked out
        const row = await db.getFirstAsync<{ check_out_at: string | null }>('SELECT check_out_at FROM attendance WHERE id = ?', ['d1']);
        expect(row!.check_out_at).toBe('2026-12-22T18:00:00.000Z');
      }
      expect(await settle(choice)).toBe(choice === 'KEEP_MINE' ? 1 : 0);
      expect(await open()).toEqual([]);
      expect(server.log).toEqual([...(choice === 'KEEP_MINE' ? ['d1:break_start'] : []), 'd1:break_end', `d1:${JSON.stringify({ checkOut: true, checkOutLat: 18.5 })}`, 'd2:CREATE']);
      // the check-out keeps the moment it was made
      expect(server.recs.get('d1')!.checkOutAt).toBe('2026-12-22T18:00:00.000Z');
    }
  });

  it('a record waiting on another record\'s change follows it after Keep mine (chained records)', async () => {
    const { repos, server, engine, settle, open } = await setup();
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    await repos.applier.applyServerRecord('customer', customer('c1', 4, 'old'));
    const first = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '111' }, baseVersion: 4 });
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '222' }, baseVersion: 4 });
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '333' }, baseVersion: 4 });
    await engine.enqueue({ entity: 'visit', entityId: 'v9', op: 'CREATE', payload: { customerId: 'c1', plannedDate: '2026-12-23', status: 'PLANNED' }, baseVersion: null, dependsOn: first.operationId });
    expect(await settle('KEEP_MINE')).toBe(1);
    expect(await open()).toEqual([]);
    expect(server.log.indexOf('v9:CREATE')).toBeGreaterThan(server.log.indexOf(`c1:${JSON.stringify({ phone: '111' })}`));
    expect(server.recs.get('c1')!.phone).toBe('333');
  });

  it('the old operation stays in history (SUPERSEDED); the re-sent one takes its queue place and keeps its time', async () => {
    const { server, engine, store } = await setup();
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    const a = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '111' }, baseVersion: 4, clientTime: '2026-12-23T08:00:00.000Z' });
    const b = await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: '222' }, baseVersion: 4 });
    await engine.syncNow({ force: true, pull: false });
    const next = await engine.resolveConflict(a.operationId, 'KEEP_MINE');
    expect(next).toMatchObject({ seq: a.seq, status: 'QUEUED', baseVersion: 5, clientTime: '2026-12-23T08:00:00.000Z', payload: { phone: '111' } });
    expect(next!.operationId).not.toBe(a.operationId);
    expect(await store.get(a.operationId)).toMatchObject({ status: 'SYNCED', resolution: 'SUPERSEDED' });
    expect((await store.get(b.operationId))!.seq).toBeGreaterThan(a.seq);
    expect(await engine.resolveConflict(a.operationId, 'KEEP_MINE')).toBeNull(); // answered once
  });

  it('the answer is one transaction: an app killed in the middle leaves the conflict exactly as it was', async () => {
    let crash = false;
    const { server, engine, store, settle } = await setup({ crashOnInsert: () => crash });
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    for (const phone of ['111', '222', '333']) await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone }, baseVersion: 4 });
    await engine.syncNow({ force: true, pull: false });
    const before = (await store.listAll()).sort((x, y) => x.seq - y.seq);
    const c = before.find((o) => o.status === 'CONFLICT')!;
    crash = true;
    await expect(engine.resolveConflict(c.operationId, 'KEEP_MINE')).rejects.toThrow('app killed');
    crash = false;
    expect((await store.listAll()).sort((x, y) => x.seq - y.seq)).toEqual(before);
    expect(await settle('KEEP_MINE')).toBe(1);
    expect(server.recs.get('c1')!.phone).toBe('333');
  });
});

describe('A: a queue an earlier build left in a circle is released at start', () => {
  /** What the earlier build stored after two "Keep mine" answers on 111 / 222 / 333 (see the review's proof). */
  async function storedCircle(store: SqliteOutboxStore) {
    const base = { entity: 'customer' as const, entityId: 'c1', op: 'UPDATE' as const, action: null, attempts: 1, nextAttemptAt: 0, serverRecord: null, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, localChange: null };
    const row = (id: string, seq: number, phone: string, over: Partial<OutboxOperation>): OutboxOperation => ({
      ...base, operationId: id, seq, payload: { phone }, baseVersion: 4, dependsOn: null, status: 'QUEUED', resolution: null,
      clientTime: `2026-12-23T0${seq}:00:00.000Z`, createdAt: seq, updatedAt: seq, ...over,
    });
    const ops = [
      row('a', 1, '111', { status: 'SYNCED', resolution: 'SUPERSEDED' }),
      row('b', 2, '222', { status: 'SYNCED', resolution: 'SUPERSEDED' }),
      row('c', 3, '333', { dependsOn: 'n1' }),
      row('n1', 4, '111', { dependsOn: 'n2', baseVersion: 5 }),
      row('n2', 5, '222', { baseVersion: 6 }),
      // another record's op, not part of the circle: untouched
      { ...row('x', 6, 'x', {}), entityId: 'c2', payload: { phone: 'x' } },
    ];
    for (const o of ops) await store.insert(o);
    return ops;
  }

  it('is stuck without the release (all queued, nothing sent)', async () => {
    const { server, engine, store, open } = await setup();
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    server.recs.set('c2', customer('c2', 4, 'y') as never);
    await storedCircle(store);
    await engine.syncNow({ force: true, pull: false });
    expect((await open()).map((o) => o.operationId).sort()).toEqual(['c', 'n1', 'n2']);
  });

  it('gets the order the edits were made in back, keeps payloads and times, and then sends everything', async () => {
    const { server, engine, store, open } = await setup();
    server.recs.set('c1', customer('c1', 5, 'web') as never);
    server.recs.set('c2', customer('c2', 4, 'y') as never);
    const stored = await storedCircle(store);
    await engine.recoverAfterRestart();
    const now = (await open()).sort((x, y) => x.seq - y.seq);
    expect(now.filter((o) => o.entityId === 'c1').map((o) => o.payload.phone)).toEqual(['111', '222', '333']);
    expect(now.find((o) => o.operationId === 'x')).toEqual(stored.find((o) => o.operationId === 'x'));
    for (const o of now) {
      const was = stored.find((s) => s.operationId === o.operationId)!;
      expect({ clientTime: o.clientTime, createdAt: o.createdAt, payload: o.payload }).toEqual({ clientTime: was.clientTime, createdAt: was.createdAt, payload: was.payload });
    }
    await engine.syncNow({ force: true, pull: false });
    expect(await open()).toEqual([]);
    expect(server.recs.get('c1')!.phone).toBe('333');
    // a second start changes nothing
    await engine.recoverAfterRestart();
    expect(await open()).toEqual([]);
  });
});
