/**
 * Sim run 2 part 2: one contract for both outboxes — the memory store (tests, web preview) and the SQLite store the phone
 * uses — so a test that passes on the memory store means the same on the phone: order of every list, queue places,
 * unique ids and places, history cap, prune, rekey, reorder, crash recovery; then the same random sequence of calls on
 * both must give the same answers.
 */
import { MemoryOutboxStore } from '../core/sync/memoryStores';
import { SqliteOutboxStore } from '../core/db/sqliteStores';
import { MIGRATIONS } from '../core/db/database';
import { SYNCED_HISTORY, type OutboxOperation, type OutboxStore, type SyncStatus } from '../core/sync/types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(5)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

let dbs = 0;
async function sqliteStore(): Promise<OutboxStore> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const SQLite = require('expo-sqlite') as typeof import('expo-sqlite');
  const db = await SQLite.openDatabaseAsync(`contract-${++dbs}`);
  for (const sql of MIGRATIONS) await db.execAsync(sql);
  return new SqliteOutboxStore(async () => db);
}
const kinds: [string, () => Promise<OutboxStore>][] = [
  ['memory', async () => new MemoryOutboxStore()],
  ['sqlite', sqliteStore],
];

const op = (id: string, seq: number, more: Partial<OutboxOperation> = {}): OutboxOperation => ({
  operationId: id, seq, entity: 'customer', entityId: 'c1', op: 'UPDATE', action: null, payload: { phone: id }, baseVersion: 1, dependsOn: null,
  status: 'QUEUED', attempts: 0, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, nextAttemptAt: 0, serverRecord: null,
  resolution: null, clientTime: '2026-12-23T10:00:00.000Z', createdAt: seq, updatedAt: seq, localChange: null, ...more,
});
const ids = (l: OutboxOperation[]) => l.map((o) => o.operationId);

describe.each(kinds)('outbox contract: %s store', (_name, make) => {
  it('lists newest first (listAll), oldest first (listQueued, listUnsyncedFor)', async () => {
    const s = await make();
    await s.insert(op('b', 2));
    await s.insert(op('a', 1));
    await s.insert(op('c', 3, { status: 'SYNCED' }));
    await s.insert(op('d', 4, { entityId: 'c2' }));
    expect(ids(await s.listAll())).toEqual(['d', 'c', 'b', 'a']);
    expect(ids(await s.listQueued())).toEqual(['a', 'b', 'd']);
    expect(ids(await s.listUnsyncedFor!('c1'))).toEqual(['a', 'b']);
  });

  it('the next queue place is one after the highest (also after the highest was removed)', async () => {
    const s = await make();
    expect(await s.nextSeq()).toBe(1);
    await s.insert(op('a', 1));
    await s.insert(op('b', 7));
    expect(await s.nextSeq()).toBe(8);
    await s.remove('b');
    expect(await s.nextSeq()).toBe(2);
  });

  it('operation ids and queue places are unique', async () => {
    const s = await make();
    await s.insert(op('a', 1));
    await expect(s.insert(op('a', 2))).rejects.toThrow(/UNIQUE/);
    await expect(s.insert(op('b', 1))).rejects.toThrow(/UNIQUE/);
    await s.insert(op('b', 2));
    await expect(s.rekey('a', 'b')).rejects.toThrow(/UNIQUE/);
    await expect(s.update('b', { seq: 1 })).rejects.toThrow(/UNIQUE/);
  });

  it('keeps every field as written (payload, details, server copy, local change) and copies on read', async () => {
    const s = await make();
    const o = op('a', 1, { payload: { data: { x: 1 } }, lastErrorDetails: { issues: [{ code: 'X' }] }, serverRecord: { id: 'c1', version: 3 }, localChange: { phone: '1' }, dependsOn: 'z', resolution: 'SUPERSEDED', action: 'check_in' });
    await s.insert(o);
    const got = (await s.get('a'))!;
    expect(got).toEqual(o);
    (got.payload as { data: { x: number } }).data.x = 9;
    expect((await s.get('a'))!.payload).toEqual({ data: { x: 1 } });
    await s.update('a', { operationId: 'zzz', status: 'FAILED', lastErrorCode: 'E' } as never);
    expect(await s.get('a')).toMatchObject({ operationId: 'a', status: 'FAILED', lastErrorCode: 'E' });
    expect(await s.get('missing')).toBeNull();
  });

  it('rekey keeps the place and moves what waited on it; reorder swaps places', async () => {
    const s = await make();
    await s.insert(op('a', 1));
    await s.insert(op('b', 2, { dependsOn: 'a' }));
    await s.rekey('a', 'a2');
    expect(await s.get('a')).toBeNull();
    expect(await s.get('a2')).toMatchObject({ seq: 1 });
    expect((await s.get('b'))!.dependsOn).toBe('a2');
    await s.reorder!(new Map([['a2', 2], ['b', 1]]));
    expect(ids(await s.listQueued())).toEqual(['b', 'a2']);
  });

  it('crash recovery: SYNCING goes back to QUEUED', async () => {
    const s = await make();
    await s.insert(op('a', 1, { status: 'SYNCING' }));
    await s.insert(op('b', 2, { status: 'SYNCING' }));
    await s.insert(op('c', 3, { status: 'CONFLICT' }));
    expect(await s.resetInFlight()).toBe(2);
    expect(ids(await s.listQueued())).toEqual(['a', 'b']);
  });

  it('history: every unsynced op is listed, SYNCED ones only up to the cap; prune never drops what is still needed', async () => {
    const s = await make();
    for (let i = 1; i <= SYNCED_HISTORY + 5; i++) await s.insert(op(`s${i}`, i, { status: 'SYNCED', updatedAt: 1 }));
    await s.insert(op('q', SYNCED_HISTORY + 6, { dependsOn: 's1' }));
    const all = await s.listAll();
    expect(all).toHaveLength(SYNCED_HISTORY + 1);
    expect(ids(all).slice(0, 2)).toEqual(['q', `s${SYNCED_HISTORY + 5}`]);
    expect(ids(all)).not.toContain('s2');
    expect(await s.pruneSynced!(2, 3)).toBe(SYNCED_HISTORY + 5 - 3 - 1);
    expect(ids(await s.listAll())).toEqual(['q', `s${SYNCED_HISTORY + 5}`, `s${SYNCED_HISTORY + 4}`, `s${SYNCED_HISTORY + 3}`, 's1']);
  });
});

