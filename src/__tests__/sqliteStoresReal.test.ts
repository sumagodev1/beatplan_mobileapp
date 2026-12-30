/**
 * The stores that hold unsent work, on a real SQLite engine with the real migrations (the engine suites use the
 * in-memory stand-ins). What is not on the server yet is never lost, hidden, reordered or sent twice.
 */
import { getDb, wipeDatabase } from '../core/db/database';
import { SqliteCursorStore, SqliteFileRefStore, SqliteOutboxStore, SqliteSampleStore } from '../core/db/sqliteStores';
import type { LocalFileRef } from '../core/fieldwork/files';
import type { BackgroundSample } from '../core/native/types';
import type { OutboxOperation } from '../core/sync/types';
import { EMPTY_STATE } from '../core/tracking/buffer';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => {
  const mem = new Map<string, string>();
  return {
    KEYS: { dbKey: 'dbKey' },
    secure: {
      get: jest.fn(async (k: string) => mem.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => void mem.set(k, v)),
      remove: jest.fn(async (k: string) => void mem.delete(k)),
    },
  };
});

const op = (seq: number, over: Partial<OutboxOperation> = {}): OutboxOperation => ({
  operationId: `op-${seq}`, seq, entity: 'visit', entityId: `v-${seq}`, op: 'UPDATE', action: null, payload: { seq }, baseVersion: 1, dependsOn: null,
  status: 'QUEUED', attempts: 0, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: null, nextAttemptAt: 0, serverRecord: null, resolution: null,
  clientTime: '2026-12-23T09:00:00.000Z', createdAt: seq, updatedAt: seq, localChange: null, ...over,
});
const ids = (l: readonly { operationId: string }[]) => l.map((o) => o.operationId);

beforeEach(() => wipeDatabase());

describe('outbox (real SQLite)', () => {
  const box = new SqliteOutboxStore(getDb);

  it('an operation comes back exactly as it was stored, also after a refusal with details', async () => {
    const full = op(1, {
      action: 'complete', dependsOn: 'op-0', payload: { customData: { note: "O'Neil — दुकान बंद" }, n: 0, off: false, none: null },
      serverRecord: { id: 'v-1', version: 4 }, resolution: 'SERVER_WON', localChange: { status: 'DONE', completedAt: '2026-12-23T09:00:00.000Z', _followUpRequested: null },
    });
    await box.insert(full);
    expect(await box.get('op-1')).toEqual(full);
    const patch = { status: 'FAILED' as const, attempts: 2, lastErrorCode: 'FORBIDDEN', lastErrorMessage: 'No', lastErrorDetails: { permission: 'visit.execute' }, nextAttemptAt: 99 };
    await box.update('op-1', patch);
    expect(await box.get('op-1')).toEqual({ ...full, ...patch });
    await box.update('op-1', { lastErrorCode: null, lastErrorDetails: null });
    expect(await box.get('op-1')).toMatchObject({ lastErrorCode: null, lastErrorDetails: null, payload: full.payload });
    expect(await box.get('missing')).toBeNull();
  });

  it('the same operation id cannot be stored twice', async () => {
    await box.insert(op(1));
    await expect(box.insert(op(2, { operationId: 'op-1' }))).rejects.toThrow();
    expect(await box.listAll()).toHaveLength(1);
  });

  it('damaged error details never make the outbox unreadable', async () => {
    await box.insert(op(1));
    await (await getDb()).runAsync("UPDATE outbox SET last_error_details = '{broken' WHERE operation_id = 'op-1'");
    expect(await box.listAll()).toMatchObject([{ operationId: 'op-1', lastErrorDetails: null }]);
  });

  it('queued work is read in the order it was made; the next number follows the highest', async () => {
    expect(await box.nextSeq()).toBe(1);
    for (const n of [3, 1, 2]) await box.insert(op(n));
    await box.insert(op(4, { status: 'FAILED' }));
    expect(ids(await box.listQueued())).toEqual(['op-1', 'op-2', 'op-3']);
    expect(await box.nextSeq()).toBe(5);
  });

  it('after the app was killed while sending, that operation waits again; nothing else changes', async () => {
    await box.insert(op(1, { status: 'SYNCING' }));
    await box.insert(op(2, { status: 'CONFLICT' }));
    await box.insert(op(3, { status: 'SYNCED' }));
    expect(await box.resetInFlight()).toBe(1);
    expect((await box.listAll()).map((o) => o.status)).toEqual(['SYNCED', 'CONFLICT', 'QUEUED']);
  });

  it('what waits for one record: every state except synced', async () => {
    const states = ['QUEUED', 'SYNCING', 'FAILED', 'CONFLICT', 'SYNCED'] as const;
    for (const [i, status] of states.entries()) await box.insert(op(i + 1, { entityId: 'v-1', status }));
    await box.insert(op(9, { entityId: 'v-2' }));
    expect((await box.listUnsyncedFor('v-1')).map((o) => o.status)).toEqual(['QUEUED', 'SYNCING', 'FAILED', 'CONFLICT']);
  });

  it('H7: 501 waiting operations are all listed, even behind newer synced ones; only synced history is cut', async () => {
    const db = await getDb();
    await db.withTransactionAsync(async () => {
      for (let i = 1; i <= 501; i++) await box.insert(op(i));
      for (let i = 502; i <= 1003; i++) await box.insert(op(i, { status: 'SYNCED' }));
    });
    const all = await box.listAll();
    expect(all.filter((o) => o.status === 'QUEUED')).toHaveLength(501);
    expect(all.filter((o) => o.status === 'SYNCED')).toHaveLength(500);
    expect(all[0]!.operationId).toBe('op-1003');
  });

  it('H7: pruning takes only old synced operations nobody waits for, beyond the newest kept', async () => {
    await box.insert(op(1, { status: 'SYNCED' })); // a waiting operation depends on it
    await box.insert(op(2, { status: 'SYNCED' }));
    await box.insert(op(3, { status: 'FAILED' }));
    await box.insert(op(4, { dependsOn: 'op-1' }));
    await box.insert(op(5, { status: 'SYNCED', updatedAt: 1000 })); // recent
    await box.insert(op(6, { status: 'SYNCED' })); // the newest one is kept
    expect(await box.pruneSynced(100, 1)).toBe(1);
    expect(ids(await box.listAll()).sort()).toEqual(['op-1', 'op-3', 'op-4', 'op-5', 'op-6']);
  });

  it('M2: a new id moves the operation and everything that waits for it together', async () => {
    await box.insert(op(1));
    await box.insert(op(2, { dependsOn: 'op-1' }));
    await box.insert(op(3, { dependsOn: 'op-2' }));
    await box.rekey('op-1', 'new-1');
    expect(await box.get('op-1')).toBeNull();
    expect(await box.get('new-1')).toMatchObject({ entityId: 'v-1', payload: { seq: 1 } });
    expect((await box.get('op-2'))!.dependsOn).toBe('new-1');
    expect((await box.get('op-3'))!.dependsOn).toBe('op-2');
  });
});

