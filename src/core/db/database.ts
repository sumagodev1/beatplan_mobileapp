import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { AppState } from 'react-native';
import { secure, KEYS, kv } from '../storage';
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

/**
 * Round 6 (3): the key store answered, but has no key for the database while a database file with content is there.
 * A new key would make that file unreadable for good, so none is made: the open fails (and is never counted as an
 * unreadable file — the file may be fine, it is the key that is missing).
 */
export class DatabaseKeyMissingError extends Error {
  /**
   * Round 6b: `sure` — the key store answered normally that it has no such entry AND the file was read (without a
   * key) and holds something. Not sure when the file could not be looked at (any error).
   */
  constructor(readonly sure: boolean) {
    super('The key of the app storage is missing');
    this.name = 'DatabaseKeyMissingError';
  }
}

/** Round 6b: the app is in the foreground (so the phone is unlocked). Replaceable in tests. */
let inForeground = () => AppState.currentState === 'active';
export function setForegroundCheckForTests(check: () => boolean) {
  inForeground = check;
}

/** The key to open with; `fromCopy`: the second copy — the first entry is written only after the open worked. */
async function getKey(): Promise<{ key: string; fromCopy: boolean }> {
  const key = await secure.get(KEYS.dbKey); // a locked key store throws: no key is made then either
  if (key) {
    await clearKeyMissingMark();
    return { key, fromCopy: false };
  }
  // The second copy (read only at a later start than the one that found the first entry missing).
  const copy = await keyFromCopy();
  if (copy.state === 'FOUND') return { key: copy.key, fromCopy: true };
  const content = await databaseFileContent();
  // "Provably gone" only once the copy was read and is missing too
  if (content !== 'EMPTY') throw new DatabaseKeyMissingError(content === 'CONTENT' && copy.state === 'NONE');
  const bytes = await Crypto.getRandomBytesAsync(32);
  const made = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await secure.set(KEYS.dbKey, made);
  return { key: made, fromCopy: false };
}

/**
 * The second copy of the database key (KEYS.dbKeyCopy, its own keychainService): on Android a short key store fault
 * can make expo-secure-store delete an entry it could not decrypt — with only one copy, the key and all unsent work
 * would be gone. Rules:
 *  - written at every open that works when it is not known to hold this key (`db.keyCopy` = its key check), so a
 *    phone of an older build gets it at its first open that works; never read then;
 *  - read only when the first entry is missing, and only at a LATER app start than the one that found it missing
 *    (`db.keyMissingAt` = that start): one fault cannot destroy both;
 *  - a copy that belongs to this file (db.keyCheck) restores the first entry; one that does not is not used;
 *  - removed with the database (destroyDatabase) and with a wipe (wipeSecure).
 */
const KEY_COPY = 'db.keyCopy';
const KEY_MISSING_AT = 'db.keyMissingAt';
let thisStart = newStartId();
function newStartId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
/** `checked`: the copy's key check equals db.keyCheck (else db.keyCheck is not known and only an open can tell). */
type CopyResult = { state: 'FOUND'; key: string; checked: boolean } | { state: 'WAIT' } | { state: 'NONE' };
/** Thrown when the key store failed its own test: nothing is decided, the copy is not read. */
export class KeyStoreFaultError extends Error {
  constructor() {
    super('The key store does not work right now');
    this.name = 'KeyStoreFaultError';
  }
}
/**
 * Review of 5f6e767 (copy 1): on Android a READ of an entry the key store cannot decrypt deletes it; a fault lasting
 * over two app starts would delete the copy too. Before the copy is read, the key store is tested with an entry of
 * its own (own keychainService): a random value written and read back. A write that throws, a read that throws or a
 * value that differs → KeyStoreFaultError (nothing decided, the copy not touched). The test entry is removed again.
 */
