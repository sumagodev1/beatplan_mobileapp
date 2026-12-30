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
import { obsoleteBreakFollowers } from '../core/fieldwork/breaks';
import { SqliteCursorStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import { createRepositories } from '../core/db/repositories';
import { SyncEngine } from '../core/sync/syncEngine';
import type { OutboxOperation, SyncTransport } from '../core/sync/types';
import { FakeServer, type SRec } from '../testing/fakeSyncServer';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(5)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

let n = 0;
async function setup(opts: { crashOnInsert?: () => boolean; pull?: SyncTransport['pull'] } = {}) {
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
  const transport: SyncTransport = { push: async (ops) => server.push(ops), pull: opts.pull ?? (async () => ({ changes: [], nextCursor: 'x', hasMore: false, resetRequired: false })) };
  const engine = new SyncEngine({
    store, transport, cursors: new SqliteCursorStore(getDb), applier: repos.applier, uuid: () => `op-${++n}`, jitter: () => 0,
    // as the app wires it (simulator round 3 T3)
    obsoleteAfterServerWin: (srv, followers) => obsoleteBreakFollowers(srv, followers),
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
      const { repos, server, engine, settle, open, db, store } = await setup();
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
      // Simulator round 3 T3: Keep server copy (no break on the server's day) closes the break end quietly — never a
      // refusal — and the check-out follows without a second question.
      expect(server.log).toEqual([...(choice === 'KEEP_MINE' ? ['d1:break_start', 'd1:break_end'] : []), `d1:${JSON.stringify({ checkOut: true, checkOutLat: 18.5 })}`, 'd2:CREATE']);
      expect((await store.listAll()).find((o) => o.operationId === end.operationId)?.resolution).toBe(choice === 'KEEP_SERVER' ? 'OBSOLETE' : null);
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

describe('Sim run 2 part 2: Discard with later edits of a record\'s fields (M4) and a server copy that changed again (N5)', () => {
  const rec = (version: number, data: Record<string, unknown>) => ({ id: 'er1', entityKey: 'shelf_check', statusCode: 'OPEN', data, version });
  const shown = async (repos: ReturnType<typeof createRepositories>) => (await repos.fieldRecords.get('entity_record', 'er1'))?.record.data;

  it('M4: Discard keeps the server\'s other fields and lays each later edit over them field by field', async () => {
    const { repos, server, engine, settle, store } = await setup();
    server.recs.set('er1', rec(5, { outlet: 'Web outlet', facings: 70, note: 'web' }) as never);
    await repos.applier.applyServerRecord('entity_record', rec(4, { outlet: 'Main', facings: 70, note: 'old' }));
    for (const facings of [71, 72, 73]) await engine.enqueue({ entity: 'entity_record', entityId: 'er1', op: 'UPDATE', payload: { data: { facings } }, baseVersion: 4 });
    await engine.syncNow({ force: true, pull: false });
    const c = (await store.listAll()).find((o) => o.status === 'CONFLICT')!;
    await engine.resolveConflict(c.operationId, 'KEEP_SERVER');
    // the phone shows the server's copy with the newest edit on top — not "Outlet: Not filled", not an older value
    expect(await shown(repos)).toEqual({ outlet: 'Web outlet', facings: 73, note: 'web' });
    expect(await settle('KEEP_SERVER')).toBe(0);
    expect(server.recs.get('er1')!.data).toEqual({ outlet: 'Web outlet', facings: 73, note: 'web' });
    expect(await shown(repos)).toEqual({ outlet: 'Web outlet', facings: 73, note: 'web' });
  });

  const pulling = (server: { current?: FakeServer }) => async (ds: string) => {
    const r = ds === 'customers' ? server.current?.recs.get('c1') : undefined;
    return { changes: r ? [{ entity: 'customer', id: 'c1', version: r.version, deleted: false, record: { ...r } }] : [], nextCursor: 'x', hasMore: false, resetRequired: false };
  };

  it.each(['KEEP_SERVER', 'KEEP_MINE'] as const)('N5: the server changes the record again while its conflict waits — %s is judged by the newest copy', async (choice) => {
    const ref: { current?: FakeServer } = {};
    const { repos, server, engine, store } = await setup({ pull: pulling(ref) as never });
    ref.current = server;
    server.recs.set('c1', customer('c1', 5, '09:30') as never);
    await repos.applier.applyServerRecord('customer', customer('c1', 4, 'old'));
    await engine.enqueue({ entity: 'customer', entityId: 'c1', op: 'UPDATE', payload: { phone: 'mine' }, baseVersion: 4 });
    await engine.syncNow({ force: true, pull: false });
    const c = (await store.listAll()).find((o) => o.status === 'CONFLICT')!;
    expect(c.serverRecord).toMatchObject({ phone: '09:30', version: 5 });
    server.touch('c1', { phone: '10:00' }); // the web changes it again: version 6
    await engine.syncNow({ force: true });
    // the card compares with the newest server copy
    expect((await store.get(c.operationId))!.serverRecord).toMatchObject({ phone: '10:00', version: 6 });
    expect((await repos.customers.get('c1'))!.phone).toBe('old'); // the local copy (my side) is untouched until the answer
    await engine.resolveConflict(c.operationId, choice);
    await engine.syncNow({ force: true });
    expect((await store.listAll()).filter((o) => o.status !== 'SYNCED')).toEqual([]); // no second question
    const want = choice === 'KEEP_SERVER' ? '10:00' : 'mine';
    expect(server.recs.get('c1')!.phone).toBe(want);
    expect(await repos.customers.get('c1')).toMatchObject({ phone: want, version: server.recs.get('c1')!.version });
  });

  // Review of c2b11e8 (C1): losing the right to positions does not raise the version (PHASE11 §4.2d).
  it('the same version again without the position: Discard writes no old coordinate; a copy with nothing new writes nothing', async () => {
    const visit = (more: Record<string, unknown>) => ({
      id: 'v1', customerId: 'c1', plannedDate: '2026-12-30', sequence: 1, status: 'IN_PROGRESS', outcome: null, notes: 'web', missedReason: null, checkInAt: '2026-12-30T05:00:00.000Z',
      checkInLat: null, checkInLng: null, completedAt: null, userId: 'someone-else', version: 5, ...more,
    });
    const exact = visit({ checkInLat: 19.98765, checkInLng: 73.12345, checkInDistanceM: 7420 });
    let sent: Record<string, unknown> = exact;
    const { repos, server, engine, store } = await setup({
      pull: (async (ds: string) => ({ changes: ds === 'visits' ? [{ entity: 'visit', id: 'v1', version: 5, deleted: false, record: sent }] : [], nextCursor: 'x', hasMore: false, resetRequired: false })) as never,
    });
    server.recs.set('v1', exact as never);
    await repos.applier.applyServerRecord('visit', { ...exact, notes: 'old', version: 4 });
    await engine.enqueue({ entity: 'visit', entityId: 'v1', op: 'UPDATE', payload: { notes: 'mine' }, baseVersion: 4 });
    await engine.syncNow({ force: true, pull: false });
    const c = (await store.listAll()).find((o) => o.status === 'CONFLICT')!;
    expect(c.serverRecord).toMatchObject({ checkInLat: 19.98765, version: 5 });

    sent = visit({ checkInDistanceM: 1000, checkInDistanceOver: true, checkInDistanceRounded: true, positionsHidden: true });
    await engine.syncNow({ force: true });
    const limited = (await store.get(c.operationId))!;
    expect(limited).toMatchObject({ status: 'CONFLICT', serverRecord: { checkInLat: null, checkInDistanceM: 1000, version: 5 } });

    // the same copy again and again: the conflict stays exactly as it is, and is asked once
    const update = jest.spyOn(store, 'update');
    for (let i = 0; i < 3; i++) await engine.syncNow({ force: true });
    expect(update).not.toHaveBeenCalled();
    expect(await store.get(c.operationId)).toEqual(limited);
    expect((await store.listAll()).filter((o) => o.status === 'CONFLICT')).toHaveLength(1);
    update.mockRestore();

    await engine.resolveConflict(c.operationId, 'KEEP_SERVER');
    const db = await getDb();
    const stored = JSON.stringify([await db.getAllAsync('SELECT * FROM visits'), await db.getAllAsync('SELECT * FROM outbox')]);
    for (const gone of ['19.98765', '73.12345', '7420']) expect(stored).not.toContain(gone);
    expect((await repos.visits.get('v1'))!.notes).toBe('web');
    await engine.syncNow({ force: true });
    expect((await store.listAll()).filter((o) => o.status !== 'SYNCED')).toEqual([]); // no second question
  });
});
