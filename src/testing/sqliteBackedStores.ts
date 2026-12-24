/**
 * Tests: `MemoryOutboxStore` replaced by the real SqliteOutboxStore on a fresh database with the app's migrations (node
 * sqlite stand-in), so the engine tests written against the memory store also run against the store the phone uses.
 * Use with `jest.mock('../core/sync/memoryStores', () => require('../testing/sqliteBackedStores'))` and the expo-sqlite
 * mock. `snapshot()` is an app restart: a new store over the same database.
 */
import type { SQLiteDatabase } from 'expo-sqlite';
import * as SQLite from 'expo-sqlite';
import { MIGRATIONS } from '../core/db/database';
import { SqliteOutboxStore } from '../core/db/sqliteStores';

import type { CursorStore, PullDataset } from '../core/sync/types';

export class MemoryCursorStore implements CursorStore {
  private m = new Map<PullDataset, string | null>();
  async get(d: PullDataset) {
    return this.m.get(d) ?? null;
  }
  async set(d: PullDataset, c: string | null) {
    this.m.set(d, c);
  }
}

let n = 0;
async function freshDb(): Promise<SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync(`outbox-contract-${++n}`);
  for (const sql of MIGRATIONS) await db.execAsync(sql);
  return db;
}

export class MemoryOutboxStore extends SqliteOutboxStore {
  private readonly dbp: Promise<SQLiteDatabase>;
  constructor(dbp?: Promise<SQLiteDatabase>) {
    const p = dbp ?? freshDb();
    super(() => p);
    this.dbp = p;
  }
  snapshot() {
    return new MemoryOutboxStore(this.dbp);
  }
}