async function testKeyStore(): Promise<void> {
  const value = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let back: string | null = null;
  try {
    await secure.set(KEYS.keyStoreProbe, value);
    back = await secure.get(KEYS.keyStoreProbe);
  } catch {
    back = null;
  } finally {
    await secure.remove(KEYS.keyStoreProbe).catch(() => undefined);
  }
  if (back !== value) throw new KeyStoreFaultError();
}
async function keyFromCopy(): Promise<CopyResult> {
  const missingAt = await deviceGet(KEY_MISSING_AT);
  if (missingAt === null || missingAt === thisStart) {
    if (missingAt === null) await deviceSet(KEY_MISSING_AT, thisStart);
    return { state: 'WAIT' };
  }
  await testKeyStore();
  const copy = await secure.get(KEYS.dbKeyCopy); // throws like the first entry: a key store error, no decision
  if (!copy) return { state: 'NONE' };
  const known = await deviceGet(KEY_CHECK);
  if (known && known !== keyCheckOf(copy)) return { state: 'NONE' }; // not this file's key
  return { state: 'FOUND', key: copy, checked: !!known };
}
async function clearKeyMissingMark() {
  if ((await deviceGet(KEY_MISSING_AT)) !== null) await deviceSet(KEY_MISSING_AT, null);
}
async function keepKeyCopy(key: string) {
  try {
    const check = keyCheckOf(key);
    if ((await deviceGet(KEY_COPY)) === check) return;
    await secure.set(KEYS.dbKeyCopy, key);
    await deviceSet(KEY_COPY, check);
  } catch {
    /* tried again at the next open that works */
  }
}

/**
 * Round 6 (3): whether the database file holds anything, read WITHOUT a key. A missing or new (empty) file reads as an
 * empty schema; an encrypted file cannot be read without its key ("file is not a database"). Any error counts as
 * "there is a file": a key is only made when the file is known to be empty.
 */
