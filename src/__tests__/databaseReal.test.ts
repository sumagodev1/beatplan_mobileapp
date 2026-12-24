/**
 * The real migrations, wipe and transaction queue on a real SQLite engine (node:sqlite stand-in for expo-sqlite).
 * Review H1 (wipe covers every table) and H6 (overlapping write transactions).
 */
import * as SQLite from 'expo-sqlite';
import { getDb, transactionActive, userTables, wipeDatabase } from '../core/db/database';
import { DROPPED_OWN_PLAN } from '../core/ownPlan';
import { MemorySampleStore } from '../core/tracking/buffer';
import { SqliteOutboxStore, SqliteSampleStore } from '../core/db/sqliteStores';
import { createRepositories } from '../core/db/repositories';
import type { BackgroundSample } from '../core/native/types';
import type { FakeSQLiteDatabase, NodeSqliteModule } from '../testing/nodeSqlite';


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

const fake = SQLite as unknown as NodeSqliteModule;
const sample = (i: number): BackgroundSample => ({ t: new Date(Date.UTC(2026, 11, 23, 9, 0, i)).toISOString(), lat: 19 + i / 1e4, lng: 73, acc: 5, speed: null, heading: null, isMock: false, battery: 0.8, provider: 'mock' });
const count = async (table: string) => ((await (await getDb()).getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))?.n ?? -1);

async function visitSave(id: string, fail = false) {
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync('INSERT INTO visits (id, customer_id, planned_date, status, updated_at) VALUES (?, ?, ?, ?, ?)', [id, 'c-1', '2026-12-23', 'PLANNED', 1]);
    for (let i = 0; i < 5; i++) await db.getFirstAsync('SELECT 1');
    if (fail) throw new Error('boom');
    await db.runAsync(
      "INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at) VALUES (?, ?, 'visit', ?, 'CREATE', '{}', 'QUEUED', 'x', 1, 1)",
      [`op-${id}`, Math.floor(Math.random() * 1e9), id],
    );
  });
}

