/**
 * Phones that already hold Phase 9 / Phase 10 data: opening the database runs only the new migrations and keeps the
 * rows (review: every schema change needs an upgrade path). Real SQLite (node:sqlite stand-in).
 */
import * as SQLite from 'expo-sqlite';
import { getDb, MIGRATIONS } from '../core/db/database';
import { SqliteSampleStore } from '../core/db/sqliteStores';
import type { NodeSqliteModule } from '../testing/nodeSqlite';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const fake = SQLite as unknown as NodeSqliteModule;
/** Index of the first migration that mentions `needle` (the Phase it arrived in). */
const versionWith = (needle: string) => MIGRATIONS.findIndex((m) => m.includes(needle));

test('a Phase 10 phone (GPS buffer without sent_at) upgrades; its waiting samples stay waiting', async () => {
  const phase10 = versionWith('sent_at'); // the review M15 migration is the first after Phase 10
  expect(phase10).toBeGreaterThan(0);
  const raw = await fake.openDatabaseAsync('beatplan.db');
  for (const m of MIGRATIONS.slice(0, phase10)) await raw.execAsync(m);
  await raw.execAsync(`PRAGMA user_version = ${phase10}`);
  await raw.runAsync("INSERT INTO gps_samples (t, lat, lng, acc, provider) VALUES ('2026-12-22T05:00:00.000Z', 19.9, 73.7, 5, 'expo')");
  await raw.runAsync("INSERT INTO outbox (operation_id, seq, entity, entity_id, op, payload, status, client_time, created_at, updated_at) VALUES ('op-1', 1, 'visit', 'v1', 'CREATE', '{}', 'FAILED', 'x', 1, 1)");

  const db = await getDb();
  expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))!.user_version).toBe(MIGRATIONS.length);
  const store = new SqliteSampleStore(getDb);
  expect(await store.count()).toBe(1);
  expect((await store.oldest(10))[0]).toMatchObject({ lat: 19.9, sentAt: null });
  expect((await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox'))!.n).toBe(1);
});