describe('outbox contract: the same random calls give the same answers on both stores', () => {
  const statuses: SyncStatus[] = ['QUEUED', 'SYNCING', 'SYNCED', 'FAILED', 'CONFLICT', 'BLOCKED_BY_POLICY'];
  it.each(Array.from({ length: 20 }, (_, i) => i + 1))('seed %i', async (seed) => {
    let x = seed * 9301 + 49297;
    const rnd = (n: number) => ((x = (x * 9301 + 49297) % 233280), Math.floor((x / 233280) * n));
    const stores = [new MemoryOutboxStore() as OutboxStore, await sqliteStore()];
    let made = 0;
    const outcome = async (fn: (s: OutboxStore) => Promise<unknown>) => {
      const res = [];
      for (const s of stores) {
        try {
          res.push(JSON.stringify(await fn(s)));
        } catch (e) {
          res.push(`throws ${/UNIQUE/.test(String(e))}`);
        }
      }
      expect(res[1]).toEqual(res[0]);
    };
    for (let step = 0; step < 60; step++) {
      const live = ids(await stores[0]!.listAll());
      const pick = () => (live.length ? live[rnd(live.length)]! : 'none');
      const k = rnd(8);
      switch (k) {
        case 0:
        case 1: {
          const seq = rnd(3) ? await stores[0]!.nextSeq() : rnd(10) + 1;
          const o = op(rnd(5) ? `o${++made}` : pick(), seq, { updatedAt: rnd(100), entityId: `c${rnd(3)}`, status: statuses[rnd(statuses.length)]!, dependsOn: rnd(3) ? null : pick() });
          await outcome((s) => s.insert(o));
          break;
        }
        case 2: { const id = pick(); const patch = { status: statuses[rnd(statuses.length)]!, attempts: rnd(4) }; await outcome((s) => s.update(id, patch)); break; }
        case 3: { const id = pick(); await outcome((s) => s.remove(id)); break; }
        case 4: { const a = pick(); const b = rnd(2) ? `k${++made}` : pick(); await outcome((s) => s.rekey(a, b)); break; }
        case 5: await outcome((s) => s.resetInFlight()); break;
        case 6: { const a = pick(); const b = pick(); await outcome(async (s) => { const [pa, pb] = [await s.get(a), await s.get(b)]; if (pa && pb && a !== b) await s.reorder!(new Map([[a, pb.seq], [b, pa.seq]])); }); break; }
        default: { const [before, keep] = [rnd(100), rnd(4)]; await outcome((s) => s.pruneSynced!(before, keep)); }
      }
      await outcome((s) => s.listAll());
      await outcome((s) => s.listQueued());
      const entity = `c${rnd(3)}`;
      await outcome((s) => s.listUnsyncedFor!(entity));
      await outcome((s) => s.nextSeq());
    }
  });
});
