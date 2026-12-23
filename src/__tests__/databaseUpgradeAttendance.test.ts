/**
 * Review 2 #1: a phone that holds attendance from before the user_id migration upgrades. Its own unsent days and their
 * operations stay; rows of colleagues the server named keep their owner; rows that cannot be told apart go and come back
 * with the pull (cursor cleared); two people may now hold the same date. Real SQLite (node:sqlite stand-in).
 */
import * as SQLite from 'expo-sqlite';
import { getDb, MIGRATIONS } from '../core/db/database';
import { createRepositories } from '../core/db/repositories';
import type { NodeSqliteModule } from '../testing/nodeSqlite';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const fake = SQLite as unknown as NodeSqliteModule;

test('upgrade keeps own unsent days and their ops, names owners, drops unknown rows, clears the cursor; same date for two people', async () => {
  const before = MIGRATIONS.findIndex((m) => m.includes('attendance_v2'));
  expect(before).toBeGreaterThan(0);
  const raw = await fake.openDatabaseAsync('beatplan.db');
  for (const m of MIGRATIONS.slice(0, before)) await raw.execAsync(m);
  await raw.execAsync(`PRAGMA user_version = ${before}`);
  const ins = (id: string, date: string, data: string | null) =>
    raw.runAsync("INSERT INTO attendance (id, date, check_in_at, version, updated_at, data) VALUES (?, ?, '2026-12-22T03:00:00.000Z', 1, 1, ?)", [id, date, data]);
  await ins('mine-unsent', '2026-12-23', null); // checked in offline on this phone
  await ins('colleague', '2026-12-22', JSON.stringify({ id: 'colleague', userId: 'priya' }));
  await ins('mine-server', '2026-12-21', JSON.stringify({ id: 'mine-server', userId: 'me' }));
  await ins('unknown', '2026-12-20', '{}');
  await raw.runAsync("INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at) VALUES ('op-ci', 1, 'attendance', 'mine-unsent', 'CREATE', '{}', 'QUEUED', 'x', 1, 1)");
  await raw.runAsync("INSERT INTO sync_cursors (dataset, cursor) VALUES ('attendance', 'c-9'), ('visits', 'v-9')");

  const db = await getDb();
  expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))!.user_version).toBe(MIGRATIONS.length);
  const rows = await db.getAllAsync<{ id: string; user_id: string | null }>('SELECT id, user_id FROM attendance ORDER BY id');
  expect(rows).toEqual([{ id: 'colleague', user_id: 'priya' }, { id: 'mine-server', user_id: 'me' }, { id: 'mine-unsent', user_id: null }]);
  expect(await db.getAllAsync('SELECT operation_id FROM outbox')).toEqual([{ operation_id: 'op-ci' }]);
  expect(await db.getAllAsync('SELECT dataset FROM sync_cursors ORDER BY dataset')).toEqual([{ dataset: 'visits' }]);

  const repos = createRepositories(getDb);
  // a colleague's open day is never mine; my own (created here, user_id NULL) is
  expect((await repos.attendance.openDay('2026-12-23', 'me'))?.id).toBe('mine-unsent');
  expect(await repos.attendance.forDate('2026-12-22', 'me')).toBeNull();
  // two people on one date (the pull of a manager's team) no longer collide
  await repos.applier.applyChanges('attendance', [
    { entity: 'attendance', id: 'p1', version: 1, deleted: false, record: { id: 'p1', userId: 'priya', date: '2026-12-23', checkInAt: '2026-12-23T03:00:00.000Z', version: 1 } },
    { entity: 'attendance', id: 'a1', version: 1, deleted: false, record: { id: 'a1', userId: 'amit', date: '2026-12-23', checkInAt: '2026-12-23T03:10:00.000Z', version: 1 } },
  ] as never);
  expect((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM attendance WHERE date = '2026-12-23'"))!.n).toBe(3);
  expect((await repos.attendance.forDate('2026-12-23', 'me'))?.id).toBe('mine-unsent');
  // a person's named day comes before an unnamed one of the same date
  expect((await repos.attendance.forDate('2026-12-23', 'priya'))?.id).toBe('p1');
});
