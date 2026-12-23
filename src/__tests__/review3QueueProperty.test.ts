/**
 * Code review 3, property-style: random offline edits of a few records (some waiting on another record's change),
 * changes by someone else on the server, lost answers, conflicts answered Keep mine or Discard, and app kills (in the
 * middle of an answer, during a send) — on the real outbox store. For every seed:
 *  - the server receives each record's edits in the order the person made them (never one overtaking another);
 *  - once the connection is good and every conflict is answered, nothing stays in the queue: no operation is left that
 *    can never be sent.
 */
import { getDb, wipeDatabase } from '../core/db/database';
import { SqliteCursorStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import { createRepositories } from '../core/db/repositories';
import { SyncEngine, TransportError } from '../core/sync/syncEngine';
import type { OutboxOperation, SyncTransport } from '../core/sync/types';
import { FakeServer } from '../testing/fakeSyncServer';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(4)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));
jest.setTimeout(120_000);

/** Small seeded generator (mulberry32): a failing seed can be run again. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

const RECORDS = ['c1', 'c2', 'c3'];

async function run(seed: number) {
  const r = rng(seed);
  await wipeDatabase();
  const db = await getDb();
  const repos = createRepositories(getDb);
  const real = new SqliteOutboxStore(getDb);
  let killNextInsert = false;
  const store = Object.assign(Object.create(Object.getPrototypeOf(real)) as SqliteOutboxStore, real, {
    insert: async (op: OutboxOperation) => {
      if (killNextInsert) {
        killNextInsert = false;
        throw new Error('app killed');
      }
      return real.insert(op);
    },
  });
  const server = new FakeServer();
  let mode: 'ok' | 'down' | 'lostAnswer' = 'ok';
  const transport: SyncTransport = {
    push: async (ops) => {
      if (mode === 'down') throw new TransportError('NETWORK_ERROR', 'offline', true);
      const res = server.push(ops);
      if (mode === 'lostAnswer') throw new TransportError('NETWORK_ERROR', 'answer lost', true); // the server took them
      return res;
    },
    pull: async () => ({ changes: [], nextCursor: 'x', hasMore: false, resetRequired: false }),
  };
  let ids = 0;
  const engine = new SyncEngine({
    store, transport, cursors: new SqliteCursorStore(getDb), applier: repos.applier, uuid: () => `s${seed}-${++ids}`, jitter: () => 0,
    transaction: async <T,>(fn: () => Promise<T>) => {
      let out: T | undefined;
      await db.withTransactionAsync(async () => {
        out = await fn();
      });
      return out as T;
    },
  });
  for (const id of RECORDS) {
    server.recs.set(id, { id, name: id, phone: '0', version: 1 });
    await repos.applier.applyServerRecord('customer', { id, name: id, phone: '0', version: 1 });
  }
  // the person's edits: per record numbered 1, 2, 3 … in the order they were made
  const made: Record<string, number> = Object.fromEntries(RECORDS.map((id) => [id, 0]));
  const version: Record<string, number> = Object.fromEntries(RECORDS.map((id) => [id, 1]));

  for (let step = 0; step < 40; step++) {
    const roll = r.next();
    if (roll < 0.35) {
      const id = r.pick(RECORDS);
      const n = ++made[id]!;
      // sometimes the edit waits on another record's newest unsent change (a chained record)
      let dependsOn: string | null = null;
      if (r.next() < 0.3) {
        const other = (await engine.unsyncedOpsFor(r.pick(RECORDS.filter((x) => x !== id)))).at(-1);
        dependsOn = other?.operationId ?? null;
      }
      await engine.enqueue({ entity: 'customer', entityId: id, op: 'UPDATE', payload: { phone: `${id}#${n}` }, baseVersion: version[id]!, dependsOn });
    } else if (roll < 0.45) {
      server.touch(r.pick(RECORDS), { name: `web ${step}` }); // someone else changes it: the next send conflicts
    } else if (roll < 0.7) {
      mode = r.next() < 0.2 ? 'down' : r.next() < 0.15 ? 'lostAnswer' : 'ok';
      await engine.syncNow({ force: true, pull: false });
      mode = 'ok';
    } else if (roll < 0.88) {
      const conflicts = (await store.listAll()).filter((o) => o.status === 'CONFLICT');
      if (conflicts.length) {
        const c = r.pick(conflicts);
        killNextInsert = r.next() < 0.15; // the app is killed in the middle of the answer
        await engine.resolveConflict(c.operationId, r.next() < 0.6 ? 'KEEP_MINE' : 'KEEP_SERVER').catch(() => null);
        killNextInsert = false;
      }
    } else {
      // the app is killed during a send: what was in flight goes back to the queue at the next start
      const queued = (await store.listAll()).filter((o) => o.status === 'QUEUED');
      if (queued.length) await store.update(r.pick(queued).operationId, { status: 'SYNCING' });
      await engine.recoverAfterRestart();
    }
    for (const id of RECORDS) version[id] = (await repos.customers.get(id))?.version ?? version[id]!;
  }

  // good connection from here; every conflict answered "Keep mine"
  await engine.recoverAfterRestart();
  for (let i = 0; i < 30; i++) {
    await engine.syncNow({ force: true, pull: false });
    const conflicts = (await store.listAll()).filter((o) => o.status === 'CONFLICT');
    for (const c of conflicts) await engine.resolveConflict(c.operationId, 'KEEP_MINE');
    if (!(await store.listAll()).some((o) => o.status !== 'SYNCED')) break;
  }
  const left = (await store.listAll()).filter((o) => o.status !== 'SYNCED');
  // per record, the edits that reached the server, in arrival order
  const arrived: Record<string, number[]> = Object.fromEntries(RECORDS.map((id) => [id, []]));
  for (const line of server.log) {
    const m = /^(c\d):.*#(\d+)/.exec(line);
    if (m) arrived[m[1]!]!.push(Number(m[2]));
  }
  return { left, arrived, made };
}

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);

test.each(SEEDS)('seed %i: nothing is left that can never be sent, and no edit overtakes an earlier one of its record', async (seed) => {
  const { left, arrived, made } = await run(seed);
  expect(left.map((o) => `${o.entityId}:${o.status}:${String(o.payload.phone)}:${o.lastErrorCode ?? ''}`)).toEqual([]);
  for (const id of RECORDS) {
    const seq = arrived[id]!;
    expect(seq).toEqual([...seq].sort((a, b) => a - b)); // in the order made
    expect(new Set(seq).size).toBe(seq.length); // each edit once
    expect(seq.every((n) => n >= 1 && n <= made[id]!)).toBe(true);
  }
});