describe('pull cursors (real SQLite)', () => {
  it('one per dataset, replaced and cleared', async () => {
    const c = new SqliteCursorStore(getDb);
    expect(await c.get('visits')).toBeNull();
    await c.set('visits', 'a');
    await c.set('visits', 'b');
    await c.set('attendance', 'z');
    expect([await c.get('visits'), await c.get('attendance')]).toEqual(['b', 'z']);
    await c.set('visits', null);
    expect([await c.get('visits'), await c.get('attendance')]).toEqual([null, 'z']);
  });
});

describe('files waiting for upload (real SQLite)', () => {
  const store = new SqliteFileRefStore(getDb);
  const file = (id: string, over: Partial<LocalFileRef> = {}): LocalFileRef => ({
    id, purpose: 'VISIT_PHOTO', parentType: 'visit', parentId: 'v-1', ownerEntityId: null, localUri: `evidence/${id}.jpg`, mime: 'image/jpeg', sizeBytes: 5, sha256: 'x',
    fileName: null, capturedAt: '2026-12-23T09:00:00.000Z', lat: 0, lng: 73.1, status: 'PENDING_UPLOAD', attempts: 0, lastError: null, nextAttemptAt: 0, serverStatus: null,
    unconfirmedTries: 0, createdAt: 1, updatedAt: 1, ...over,
  });

  it('stored, changed, listed oldest first and removed; an upload cut off by a kill waits again', async () => {
    await store.insert(file('b', { createdAt: 2, status: 'UPLOADING' }));
    await store.insert(file('a'));
    expect(await store.get('a')).toEqual(file('a'));
    expect(await store.resetInFlight()).toBe(1);
    expect((await store.listAll()).map((f) => [f.id, f.status, f.attempts])).toEqual([['a', 'PENDING_UPLOAD', 0], ['b', 'PENDING_UPLOAD', 1]]); // one attempt more: a new presign key
    await store.update('a', { status: 'FAILED', lastError: 'QUOTA_EXCEEDED', attempts: 3 });
    expect(await store.get('a')).toEqual(file('a', { status: 'FAILED', lastError: 'QUOTA_EXCEEDED', attempts: 3 }));
    await store.remove('a');
    expect(await store.get('a')).toBeNull();
    expect(await store.listAll()).toHaveLength(1);
  });

  it('several of the same millisecond: in the order they were made, also after a change to the first', async () => {
    // an index that would let SQLite hand them out by id: the order must come from the query, not from chance
    await (await getDb()).execAsync('CREATE INDEX test_files_time ON files(created_at, id)');
    for (const id of ['z', 'm', 'a']) await store.insert(file(id));
    await store.update('z', { attempts: 1 });
    expect((await store.listAll()).map((f) => f.id)).toEqual(['z', 'm', 'a']);
  });
});