describe('database (real SQLite)', () => {
  it('H1: the wipe empties every table the migrations created — gps_samples included', async () => {
    const db = await getDb();
    const tables = await userTables(db);
    expect(tables).toEqual(expect.arrayContaining(['gps_samples', 'outbox', 'files', 'field_records', 'session_vault', 'visits', 'customers', 'op_log']));
    await new SqliteSampleStore(getDb).append([sample(1), sample(2)]);
    await visitSave('v-wipe');
    await db.runAsync("INSERT INTO session_vault (key, value) VALUES ('k', 'v')");
    await db.runAsync("INSERT INTO files (id, purpose, local_uri, mime, size_bytes, sha256, status, created_at, updated_at) VALUES ('f1', 'VISIT_PHOTO', 'evidence/f1.jpg', 'image/jpeg', 1, 'x', 'PENDING', 1, 1)");
    expect(await count('gps_samples')).toBe(2);
    await wipeDatabase();
    for (const t of tables) expect([t, await count(t)]).toEqual([t, 0]);
  });

  it('review 2 no. 18: more samples than the limit — the newest are read, oldest first', async () => {
    await wipeDatabase();
    const all = Array.from({ length: 6 }, (_, i) => sample(i));
    for (const store of [new SqliteSampleStore(getDb), new MemorySampleStore()]) {
      await store.append(all);
      expect((await store.since(sample(1).t, 3)).map((s) => s.t)).toEqual([3, 4, 5].map((i) => sample(i).t));
      expect((await store.since(sample(4).t, 3)).map((s) => s.t)).toEqual([4, 5].map((i) => sample(i).t));
    }
  });

  it('§11.9.6: a tombstone of my unpublished day plan leaves a note; any other plan just goes', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const plan = (id: string, over = {}) => ({ entity: 'plan', id, version: 1, deleted: false, record: { id, kind: 'DAY', periodStart: '2026-12-23', periodEnd: '2026-12-23', statusCategory: 'OPEN', ownPlan: true, version: 1, items: [], ...over } });
    await repos.applier.applyChanges('plans', [plan('own'), plan('mgr', { ownPlan: false }), plan('live', { publishedAt: '2026-12-22T05:00:00Z' })]);
    await repos.applier.applyChanges('plans', ['own', 'mgr', 'live', 'unknown'].map((id) => ({ entity: 'plan', id, version: 2, deleted: true })));
    expect(await count('plans')).toBe(0);
    expect(await repos.fieldRecords.list(DROPPED_OWN_PLAN)).toMatchObject([{ id: 'own', record: { date: '2026-12-23', at: expect.any(Number) } }]);
  });

  it('§11.9.7: the tombstone says why; also for a published plan, and for one this phone never had', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const why = { status: 'CANCELLED', reason: 'WEEK_PLAN_COVERS', kind: 'DAY', date: '2026-12-24', weekPlanId: 'w1' };
    const record = { id: 'own', kind: 'DAY', periodStart: '2026-12-24', periodEnd: '2026-12-24', statusCategory: 'OPEN', ownPlan: true, version: 1, items: [] };
    await repos.applier.applyChanges('plans', [{ entity: 'plan', id: 'own', version: 1, deleted: false, record }]);
    await repos.applier.applyChanges('plans', ['own', 'new'].map((id) => ({ entity: 'plan', id, version: 2, deleted: true, cancellation: why })));
    const notes = await repos.fieldRecords.list(DROPPED_OWN_PLAN);
    expect(notes.map((n) => n.id).sort()).toEqual(['new', 'own']);
    expect(notes[0]!.record).toMatchObject({ date: '2026-12-24', status: 'CANCELLED', reason: 'WEEK_PLAN_COVERS', weekPlanId: 'w1' });
  });

  it('§11.9.7: the search for an own plan finds active customers assigned to me or on my beat, not the team\'s', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const shop = (id: string, over: object) => ({ entity: 'customer', id, version: 1, deleted: false, record: { id, name: `Shop ${id}`, version: 1, active: true, ...over } });
    await repos.applier.applyChanges('customers', [shop('mine', { assignedUserId: 'u-1' }), shop('team', { assignedUserId: 'u-9' }), shop('beat', { assignedUserId: 'u-9' }), shop('closed', { assignedUserId: 'u-1', active: false })]);
    expect((await repos.customers.search('shop')).length).toBe(4);
    const own = async (beatIds: string[]) => (await repos.customers.search('shop', 5, [], { userId: 'u-1', beatIds })).map((c) => c.id);
    expect(await own(['beat'])).toEqual(['beat', 'mine']);
    expect(await own([])).toEqual(['mine']);
    expect((await repos.customers.search('shop', 5, ['mine'], { userId: 'u-1', beatIds: ['beat'] })).map((c) => c.id)).toEqual(['beat']);
  });

  it('H6: a GPS append overlapping a visit save — both commit, nothing half-written', async () => {
    await wipeDatabase();
    const store = new SqliteSampleStore(getDb);
    await Promise.all([visitSave('v-1'), store.append(Array.from({ length: 30 }, (_, i) => sample(i))), visitSave('v-2'), store.append([sample(99)])]);
    expect(await count('visits')).toBe(2);
    expect(await count('outbox')).toBe(2);
    expect(await count('gps_samples')).toBe(31);
    expect(transactionActive()).toBe(false);
  });

  it('H6: a failing transaction rolls back only its own writes, the overlapping one is kept', async () => {
    await wipeDatabase();
    const store = new SqliteSampleStore(getDb);
    const results = await Promise.allSettled([visitSave('v-bad', true), store.append([sample(1), sample(2), sample(3)]), visitSave('v-ok')]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    const db = await getDb();
    expect(await db.getAllAsync<{ id: string }>('SELECT id FROM visits ORDER BY id')).toEqual([{ id: 'v-ok' }]);
    expect(await count('gps_samples')).toBe(3);
    expect(await count('outbox')).toBe(1);
  });

  it('H6: the queue runs transactions one at a time (BEGIN … COMMIT never interleave)', async () => {
    await wipeDatabase();
    const db = (await getDb()) as unknown as FakeSQLiteDatabase;
    db.log.length = 0;
    await Promise.all([visitSave('a'), new SqliteSampleStore(getDb).append([sample(5)]), visitSave('b')]);
    const tx = db.log.filter((l) => l === 'BEGIN' || l === 'COMMIT' || l === 'ROLLBACK');
    expect(tx).toEqual(['BEGIN', 'COMMIT', 'BEGIN', 'COMMIT', 'BEGIN', 'COMMIT']);
  });

  it('H6 (why): without the queue the same overlap breaks — proves the stand-in reproduces the bug', async () => {
    const raw = await fake.openDatabaseAsync('raw-check.db');
    await raw.execAsync('CREATE TABLE t (v INTEGER)');
    const write = (v: number) =>
      raw.withTransactionAsync(async () => {
        await raw.runAsync('INSERT INTO t (v) VALUES (?)', [v]);
        await raw.getFirstAsync('SELECT 1');
        await raw.runAsync('INSERT INTO t (v) VALUES (?)', [v]);
      });
    const r = await Promise.allSettled([write(1), write(2)]);
    expect(r.some((x) => x.status === 'rejected')).toBe(true);
  });

  it('outbox store works on the real schema (smoke)', async () => {
    await wipeDatabase();
    const outbox = new SqliteOutboxStore(getDb);
    expect(await outbox.nextSeq()).toBe(1);
  });
});