async function databaseFileContent(): Promise<'EMPTY' | 'CONTENT' | 'NOT_KNOWN'> {
  let probe: SQLite.SQLiteDatabase | null = null;
  try {
    probe = await SQLite.openDatabaseAsync(DB_NAME, { useNewConnection: true });
    const row = await probe.getFirstAsync<{ n: number }>('SELECT count(*) AS n FROM sqlite_master');
    return Number(row?.n ?? 0) > 0 ? 'CONTENT' : 'EMPTY';
  } catch (e) {
    // SQLCipher: an encrypted file read without its key answers "file is not a database" — there is content. Any
    // other error: not known (never counted as a key that is gone).
    return isUnreadableFileError(e) ? 'CONTENT' : 'NOT_KNOWN';
  } finally {
    await probe?.closeAsync().catch(() => undefined);
  }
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

/**
 * Round 6 (1): why an open of the database failed. Only UNREADABLE_FILE counts towards the reset offer: the file
 * itself cannot be read (SQLITE_NOTADB / SQLITE_CORRUPT while reading it, with the key that opened it before). A locked
 * or failing key store, a missing or changed key, a busy or locked file, a full disk, an I/O error or a failed
 * migration never count — the file may be fine.
 */
export type OpenFailureKind = 'UNREADABLE_FILE' | 'KEY_STORE' | 'KEY_GONE' | 'KEY_MISSING' | 'KEY_CHANGED' | 'KEY_NOT_KNOWN' | 'OTHER';
const kinds = new WeakMap<object, OpenFailureKind>();
/** The kind of a failed open (OTHER for any other error). */
export function openFailureKind(e: unknown): OpenFailureKind {
  return (e !== null && typeof e === 'object' ? kinds.get(e) : undefined) ?? 'OTHER';
}
function withKind(e: unknown, kind: OpenFailureKind): unknown {
  if (e && typeof e === 'object') kinds.set(e, kind);
  return e;
}
/** SQLite's answers that the file is no database or is damaged (codes 26 / 11), not busy, locked, full or I/O. */
export function isUnreadableFileError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.message} ${(e as { code?: unknown }).code ?? ''}` : String(e);
  return /file is not a database|SQLITE_NOTADB|database disk image is malformed|SQLITE_CORRUPT|error code:? ?(26|11)\b/i.test(msg);
}

/**
 * Round 6 (1a): SQLCipher also says "file is not a database" for a WRONG key. A short check value of the key that last
 * opened the file is kept next to the file (AsyncStorage: in the app's own storage, backed up and restored with the
 * file, unlike the Keychain / Keystore). An unreadable answer counts only when the key in use is that key. The check
 * value is 32 bits of a 256-bit random key (FNV-1a): it does not help to guess the key.
 */
const KEY_CHECK = 'db.keyCheck';
export function keyCheckOf(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
async function deviceGet(k: string): Promise<string | null> {
  try {
    return kv ? await kv.getItem(k) : null;
  } catch {
    return null;
  }
}
async function deviceSet(k: string, v: string | null): Promise<void> {
  try {
    if (!kv) return;
    if (v === null) await kv.removeItem(k);
    else await kv.setItem(k, v);
  } catch {
    /* only a hint for the next failure */
  }
}

/**
 * Review of ea7b10e (1b, the coordinator's decision): a wipe stays strict — when the file cannot be deleted its rows
 * are cleared and its keys still go. It leaves a note (`db.deleteAtStart`); before anything opens or looks at the file
 * again the file is deleted, and only then the note and what was known about the old file go. Review of 0588066: this
 * holds for ANY note, also one of this app start (a person who signs in after the wipe without a restart never works
 * in the cleared file, which a later start would delete), and a note a successful delete could not remove makes the
 * next open delete again before it removes the note. Only the wipe's own fallback, which clears the rows, skips it.
 * The file or the note cannot be removed → nothing is opened (the storage message), tried again at the next open.
 */
const DELETE_AT_START = 'db.deleteAtStart';
/** true only while the wipe's own fallback clears the rows of a file that could not be deleted */
let wipeFallback = false;
/** review of 0588066: the note could not be read at this start — nothing is decided about the key at this start */
let noteUnknownThisStart = false;
async function leftoverNote(): Promise<string | null> {
  if (!kv) return null;
  try {
    return await kv.getItem(DELETE_AT_START);
  } catch (e) {
    noteUnknownThisStart = true;
    throw e;
  }
}
async function deleteLeftoverFile(): Promise<void> {
  const note = await leftoverNote();
  if (note === null || wipeFallback) return;
  try {
    await SQLite.deleteDatabaseAsync(DB_NAME);
  } catch (e) {
    if (!/not found|does not exist|no such file/i.test(String((e as Error)?.message ?? e))) throw e; // gone already: fine
  }
  // strict: while the note cannot be removed, no new file is made (the next start would delete it with new work)
  if (!kv) throw new Error('The note of the wipe cannot be removed');
  // the keys belong to the deleted file (no new file is made while a note is there)
  await secure.remove(KEYS.dbKey).catch(() => undefined);
  await secure.remove(KEYS.dbKeyCopy).catch(() => undefined);
  await kv.removeItem(DELETE_AT_START);
  await deviceSet(KEY_CHECK, null);
  await deviceSet(KEY_COPY, null);
  await deviceSet(KEY_MISSING_AT, null);
  await noteUnreadableStarts(0);
  await noteKeyGoneStarts(0);
}

async function open(): Promise<SQLite.SQLiteDatabase> {
  try {
    await deleteLeftoverFile();
  } catch (e) {
    throw withKind(e, 'OTHER'); // never counted as a key that is gone or a file that cannot be read
  }
  let key: string;
  let fromCopy = false;
  try {
    ({ key, fromCopy } = await getKey());
  } catch (e) {
    // Round 6b: KEY_GONE only when the key store said "no such entry", the file holds something and the app is in the
    // foreground (phone unlocked); a key missing with any doubt is KEY_MISSING.
    throw withKind(e, e instanceof DatabaseKeyMissingError ? (e.sure && inForeground() && !noteUnknownThisStart ? 'KEY_GONE' : 'KEY_MISSING') : 'KEY_STORE');
  }
  const db = serializeTransactions(await SQLite.openDatabaseAsync(DB_NAME));
  const stage = { migrating: false };
  try {
    await prepare(db, key, stage);
  } catch (e) {
    // Round 5 (6): a file that cannot be read is closed again, so it can be deleted (a reset) and opened later.
    await db.closeAsync().catch(() => undefined);
    throw withKind(e, stage.migrating || !isUnreadableFileError(e) ? 'OTHER' : await unreadableKind(key));
  }
  // Review of 5f6e767 (copy 2): the copy opened the file — only now does it become the first entry again (a copy that
  // could not be checked against db.keyCheck is never written there untested). A failed write: the copy is read
  // again at the next start.
  const firstWritten = fromCopy ? await secure.set(KEYS.dbKey, key).then(() => true, () => false) : true;
  const check = keyCheckOf(key);
  if ((await deviceGet(KEY_CHECK)) !== check) await deviceSet(KEY_CHECK, check);
  await keepKeyCopy(key);
  // the open worked: a mark of a missing first entry is old (e.g. a new key was made over an empty file). Review of
  // ea7b10e (1a): not when the copy opened it and the first entry could not be written — then the mark stays, so the
  // next start reads the copy at once (cleared, every second start failed).
  if (firstWritten) await clearKeyMissingMark();
  return db;
}

async function unreadableKind(key: string): Promise<OpenFailureKind> {
  const known = await deviceGet(KEY_CHECK);
  if (!known) return 'KEY_NOT_KNOWN';
  return known === keyCheckOf(key) ? 'UNREADABLE_FILE' : 'KEY_CHANGED';
}

async function prepare(db: SQLite.SQLiteDatabase, key: string, stage: { migrating: boolean }): Promise<SQLite.SQLiteDatabase> {
  // Must be the first statement on the connection. Hex key, so no quoting issues.
  await db.execAsync(`PRAGMA key = "x'${key}'";`);
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;
  stage.migrating = true;
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version]!;
    const next = version + 1;
    // Round 6 (2): the version number is set in the SAME transaction as the migration, so a kill can never leave a
    // migration done without its number (it would run again and fail for good).
    await db.withTransactionAsync(async () => {
      try {
        await db.execAsync(sql);
      } catch (e) {
        // Phones an older build left in that state: every column the migration adds is there → it was done.
        if (!(await migrationAlreadyDone(db, sql, e))) throw e;
      }
      await db.execAsync(`PRAGMA user_version = ${next}`);
    });
    version = next;
  }
  return db;
}

/** The columns `ALTER TABLE t ADD COLUMN c` steps of a migration add. */
export function addedColumns(sql: string): { table: string; column: string }[] {
  return [...sql.matchAll(/ALTER\s+TABLE\s+"?(\w+)"?\s+ADD\s+(?:COLUMN\s+)?"?(\w+)"?/gi)].map((m) => ({ table: m[1]!, column: m[2]! }));
}

/**
 * Round 6 (2): an older build set the version number after the migration's transaction; a kill in between left the
 * migration done (it ran in one transaction: all of it or nothing) without its number, and running it again stops at
 * "duplicate column name". Done when that is the error and every column the migration adds exists.
 */
async function migrationAlreadyDone(db: SQLite.SQLiteDatabase, sql: string, e: unknown): Promise<boolean> {
  const msg = e instanceof Error ? e.message : String(e);
  if (!/duplicate column name/i.test(msg)) return false;
  const cols = addedColumns(sql);
  if (!cols.length) return false;
  for (const { table, column } of cols) {
    const info = await db.getAllAsync<{ name: string }>(`PRAGMA table_info("${table}")`);
    if (!info.some((c) => String(c.name).toLowerCase() === column.toLowerCase())) return false;
  }
  return true;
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
 * Round 6 (1): app starts in a row in which the database file itself could not be read (UNREADABLE_FILE; at most one
 * counted per app start, kept across starts; 0 after an open that worked and after the file was deleted). Listeners
 * hear every change; the app offers a reset to the person after a few — never by itself.
 */
const UNREADABLE_STARTS = 'db.unreadableStarts';
let unreadableStarts: number | null = null; // not read yet
let countedThisStart = false;
const openListeners = new Set<(failures: number) => void>();
export function databaseOpenFailures(): number {
  return unreadableStarts ?? 0;
}
export function onDatabaseOpenFailures(listener: (failures: number) => void): () => void {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}
async function noteUnreadableStarts(n: number) {
  const was = unreadableStarts;
  unreadableStarts = n;
  await deviceSet(UNREADABLE_STARTS, n > 0 ? String(n) : null);
  if (was !== n) for (const l of openListeners) l(n);
}
/**
 * Round 6b: app starts in a row on which the key of an existing database file was provably gone (KEY_GONE). At most one
 * per start; any other failure (an error, a doubt) and any open that works set it to 0. A key missing while the app
 * runs in the background (a location wake) neither counts nor resets: the key store's answer there is as good, but
 * the phone may never come to the foreground between two such wakes.
 */
const KEY_GONE_STARTS = 'db.keyGoneStarts';
/**
 * Review of b55c2cf (B): the phone's uptime at the last counted start, and whether a later counted start saw a LOWER
 * one — that proves the phone was restarted since the first counted start (a key store that is merely stuck until the
 * next restart does not lead to the offer). No boot time is calculated: only two uptimes are compared.
 */
const KEY_GONE_UPTIME = 'db.keyGoneUptime';
const KEY_GONE_RESTARTED = 'db.keyGoneRestarted';
let keyGoneStarts: number | null = null;
let keyGoneRestarted = false;
let keyGoneCountedThisStart = false;
const keyGoneListeners = new Set<(starts: number, restartSeen: boolean) => void>();
export function databaseKeyGoneStarts(): number {
  return keyGoneStarts ?? 0;
}
/** Review of b55c2cf (B): the phone was restarted since the first counted start. */
export function databaseKeyGoneRestartSeen(): boolean {
  return (keyGoneStarts ?? 0) > 0 && keyGoneRestarted;
}
export function onDatabaseKeyGoneStarts(listener: (starts: number, restartSeen: boolean) => void): () => void {
  keyGoneListeners.add(listener);
  return () => keyGoneListeners.delete(listener);
}
/** The phone's uptime (ms; restarts at 0 with the phone), null when it cannot be read. Replaceable in tests. */
let readUptime = async (): Promise<number | null> => {
  try {
    const up = typeof Device.getUptimeAsync === 'function' ? await Device.getUptimeAsync() : null;
    return typeof up === 'number' && Number.isFinite(up) ? up : null;
  } catch {
    return null;
  }
};
export function setUptimeForTests(read: () => Promise<number | null>) {
  readUptime = read;
}
async function noteKeyGoneStarts(n: number, restarted = false) {
  const was = keyGoneStarts;
  const wasRestarted = keyGoneRestarted;
  keyGoneStarts = n;
  keyGoneRestarted = n > 0 && restarted;
  await deviceSet(KEY_GONE_STARTS, n > 0 ? String(n) : null);
  if (n === 0) {
    await deviceSet(KEY_GONE_UPTIME, null);
    await deviceSet(KEY_GONE_RESTARTED, null);
  }
  if (was !== n || wasRestarted !== keyGoneRestarted) for (const l of keyGoneListeners) l(n, keyGoneRestarted);
}
/** One more counted start: its uptime is kept; one lower than the last kept one proves a restart since. */
async function countKeyGoneStart() {
  const before = keyGoneStarts ?? (Number(await deviceGet(KEY_GONE_STARTS)) || 0);
  const up = await readUptime();
  const kept = before > 0 ? await deviceGet(KEY_GONE_UPTIME) : null;
  const restartedBefore = before > 0 && (keyGoneRestarted || (await deviceGet(KEY_GONE_RESTARTED)) === '1');
  const restarted = restartedBefore || (up !== null && kept !== null && Number.isFinite(Number(kept)) && up < Number(kept));
  if (before === 0) await deviceSet(KEY_GONE_UPTIME, null);
  if (up !== null) await deviceSet(KEY_GONE_UPTIME, String(up));
  await deviceSet(KEY_GONE_RESTARTED, restarted ? '1' : null);
  await noteKeyGoneStarts(before + 1, restarted);
}
async function noteKeyGone(e: unknown) {
  const kind = openFailureKind(e);
  if (kind === 'KEY_MISSING' && e instanceof DatabaseKeyMissingError && e.sure) return; // background: as it is
  if (kind !== 'KEY_GONE') {
    if (keyGoneStarts !== 0) await noteKeyGoneStarts(0);
    return;
  }
  if (keyGoneCountedThisStart) return;
  keyGoneCountedThisStart = true;
  await countKeyGoneStart();
}

/**
 * Review of b55c2cf (A): a start without a session (a restored iPhone: the database file came back, its key and the
 * tokens did not) never opens the database — so the key that is gone was never seen. Such a start checks only this,
 * when the file was opened with a key before (db.keyCheck): the key store answers "no such entry" (no error), the app
 * is in the foreground, and the file holds something → counted like KEY_GONE. Nothing is opened with a key and no key
 * is made. Any error or doubt sets the count to 0; a key that is there too. In the background nothing is decided: the
 * check waits for the app to come to the front (checkDatabaseKeyIfWaiting).
 */
let keyCheckWaits = false;
export async function checkDatabaseKeyWithoutOpening(): Promise<void> {
  keyCheckWaits = false;
  if (dbPromise || destroying || keyGoneCountedThisStart || noteUnknownThisStart) return;
  // review of ea7b10e (1b): a file a wipe could not delete is deleted first; nothing is decided while it is there
  try {
    await deleteLeftoverFile();
  } catch {
    if (keyGoneStarts !== 0) await noteKeyGoneStarts(0);
    return;
  }
  if (!(await deviceGet(KEY_CHECK))) return; // never opened with a key: nothing that could be lost
  if (!inForeground()) {
    keyCheckWaits = true;
    return;
  }
  let key: string | null;
  try {
    key = await secure.get(KEYS.dbKey);
  } catch {
    if (keyGoneStarts !== 0) await noteKeyGoneStarts(0); // the key store answered with an error: a doubt
    return;
  }
  if (key) {
    await clearKeyMissingMark();
    if (keyGoneStarts !== 0) await noteKeyGoneStarts(0);
    return;
  }
  // the second copy: waits for a later start; restores the first entry when it is this file's key
  let copy: CopyResult;
  try {
    copy = await keyFromCopy();
  } catch {
    if (keyGoneStarts !== 0) await noteKeyGoneStarts(0);
    return;
  }
  if (copy.state !== 'NONE') {
    // checked against db.keyCheck (always known here): the first entry is written again without opening the file
    if (copy.state === 'FOUND' && copy.checked) {
      // review of ea7b10e (1a): the mark goes only when the first entry was written
      if (await secure.set(KEYS.dbKey, copy.key).then(() => true, () => false)) await clearKeyMissingMark();
    }
    if (keyGoneStarts !== 0) await noteKeyGoneStarts(0);
    return;
  }
  const content = await databaseFileContent();
  if (content !== 'CONTENT' || !inForeground()) {
    if (content !== 'CONTENT' && keyGoneStarts !== 0) await noteKeyGoneStarts(0);
    if (content === 'CONTENT') keyCheckWaits = true;
    return;
  }
  if (dbPromise || keyGoneCountedThisStart) return;
  keyGoneCountedThisStart = true;
  await countKeyGoneStart();
}
/** The app came to the front: the check of a start in the background is done now. */
export async function checkDatabaseKeyIfWaiting(): Promise<void> {
  if (keyCheckWaits) await checkDatabaseKeyWithoutOpening();
}
async function noteOpenFailed(e: unknown) {
  await noteKeyGone(e);
  if (openFailureKind(e) !== 'UNREADABLE_FILE' || countedThisStart) return;
  countedThisStart = true;
  const before = unreadableStarts ?? (Number(await deviceGet(UNREADABLE_STARTS)) || 0);
  await noteUnreadableStarts(before + 1);
}
/** Test helper: what a new start of the app (a new process) forgets; the file stays (closed). */
export async function newAppStartForTests() {
  const pending = dbPromise;
  dbPromise = null;
  const db = pending ? await pending.catch(() => null) : null;
  await db?.closeAsync().catch(() => undefined);
  countedThisStart = false;
  unreadableStarts = null;
  keyGoneCountedThisStart = false;
  keyGoneStarts = null;
  keyGoneRestarted = false;
  keyCheckWaits = false;
  noteUnknownThisStart = false;
  thisStart = newStartId();
}

/** Internal: open (or join the open of) the database, ignoring the sign-in lock. */
function openShared(): Promise<SQLite.SQLiteDatabase> {
  if (destroying) {
    const gate = destroying;
    return gate.then(() => openShared());
  }
  dbPromise ??= open().then(
    async (db) => {
      if (unreadableStarts !== 0) await noteUnreadableStarts(0);
      if (keyGoneStarts !== 0) await noteKeyGoneStarts(0);
      return db;
    },
    async (e) => {
      dbPromise = null;
      await noteOpenFailed(e).catch(() => undefined);
      throw e;
    },
  );
  return dbPromise;
}

/**
 * Round 6 (1c): one more open, directly before a confirmed reset. Opens → nothing is deleted (the count goes to 0).
 * Fails → its kind says whether the file itself is unreadable, or its key provably gone (only then may it be deleted).
 */
export async function tryOpenAgain(): Promise<{ opened: true } | { opened: false; kind: OpenFailureKind }> {
  try {
    await openShared();
    return { opened: true };
  } catch (e) {
    return { opened: false, kind: openFailureKind(e) };
  }
}

/** Logout / revoked device: remove all local tenant data. */
export async function wipeDatabase(): Promise<void> {
  // Also used as the fallback when the file could not be deleted, so it ignores the sign-in lock.
  // Review H1: every table the migrations created (read from sqlite_master), so a new table (gps_samples …) can
  // never be forgotten. SQLite's own tables (sqlite_sequence …) are left alone.
  // Review of 0588066: a file a wipe could not delete (a note) — deleted now if it can be; otherwise its rows are
  // cleared on a connection of its own that is closed again, so the next open deletes it before anyone works in it.
  if ((await leftoverNote()) !== null) {
    try {
      await deleteLeftoverFile();
      return; // gone: nothing to clear
    } catch {
      // still there: clear its rows
    }
    wipeFallback = true;
    try {
      const db = await openShared();
      await clearRows(db);
    } finally {
      wipeFallback = false;
      const pending = dbPromise;
      dbPromise = null;
      const db = pending ? await pending.catch(() => null) : null;
      await db?.closeAsync().catch(() => undefined);
    }
    return;
  }
  await clearRows(await openShared());
}
async function clearRows(db: SQLite.SQLiteDatabase) {
  await db.withTransactionAsync(async () => {
    for (const t of await userTables(db)) await db.execAsync(`DELETE FROM "${t}";`);
  });
}
/** Review of 0588066: an error of opening the database (any kind), e.g. to show the storage message after a sign-in. */
export function isDatabaseOpenFailure(e: unknown): boolean {
  return e !== null && typeof e === 'object' && kinds.has(e);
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
      try {
        await SQLite.deleteDatabaseAsync(DB_NAME);
      } catch (e) {
        // review of ea7b10e (1b): the next app start deletes it before anything opens it (deleteLeftoverFile)
        await deviceSet(DELETE_AT_START, thisStart);
        throw e;
      }
      // review of 0588066: a note that cannot be removed stays — the next open deletes again (nothing there) and
      // removes it, or opens nothing
      await deviceSet(DELETE_AT_START, null);
      // Review of 5f6e767 (copy 3): each key on its own — a removal that fails does not stop the rest (the file is
      // gone: a key left behind only opens the next, empty file, or is replaced by a new one).
      await secure.remove(KEYS.dbKey).catch(() => undefined);
      await secure.remove(KEYS.dbKeyCopy).catch(() => undefined);
      await deviceSet(KEY_CHECK, null);
      await deviceSet(KEY_COPY, null);
      await deviceSet(KEY_MISSING_AT, null);
      await noteUnreadableStarts(0); // a new file comes with the next open
      await noteKeyGoneStarts(0);
    } finally {
      destroying = null;
    }
  })();
  return destroying;
}
