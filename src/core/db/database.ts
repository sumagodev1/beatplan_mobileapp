import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import { secure, KEYS } from '../storage';
import { DatabaseLockedError, isDatabaseLocked } from './dbLock';

/**
 * Encrypted local database (SQLCipher via expo-sqlite `useSQLCipher`).
 * The key is random per install and kept in Keychain/Keystore. In Expo Go the PRAGMA key is a no-op.
 */
const DB_NAME = 'beatplan.db';
let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
/** Set while the database file is being destroyed: nobody may open (or re-create) it until that finishes. */
let destroying: Promise<void> | null = null;

export const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS customers (
     id TEXT PRIMARY KEY NOT NULL, code TEXT, name TEXT NOT NULL, phone TEXT, category TEXT,
     address TEXT, lat REAL, lng REAL, version INTEGER, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
   CREATE TABLE IF NOT EXISTS visits (
     id TEXT PRIMARY KEY NOT NULL, customer_id TEXT NOT NULL, planned_date TEXT NOT NULL, sequence INTEGER,
     status TEXT NOT NULL, outcome TEXT, notes TEXT, missed_reason TEXT, check_in_at TEXT, check_in_lat REAL,
     check_in_lng REAL, completed_at TEXT, version INTEGER, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_visits_date ON visits(planned_date, sequence);
   CREATE TABLE IF NOT EXISTS attendance (
     id TEXT PRIMARY KEY NOT NULL, date TEXT NOT NULL UNIQUE, check_in_at TEXT, check_in_lat REAL, check_in_lng REAL,
     check_out_at TEXT, check_out_lat REAL, check_out_lng REAL, version INTEGER, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS masters (
     list_key TEXT NOT NULL, code TEXT NOT NULL, labels TEXT NOT NULL, sort INTEGER, PRIMARY KEY (list_key, code));
   CREATE TABLE IF NOT EXISTS terminology (key TEXT PRIMARY KEY NOT NULL, labels TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS sync_cursors (dataset TEXT PRIMARY KEY NOT NULL, cursor TEXT);
   CREATE TABLE IF NOT EXISTS outbox (
     operation_id TEXT PRIMARY KEY NOT NULL, seq INTEGER NOT NULL UNIQUE, entity TEXT NOT NULL, entity_id TEXT NOT NULL,
     op TEXT NOT NULL, action TEXT, payload TEXT NOT NULL, base_version INTEGER, depends_on TEXT,
     status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error_code TEXT, last_error_message TEXT,
     next_attempt_at INTEGER NOT NULL DEFAULT 0, server_record TEXT, resolution TEXT, client_time TEXT NOT NULL,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, seq);
   CREATE INDEX IF NOT EXISTS idx_outbox_entity ON outbox(entity_id, seq);`,
  // Phase 4: server error details of a refused op (FORBIDDEN { permission } / { reason }), JSON.
  `ALTER TABLE outbox ADD COLUMN last_error_details TEXT;`,
  // Phase 4 review L4: bootstrap / profile of the signed-in user, encrypted with the rest of the data (sessionVault).
  `CREATE TABLE IF NOT EXISTS session_vault (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);`,
  // Phase 6 (PHASE6_CONTRACT §1/§8): optional master value fields (server id, active, dependent-list parent, colour,
  // metadata), published form definitions and the approvals inbox cache (offline list + queued decisions).
  `ALTER TABLE masters ADD COLUMN id TEXT;
   ALTER TABLE masters ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE masters ADD COLUMN parent_id TEXT;
   ALTER TABLE masters ADD COLUMN parent_code TEXT;
   ALTER TABLE masters ADD COLUMN color TEXT;
   ALTER TABLE masters ADD COLUMN metadata TEXT;
   CREATE INDEX IF NOT EXISTS idx_masters_id ON masters(id);
   DELETE FROM sync_cursors WHERE dataset = 'masters';
   CREATE TABLE IF NOT EXISTS forms (form_key TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL, definition TEXT NOT NULL,
     config_version INTEGER, fetched_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY NOT NULL, box TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL,
     detail TEXT, version INTEGER, sort_key TEXT NOT NULL, fetched_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_approvals_sort ON approvals(sort_key);`,
  // 2026-12-16 (PHASE6_CONTRACT §11.6 shipped): the inbox cache held the guessed pre-contract shapes; drop it (it is
  // re-fetched from the server online). Decisions left in the outbox are handled at start (migrateLegacyApprovals).
  `DELETE FROM approvals;`,
  // Phase 6 code review L1: the only writer of `forms` was the approval screen's fallback, which keyed rows by the
  // ENTITY key (wrong namespace). The fallback is gone; drop those rows so config refreshes do not refetch them.
  `DELETE FROM forms;`,
  // Phase 7 (PHASE7_CONTRACT §4/§5): customer fields used by search, filters and the duplicate pre-check get columns;
  // the rest of the record (contacts, custom data, address parts, location accuracy …) is kept as JSON in `data`.
  // Assigned beats (read-only) are their own table. Customers are pulled again so the new fields arrive.
  `ALTER TABLE customers ADD COLUMN tax_id TEXT;
   ALTER TABLE customers ADD COLUMN email TEXT;
   ALTER TABLE customers ADD COLUMN type TEXT;
   ALTER TABLE customers ADD COLUMN class_code TEXT;
   ALTER TABLE customers ADD COLUMN status TEXT;
   ALTER TABLE customers ADD COLUMN verification_status TEXT;
   ALTER TABLE customers ADD COLUMN territory_node_id TEXT;
   ALTER TABLE customers ADD COLUMN data TEXT;
   CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
   CREATE INDEX IF NOT EXISTS idx_visits_customer ON visits(customer_id, planned_date);
   CREATE TABLE IF NOT EXISTS beats (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, version INTEGER,
     updated_at INTEGER NOT NULL);
   DELETE FROM sync_cursors WHERE dataset = 'customers';`,
  // PHASE7 §11.8.7: a visit's check-out GPS (the position at a transition out of IN_PROGRESS, stored by the server).
  `ALTER TABLE visits ADD COLUMN check_out_at TEXT;
   ALTER TABLE visits ADD COLUMN check_out_lat REAL;
   ALTER TABLE visits ADD COLUMN check_out_lng REAL;`,
  // Phase 7 code review M8: the offline duplicate pre-check filters in SQL (exact normalized phone / tax ID / code, a
  // lat/lng bounding box for the radius) instead of reading and parsing every row. Rows written before this migration
  // have dup_keyed NULL and are still checked the old way until rewritten (customers are pulled again here).
  // Review M3: local operation log (ops the user removed from the phone, with their payload).
  `ALTER TABLE customers ADD COLUMN phone_key TEXT;
   ALTER TABLE customers ADD COLUMN tax_key TEXT;
   ALTER TABLE customers ADD COLUMN code_key TEXT;
   ALTER TABLE customers ADD COLUMN location_accuracy_m REAL;
   ALTER TABLE customers ADD COLUMN active INTEGER;
   ALTER TABLE customers ADD COLUMN dup_keyed INTEGER;
   CREATE INDEX IF NOT EXISTS idx_customers_phone_key ON customers(phone_key);
   CREATE INDEX IF NOT EXISTS idx_customers_tax_key ON customers(tax_key);
   CREATE INDEX IF NOT EXISTS idx_customers_code_key ON customers(code_key);
   CREATE INDEX IF NOT EXISTS idx_customers_lat_lng ON customers(lat, lng);
   CREATE INDEX IF NOT EXISTS idx_customers_dup_keyed ON customers(dup_keyed);
   CREATE TABLE IF NOT EXISTS op_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
     operation_id TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, payload TEXT, details TEXT);
   DELETE FROM sync_cursors WHERE dataset = 'customers';`,
  // Phase 8 (PHASE8_CONTRACT §3): my weekly / daily plans (read-only, pulled). The plan row keeps the record without its
  // items; items are rows of their own so the day / visit look-ups use indexes.
  `CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
     data TEXT NOT NULL, version INTEGER, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_plans_period ON plans(period_start, period_end);
   CREATE TABLE IF NOT EXISTS plan_items (id TEXT PRIMARY KEY NOT NULL, plan_id TEXT NOT NULL, date TEXT NOT NULL, sequence INTEGER,
     visit_id TEXT, customer_id TEXT NOT NULL, data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_plan_items_plan ON plan_items(plan_id);
   CREATE INDEX IF NOT EXISTS idx_plan_items_date ON plan_items(date, sequence);
   CREATE INDEX IF NOT EXISTS idx_plan_items_visit ON plan_items(visit_id);`,
  // Phase 8 simulator run (B4): whose visit — a manager's pull also brings the team's visits. Visits are pulled again
  // so existing rows get their owner (rows created on this phone keep NULL = the user's own).
  `ALTER TABLE visits ADD COLUMN user_id TEXT;
   CREATE INDEX IF NOT EXISTS idx_visits_user_date ON visits(user_id, planned_date);
   DELETE FROM sync_cursors WHERE dataset = 'visits';`,
  // Phase 9 (PHASE9_CONTRACT §10.2/§10.3): the Phase 9 sync records (tasks, claims, leave requests / balances,
  // corrections, and any entity this build does not know yet) kept as sent; the extended attendance / visit records
  // (§3.3 / §6.3: flags, geofence, evidence ids …) as JSON next to their columns; local file references (§1: the
  // phone creates the file id, refers to it offline, uploads after the data; never deleted before the server has it).
  // Visits / attendance are pulled again so their extended records arrive.
  `CREATE TABLE IF NOT EXISTS field_records (entity TEXT NOT NULL, id TEXT NOT NULL, dataset TEXT NOT NULL, version INTEGER,
     record TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (entity, id));
   CREATE INDEX IF NOT EXISTS idx_field_records_dataset ON field_records(dataset, entity);
   ALTER TABLE visits ADD COLUMN data TEXT;
   ALTER TABLE attendance ADD COLUMN data TEXT;
   CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY NOT NULL, purpose TEXT NOT NULL, parent_type TEXT, parent_id TEXT,
     local_uri TEXT NOT NULL, mime TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, file_name TEXT,
     captured_at TEXT, lat REAL, lng REAL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
     next_attempt_at INTEGER NOT NULL DEFAULT 0, server_status TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_files_status ON files(status, created_at);
   CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent_type, parent_id);
   DELETE FROM sync_cursors WHERE dataset IN ('visits', 'attendance');`,
  // Phase 9 review H6: the sync record a file waits for (a claim for its item receipts …); NULL = its parent id.
  `ALTER TABLE files ADD COLUMN owner_entity_id TEXT;`,
  // PHASE10 §2.2: GPS buffer (background samples waiting for upload; capped at 20 000, oldest dropped first).
  `CREATE TABLE IF NOT EXISTS gps_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
     acc REAL, speed REAL, heading REAL, is_mock INTEGER NOT NULL DEFAULT 0, battery REAL, provider TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_gps_samples_t ON gps_samples(t);`,
  // Review M15: sent samples stay (sent_at set) for the own day map until pruned; NULL = waiting (rows of phones that
  // already hold Phase 10 data are all unsent, which is what they are).
  `ALTER TABLE gps_samples ADD COLUMN sent_at INTEGER;
   CREATE INDEX IF NOT EXISTS idx_gps_samples_sent ON gps_samples(sent_at, id);`,
  // Review 2 #1: the attendance pull holds the caller's whole visible scope (a manager's team), so a date is not unique
  // and every row says whose day it is. Rebuilt with user_id, without UNIQUE(date). Kept: rows with unsent work of this
  // phone (its own days; user_id NULL = created here) and rows whose stored server record names the person; the rest
  // (old rows that cannot be told apart) come back with the attendance pull, whose cursor is cleared.
  `CREATE TABLE attendance_v2 (id TEXT PRIMARY KEY NOT NULL, user_id TEXT, date TEXT NOT NULL, check_in_at TEXT, check_in_lat REAL,
     check_in_lng REAL, check_out_at TEXT, check_out_lat REAL, check_out_lng REAL, version INTEGER, updated_at INTEGER NOT NULL, data TEXT);
   INSERT INTO attendance_v2 (id, user_id, date, check_in_at, check_in_lat, check_in_lng, check_out_at, check_out_lat, check_out_lng, version, updated_at, data)
     SELECT id, CASE WHEN json_valid(data) THEN json_extract(data, '$.userId') END, date, check_in_at, check_in_lat, check_in_lng,
            check_out_at, check_out_lat, check_out_lng, version, updated_at, data
       FROM attendance
      WHERE id IN (SELECT entity_id FROM outbox WHERE entity = 'attendance' AND status != 'SYNCED')
         OR (json_valid(data) AND json_extract(data, '$.userId') IS NOT NULL);
   DROP TABLE attendance;
   ALTER TABLE attendance_v2 RENAME TO attendance;
   CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON attendance(user_id, date);
   DELETE FROM sync_cursors WHERE dataset = 'attendance';`,
  // Code review 3 F: the local change an op made when queued (re-applied when an earlier change is discarded), JSON.
  `ALTER TABLE outbox ADD COLUMN local_change TEXT;`,
  // Code review 3 D: ids a full pull after resetRequired sent; rows not seen go once its last page arrived.
  `CREATE TABLE IF NOT EXISTS pull_seen (dataset TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (dataset, id));`,
  // Round 5 (8): tries of an upload whose result the server could not confirm (ALREADY_SAVED / RESULT_UNKNOWN, not READY).
  `ALTER TABLE files ADD COLUMN unconfirmed_tries INTEGER DEFAULT 0;`,
];

async function getKey(): Promise<string> {
  let key = await secure.get(KEYS.dbKey);
  if (!key) {
    const bytes = await Crypto.getRandomBytesAsync(32);
    key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    await secure.set(KEYS.dbKey, key);
  }
  return key;
}

/**
 * Review H6: ONE app-wide queue for write transactions. expo-sqlite's `withTransactionAsync` is not exclusive: on the
 * shared connection a second BEGIN fails while another flow's transaction is open, and its ROLLBACK undoes the first
 * flow's writes. Every `withTransactionAsync` on the app's connection therefore waits for the one before it.
 * Rule: a transaction body must not start another transaction (it would wait for itself). The bodies in the app only
 * call stores / `engine.enqueue` / `fileQueue.add`, which never open one; `nestedTransactionWarnMs` reports a wait
 * that looks like such a deadlock in development.
 */
let txTail: Promise<void> = Promise.resolve();
let txActive = 0;
export const nestedTransactionWarnMs = 15_000;

export function serializeTransactions<D extends Pick<SQLite.SQLiteDatabase, 'withTransactionAsync'>>(db: D): D {
  const marked = db as D & { __serialized?: true };
  if (marked.__serialized) return db;
  const raw = db.withTransactionAsync.bind(db);
  marked.withTransactionAsync = (task: () => Promise<void>) => runSerialized(() => raw(task));
  marked.__serialized = true;
  return db;
}

/** Runs `fn` after every transaction queued before it has settled (success or failure). */
export function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const prev = txTail;
  let release!: () => void;
  txTail = new Promise<void>((r) => (release = r));
  const waitingSince = Date.now();
  const warn = __DEV__ && txActive > 0 ? setTimeout(() => console.warn(`[db] a transaction waited ${Date.now() - waitingSince} ms — nested transaction?`), nestedTransactionWarnMs) : null;
  return prev
    .then(async () => {
      if (warn) clearTimeout(warn);
      txActive++;
      try {
        return await fn();
      } finally {
        txActive--;
      }
    })
    .finally(release);
}

/** True while a write transaction runs (tests / diagnostics). */
export function transactionActive(): boolean {
  return txActive > 0;
}

async function open(): Promise<SQLite.SQLiteDatabase> {
  const key = await getKey();
  const db = serializeTransactions(await SQLite.openDatabaseAsync(DB_NAME));
  try {
    return await prepare(db, key);
  } catch (e) {
    // Round 5 (6): a file that cannot be read is closed again, so it can be deleted (a reset) and opened later.
    await db.closeAsync().catch(() => undefined);
    throw e;
  }
}

async function prepare(db: SQLite.SQLiteDatabase, key: string): Promise<SQLite.SQLiteDatabase> {
  // Must be the first statement on the connection. Hex key, so no quoting issues.
  await db.execAsync(`PRAGMA key = "x'${key}'";`);
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version]!;
    await db.withTransactionAsync(async () => {
      await db.execAsync(sql);
    });
    version += 1;
    await db.execAsync(`PRAGMA user_version = ${version}`);
  }
  return db;
}

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (isDatabaseLocked()) return Promise.reject(new DatabaseLockedError());
  if (destroying) {
    const gate = destroying;
    return gate.then(() => getDb());
  }
  return openShared();
}

/**
 * Round 5 (6): opens of the database file that failed in a row (0 after an open that worked, and after the file was
 * deleted). Listeners hear every change; the app offers a reset to the person after a few — never by itself.
 */
let openFailures = 0;
const openListeners = new Set<(failures: number) => void>();
export function databaseOpenFailures(): number {
  return openFailures;
}
export function onDatabaseOpenFailures(listener: (failures: number) => void): () => void {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}
function noteOpen(failures: number) {
  if (failures === openFailures) return;
  openFailures = failures;
  for (const l of openListeners) l(failures);
}

/** Internal: open (or join the open of) the database, ignoring the sign-in lock. */
function openShared(): Promise<SQLite.SQLiteDatabase> {
  if (destroying) {
    const gate = destroying;
    return gate.then(() => openShared());
  }
  dbPromise ??= open().then(
    (db) => {
      noteOpen(0);
      return db;
    },
    (e) => {
      dbPromise = null;
      noteOpen(openFailures + 1);
      throw e;
    },
  );
  return dbPromise;
}

/** Logout / revoked device: remove all local tenant data. */
export async function wipeDatabase(): Promise<void> {
  // Also used as the fallback when the file could not be deleted, so it ignores the sign-in lock.
  // Review H1: every table the migrations created (read from sqlite_master), so a new table (gps_samples …) can
  // never be forgotten. SQLite's own tables (sqlite_sequence …) are left alone.
  const db = await openShared();
  await db.withTransactionAsync(async () => {
    for (const t of await userTables(db)) await db.execAsync(`DELETE FROM "${t}";`);
  });
}

/** The app's tables (not SQLite's internal ones). */
export async function userTables(db: Pick<SQLite.SQLiteDatabase, 'getAllAsync'>): Promise<string[]> {
  const rows = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return rows.map((r) => String(r.name));
}

/**
 * Device revoked with wipe: close and DELETE the encrypted database file and its key.
 * Single-flight, and getDb() waits for it, so no screen or sync run can touch the file mid-delete
 * or re-open it with the old key; the next getDb() creates a fresh database with a new key.
 */
export function destroyDatabase(): Promise<void> {
  destroying ??= (async () => {
    try {
      const pending = dbPromise;
      dbPromise = null;
      if (pending) {
        const db = await pending.catch(() => null);
        await db?.closeAsync().catch(() => undefined);
      }
      await SQLite.deleteDatabaseAsync(DB_NAME);
      await secure.remove(KEYS.dbKey);
      noteOpen(0); // a new file comes with the next open
    } finally {
      destroying = null;
    }
  })();
  return destroying;
}
