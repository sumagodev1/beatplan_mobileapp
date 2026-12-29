/**
 * Coordinator check (2026-12-29): work the server refused exists only on the phone (the server keeps no payload of a
 * refused operation). An app update keeps it: the database is opened by the new build, only the new migrations run,
 * the refused change (with its reason) and its waiting photo are still there. Real SQLite (node:sqlite stand-in).
 */
import * as SQLite from 'expo-sqlite';
import { getDb, MIGRATIONS } from '../core/db/database';
import { SqliteFileRefStore, SqliteOutboxStore } from '../core/db/sqliteStores';
import type { NodeSqliteModule } from '../testing/nodeSqlite';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('expo-sqlite', () => require('../testing/nodeSqlite').createNodeSqliteModule());
jest.mock('expo-crypto', () => ({ getRandomBytesAsync: jest.fn(async () => new Uint8Array(32).fill(7)) }));
jest.mock('../core/storage', () => ({
  KEYS: { dbKey: 'dbKey' },
  secure: { get: jest.fn(async () => 'k'), set: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) },
}));

const fake = SQLite as unknown as NodeSqliteModule;

test('an update: the refused completion and its photo are kept, unchanged', async () => {
  // the build before the newest one (one migration still to run), with the owner column for files
  const older = MIGRATIONS.length - 1;
  expect(MIGRATIONS.slice(0, older).some((m) => m.includes('owner_entity_id'))).toBe(true);
  const raw = await fake.openDatabaseAsync('beatplan.db');
  for (const m of MIGRATIONS.slice(0, older)) await raw.execAsync(m);
  await raw.execAsync(`PRAGMA user_version = ${older}`);
  await raw.runAsync(
    "INSERT INTO outbox (operation_id, seq, entity, entity_id, op, action, payload, status, last_error_code, client_time, created_at, updated_at) VALUES ('op-1', 1, 'visit', 'v1', 'ACTION', 'complete', '{\"notes\":\"Owner wants the new price list\",\"photoFileIds\":[\"f1\"]}', 'FAILED', 'INVALID_TRANSITION', '2026-12-29T05:00:00.000Z', 1, 1)",
  );
  await raw.runAsync(
    "INSERT INTO files (id, purpose, owner_entity_id, local_uri, mime, size_bytes, sha256, status, created_at, updated_at) VALUES ('f1', 'VISIT_PHOTO', 'v1', 'evidence/a.jpg', 'image/jpeg', 5, 'x', 'PENDING_UPLOAD', 1, 1)",
  );
  await raw.closeAsync();

  const db = await getDb();
  expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))!.user_version).toBe(MIGRATIONS.length);
  const [op] = await new SqliteOutboxStore(getDb).listAll();
  expect(op).toMatchObject({ operationId: 'op-1', status: 'FAILED', lastErrorCode: 'INVALID_TRANSITION', action: 'complete' });
  expect(op!.payload).toEqual({ notes: 'Owner wants the new price list', photoFileIds: ['f1'] });
  const files = await new SqliteFileRefStore(getDb).listAll();
  expect(files.map((f) => [f.id, f.status, f.ownerEntityId])).toEqual([['f1', 'PENDING_UPLOAD', 'v1']]);
});