describe('outbox beyond 500 rows (review H7)', () => {
  const insert = async (id: string, seq: number, status: string, updatedAt: number, dependsOn: string | null = null) =>
    (await getDb()).runAsync(
      "INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, depends_on, client_time, created_at, updated_at) VALUES (?, ?, 'visit', ?, 'UPDATE', '{}', ?, ?, 'x', 1, ?)",
      [id, seq, `v-${seq}`, status, dependsOn, updatedAt],
    );

  it('an old FAILED / CONFLICT op stays listed behind 700 newer SYNCED ones; history is capped at 500', async () => {
    await wipeDatabase();
    await insert('old-failed', 1, 'FAILED', 1);
    await insert('old-conflict', 2, 'CONFLICT', 1);
    for (let i = 0; i < 700; i++) await insert(`s-${i}`, 10 + i, 'SYNCED', 2);
    const all = await new SqliteOutboxStore(getDb).listAll();
    expect(all.map((o) => o.operationId)).toEqual(expect.arrayContaining(['old-failed', 'old-conflict']));
    expect(all.filter((o) => o.status === 'SYNCED')).toHaveLength(500);
    expect(all[0]!.seq).toBeGreaterThan(all[1]!.seq);
  });

  it('prune removes only old SYNCED rows beyond the newest kept, never unsynced ones or a dependency still needed', async () => {
    await wipeDatabase();
    await insert('dep', 1, 'SYNCED', 1);
    await insert('child', 2, 'QUEUED', 1, 'dep');
    await insert('failed', 3, 'FAILED', 1);
    for (let i = 0; i < 20; i++) await insert(`s-${i}`, 10 + i, 'SYNCED', i < 15 ? 1 : 10_000);
    const store = new SqliteOutboxStore(getDb);
    const removed = await store.pruneSynced(5_000, 3);
    const left = (await (await getDb()).getAllAsync<{ operation_id: string }>('SELECT operation_id FROM outbox ORDER BY seq')).map((r) => r.operation_id);
    expect(left).toEqual(['dep', 'child', 'failed', 's-15', 's-16', 's-17', 's-18', 's-19']);
    expect(removed).toBe(15);
  });
});