describe('location samples (real SQLite)', () => {
  const store = new SqliteSampleStore(getDb);
  const s = (i: number): BackgroundSample => ({ t: new Date(Date.UTC(2026, 11, 23, 9, 0, i)).toISOString(), lat: 19, lng: 73, acc: 5, speed: null, heading: null, isMock: i === 0, battery: 0.8, provider: 'mock' });
  const unsent = async () => (await store.oldest(100)).map((x) => x.t);

  it('sent samples are never offered again, stay for the own map, and go only when old', async () => {
    await store.append([0, 1, 2].map(s));
    const [first, second] = await store.oldest(2);
    expect(first).toMatchObject({ ...s(0), sentAt: null });
    await store.markSent([first!.id, second!.id], 1000);
    expect(await store.count()).toBe(1);
    expect(await unsent()).toEqual([s(2).t]);
    expect(await store.since(s(0).t, 10)).toHaveLength(3);
    expect(await store.pruneSent(1000)).toBe(0);
    expect(await store.pruneSent(1001)).toBe(2);
    expect(await unsent()).toEqual([s(2).t]);
  });

  it('code review H1 #6: held day ranges (closed and open-ended) keep their points out of count / oldest', async () => {
    await store.append([0, 1, 2, 3, 4, 5].map(s));
    const held = [{ from: s(1).t, until: s(2).t }, { from: s(4).t, until: null }];
    expect(await store.count(held)).toBe(3);
    expect((await store.oldest(10, held)).map((x) => x.t)).toEqual([s(0).t, s(2).t, s(3).t]);
    expect(await store.count([])).toBe(6);
    expect(await store.count()).toBe(6);
  });

  it('over the cap: the oldest unsent go first, never those of the batch on its way nor sent ones', async () => {
    await store.append([0, 1, 2, 3, 4].map(s));
    const [a, b] = await store.oldest(2);
    await store.markSent([a!.id], 1000);
    expect(await store.dropOldest(2, [b!.id])).toBe(2);
    expect(await unsent()).toEqual([s(1).t, s(4).t]);
    expect(await store.since(s(0).t, 10)).toHaveLength(3);
    expect(await store.dropOldest(1, [])).toBe(1);
    expect(await unsent()).toEqual([s(4).t]);
  });

  it('a batch of more than 400 is read, marked and removed whole; its state survives, damaged state starts clean', async () => {
    await store.append(Array.from({ length: 450 }, (_, i) => s(i)));
    const all = (await store.oldest(500)).map((x) => x.id);
    expect((await store.byIds(all)).map((x) => x.id)).toEqual(all);
    expect(await store.byIds([])).toEqual([]);
    await store.markSent(all.slice(0, 420), 1);
    expect(await store.count()).toBe(30);
    await store.remove(all.slice(10));
    expect(await store.byIds(all)).toHaveLength(10);
    expect(await store.getState()).toEqual(EMPTY_STATE);
    const st = { ...EMPTY_STATE, inFlight: { batchId: 'b-1', ids: [1, 2], dropped: 3 }, droppedTotal: 4 };
    await store.setState(st);
    expect(await new SqliteSampleStore(getDb).getState()).toEqual(st);
    await (await getDb()).runAsync("UPDATE session_vault SET value = '{' WHERE key = 'gps.buffer'");
    expect(await store.getState()).toEqual(EMPTY_STATE);
  });
});

describe('Phase 11 (gaps of 47f1fda, 3): off-duty points go in one statement (real SQLite)', () => {
  const store = new SqliteSampleStore(getDb);
  const s = (i: number): BackgroundSample => ({ t: new Date(Date.UTC(2026, 11, 23, 10, 0, i)).toISOString(), lat: 19, lng: 73, acc: 5, speed: null, heading: null, isMock: false, battery: null, provider: 'mock' });
  it('removeInRanges deletes unsent points in the ranges (time, and after an id), never sent ones; newestId never goes back', async () => {
    await (await getDb()).runAsync('DELETE FROM gps_samples', []);
    await store.append([0, 1, 2, 3, 4, 5].map(s));
    const all = await store.oldest(100);
    await store.markSent([all[4]!.id], Date.now());
    const newest = await store.newestId();
    expect(newest).toBe(all[5]!.id);
    // from second 2: but only ids after the 3rd point (a clock set back: the time alone would take point 2)
    const n = await store.removeInRanges([{ from: s(2).t, until: null, afterId: all[2]!.id }]);
    expect(n).toBe(2); // points 3 and 5 (4 is sent)
    expect((await store.oldest(100)).map((x) => x.t)).toEqual([0, 1, 2].map((i) => s(i).t));
    expect(await store.removeInRanges([{ from: s(0).t, until: s(1).t }])).toBe(1);
    expect(await store.removeInRanges([])).toBe(0);
    // round 10: the ids of the batch under way are never deleted
    const left = await store.oldest(100);
    expect(await store.removeInRanges([{ from: s(0).t, until: null }], [left[0]!.id])).toBe(left.length - 1);
    expect((await store.oldest(100)).map((x) => x.id)).toEqual([left[0]!.id]);
    // the newest id stays the newest ever stored (AUTOINCREMENT), also after its point was deleted
    expect(await store.newestId()).toBe(newest);
    await store.append([s(9)]);
    expect((await store.oldest(100)).at(-1)!.id).toBeGreaterThan(newest!);
  });
});