describe('entity_records resetRequired (offline availability / view permission changed)', () => {
  it('a reset drops the pulled copies but every record with unsynced local work survives (queued, failed, conflict) and drafts stay', async () => {
    await wipeDatabase();
    const d = await getDb();
    const rec = (id: string, dataset = 'entity_records', entity = 'entity_record') =>
      d.runAsync('INSERT INTO field_records (entity, id, dataset, version, record, updated_at) VALUES (?, ?, ?, 1, ?, 1)', [entity, id, dataset, JSON.stringify({ id, data: { n: id } })]);
    const op = (opId: string, entityId: string, status: string) =>
      d.runAsync("INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at) VALUES (?, ?, 'entity_record', ?, 'UPDATE', '{}', ?, 'x', 1, 1)", [opId, Math.floor(Math.random() * 1e6), entityId, status]);
    await rec('r-queued');
    await rec('r-failed');
    await rec('r-conflict');
    await rec('r-synced');
    await rec('r-pulled');
    await rec('record:asset:r-pulled', 'form_draft', 'form_draft');
    await op('o1', 'r-queued', 'QUEUED');
    await op('o2', 'r-failed', 'FAILED');
    await op('o3', 'r-conflict', 'CONFLICT');
    await op('o4', 'r-synced', 'SYNCED');
    const repos = createRepositories(getDb);
    await repos.applier.resetDataset('entity_records' as never);
    const left = await d.getAllAsync<{ id: string; dataset: string }>('SELECT id, dataset FROM field_records ORDER BY id');
    expect(left.map((r) => r.id)).toEqual(['r-conflict', 'r-failed', 'r-queued', 'record:asset:r-pulled']);
    expect((await d.getAllAsync('SELECT * FROM outbox')).length).toBe(4); // the ops themselves are untouched
  });
  it('simulator H7: a visit I joined (server copy with role JOINT) is in MY day list, marked joint; not in the team list', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const base = { customerId: 'c-1', plannedDate: '2026-12-23', status: 'IN_PROGRESS', version: 3, sequence: 1 };
    await repos.applier.applyServerRecord('visit', { id: 'v-mine', userId: 'me', ...base, role: 'OWNER' });
    await repos.applier.applyServerRecord('visit', { id: 'v-joint', userId: 'rahul', ...base, sequence: 2, role: 'JOINT' });
    await repos.applier.applyServerRecord('visit', { id: 'v-team', userId: 'rahul', ...base, sequence: 3 });
    await (await getDb()).runAsync("UPDATE visits SET data = 'not json' WHERE id = 'v-team'"); // a damaged copy never breaks the list
    const mine = await repos.visits.listForDate('2026-12-23', { mine: 'me' });
    expect(mine.map((v) => [v.id, v.joint])).toEqual([['v-mine', false], ['v-joint', true]]);
    expect((await repos.visits.listForDate('2026-12-23', { team: 'me' })).map((v) => v.id)).toEqual(['v-team']);
  });
  it('simulator H7: after leave_joint is accepted the visit leaves my list; the server tombstone removes it, but never over unsynced work', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const d = await getDb();
    const base = { customerId: 'c-1', plannedDate: '2026-12-23', status: 'IN_PROGRESS', version: 3, userId: 'rahul', role: 'JOINT', sequence: 1 };
    await repos.applier.applyServerRecord('visit', { id: 'v-a', ...base });
    await repos.applier.applyServerRecord('visit', { id: 'v-b', ...base, sequence: 2 });
    const leave = { operationId: 'leave-v-a', seq: 1, entity: 'visit', entityId: 'v-a', op: 'ACTION', action: 'leave_joint', payload: {}, status: 'IN_FLIGHT', attempts: 0, clientTime: 'x', createdAt: 1, updatedAt: 1, baseVersion: null } as never;
    await repos.applier.onAccepted(leave, { operationId: 'leave-v-a', status: 'ACCEPTED' } as never);
    expect((await repos.visits.listForDate('2026-12-23', { mine: 'me' })).map((v) => v.id)).toEqual(['v-b']);
    // the pull's tombstones: v-a goes; v-b has a refused op of this phone → kept and visible
    await d.runAsync("INSERT INTO outbox (operation_id, seq, entity, entity_id, op, action, payload, status, client_time, created_at, updated_at) VALUES ('other-v-b', 2, 'visit', 'v-b', 'ACTION', 'leave_joint', '{}', 'FAILED', 'x', 1, 1)");
    await repos.applier.applyChanges('visits', [{ entity: 'visit', id: 'v-a', deleted: true }, { entity: 'visit', id: 'v-b', deleted: true }] as never);
    expect(await repos.visits.get('v-a')).toBeNull();
    expect(await repos.visits.get('v-b')).not.toBeNull();
  });
  it('P10-B2: the follow-up the person asked for survives the server record that replaces the visit extras', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const base = { customerId: 'c-1', plannedDate: '2026-12-23', status: 'COMPLETED', version: 4, userId: 'rahul', sequence: 1 };
    await repos.applier.applyServerRecord('visit', { id: 'v-f', ...base, purposeCode: 'ORDER' });
    await repos.visits.setExtras('v-f', { ...(await repos.visits.extras('v-f')), _followUpRequested: { kind: 'TASK', date: '2026-12-24', at: 'x' } });
    await repos.applier.applyServerRecord('visit', { id: 'v-f', ...base, version: 5, flags: ['EVIDENCE_MISSING'] });
    expect(await repos.visits.extras('v-f')).toMatchObject({ version: 5, flags: ['EVIDENCE_MISSING'], _followUpRequested: { kind: 'TASK', date: '2026-12-24' } });
    expect(await repos.visits.extras('v-f')).not.toHaveProperty('purposeCode');
  });
  it('breaks: an accepted break keeps the server running break / total even while later changes of the day wait', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const d = await getDb();
    const rec = { id: 'a-b', date: '2026-12-23', checkInAt: '2026-12-23T03:00:00.000Z', checkOutAt: null, version: 2, onBreakSince: null, breakMinutes: 0 };
    await repos.applier.applyServerRecord('attendance', rec);
    const ins = (id: string, seq: number, action: string) =>
      d.runAsync("INSERT INTO outbox (operation_id, seq, entity, entity_id, op, action, payload, status, client_time, created_at, updated_at) VALUES (?, ?, 'attendance', 'a-b', 'ACTION', ?, '{}', 'QUEUED', 'x', 1, 1)", [id, seq, action]);
    await ins('bs', 1, 'break_start');
    await ins('be', 2, 'break_end');
    const start = { operationId: 'bs', seq: 1, entity: 'attendance', entityId: 'a-b', op: 'ACTION', action: 'break_start', payload: {}, status: 'SYNCING', attempts: 0, clientTime: 'x', createdAt: 1, updatedAt: 1, baseVersion: 2 } as never;
    await repos.applier.onAccepted(start, { operationId: 'bs', status: 'ACCEPTED', serverVersion: 3, serverRecord: { ...rec, version: 3, onBreakSince: '2026-12-23T08:00:00.000Z' } } as never);
    expect(await repos.attendance.extras('a-b')).toMatchObject({ onBreakSince: '2026-12-23T08:00:00.000Z', breakMinutes: 0 });
    expect((await repos.attendance.forDate('2026-12-23', null))?.version).toBe(3);
  });
  it('P10-S1: openDay = the latest checked-in day without a check-out on or before the day asked', async () => {
    await wipeDatabase();
    const repos = createRepositories(getDb);
    const row = (id: string, date: string, out: string | null) => ({ id, date, checkInAt: `${date}T16:00:00.000Z`, checkInLat: null, checkInLng: null, checkOutAt: out, checkOutLat: null, checkOutLng: null, version: 1 });
    await repos.attendance.upsert(row('a-20', '2026-12-20', null));
    await repos.attendance.upsert(row('a-21', '2026-12-21', '2026-12-21T23:00:00.000Z'));
    await repos.attendance.upsert(row('a-22', '2026-12-22', null));
    expect((await repos.attendance.openDay('2026-12-23', 'me'))?.id).toBe('a-22');
    expect((await repos.attendance.openDay('2026-12-21', 'me'))?.id).toBe('a-20');
    // a check-out queued offline closes it on the phone
    await repos.attendance.upsert({ ...row('a-22', '2026-12-22', '2026-12-23T01:30:00.000Z') });
    expect((await repos.attendance.openDay('2026-12-23', 'me'))?.id).toBe('a-20');
  });
});
