import type { SQLiteDatabase } from 'expo-sqlite';
import { SYNCED_HISTORY, type CursorStore, type OutboxOperation, type OutboxStore, type PullDataset } from '../sync/types';
import { queueChanged } from '../unsent';
import type { FileRefStore, LocalFileRef } from '../fieldwork/files';
import type { BackgroundSample } from '../native/types';
import { EMPTY_STATE, type BufferState, type SampleRange, type SampleStore, type StoredSample } from '../tracking/buffer';

type Row = {
  operation_id: string; seq: number; entity: string; entity_id: string; op: string; action: string | null;
  payload: string; base_version: number | null; depends_on: string | null; status: string; attempts: number;
  last_error_code: string | null; last_error_message: string | null; last_error_details: string | null; next_attempt_at: number;
  server_record: string | null; resolution: string | null; client_time: string; created_at: number; updated_at: number;
  local_change?: string | null;
};

const COLS: Record<keyof OutboxOperation, string> = {
  operationId: 'operation_id', seq: 'seq', entity: 'entity', entityId: 'entity_id', op: 'op', action: 'action',
  payload: 'payload', baseVersion: 'base_version', dependsOn: 'depends_on', status: 'status', attempts: 'attempts',
  lastErrorCode: 'last_error_code', lastErrorMessage: 'last_error_message', lastErrorDetails: 'last_error_details', nextAttemptAt: 'next_attempt_at',
  serverRecord: 'server_record', resolution: 'resolution', clientTime: 'client_time', createdAt: 'created_at', updatedAt: 'updated_at',
  localChange: 'local_change',
};

/** Details are informational: a damaged value must never make the outbox unreadable. */
function parseJson(v: string | null): Record<string, unknown> | null {
  if (!v) return null;
  try {
    const o = JSON.parse(v) as unknown;
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function fromRow(r: Row): OutboxOperation {
  return {
    operationId: r.operation_id, seq: r.seq, entity: r.entity as OutboxOperation['entity'], entityId: r.entity_id,
    op: r.op as OutboxOperation['op'], action: r.action, payload: JSON.parse(r.payload), baseVersion: r.base_version,
    dependsOn: r.depends_on, status: r.status as OutboxOperation['status'], attempts: r.attempts,
    lastErrorCode: r.last_error_code, lastErrorMessage: r.last_error_message, lastErrorDetails: parseJson(r.last_error_details), nextAttemptAt: r.next_attempt_at,
    serverRecord: r.server_record ? JSON.parse(r.server_record) : null, resolution: r.resolution as OutboxOperation['resolution'],
    clientTime: r.client_time, createdAt: r.created_at, updatedAt: r.updated_at, localChange: parseJson(r.local_change ?? null),
  };
}

function toDb(key: keyof OutboxOperation, value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (key === 'payload' || key === 'serverRecord' || key === 'lastErrorDetails' || key === 'localChange') return JSON.stringify(value);
  return value as string | number;
}

/** SYNCED ops kept as history (Activity, USE_EXISTING look-ups); unsynced ops are never limited. */
export { SYNCED_HISTORY };

export class SqliteOutboxStore implements OutboxStore {
  constructor(private readonly db: () => Promise<SQLiteDatabase>) {}

  async insert(op: OutboxOperation) {
    const db = await this.db();
    const keys = Object.keys(COLS) as (keyof OutboxOperation)[];
    await db.runAsync(
      `INSERT INTO outbox (${keys.map((k) => COLS[k]).join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      keys.map((k) => toDb(k, op[k])),
    );
    queueChanged();
  }
  async get(id: string) {
    const db = await this.db();
    const r = await db.getFirstAsync<Row>('SELECT * FROM outbox WHERE operation_id = ?', [id]);
    return r ? fromRow(r) : null;
  }
  async update(id: string, patch: Partial<OutboxOperation>) {
    const keys = (Object.keys(patch) as (keyof OutboxOperation)[]).filter((k) => k !== 'operationId' && k in COLS);
    if (!keys.length) return;
    const db = await this.db();
    await db.runAsync(
      `UPDATE outbox SET ${keys.map((k) => `${COLS[k]} = ?`).join(', ')} WHERE operation_id = ?`,
      [...keys.map((k) => toDb(k, patch[k])), id],
    );
    queueChanged();
  }
  async remove(id: string) {
    const db = await this.db();
    await db.runAsync('DELETE FROM outbox WHERE operation_id = ?', [id]);
    queueChanged();
  }
  async listUnsyncedFor(entityId: string) {
    const db = await this.db();
    return (await db.getAllAsync<Row>("SELECT * FROM outbox WHERE entity_id = ? AND status <> 'SYNCED' ORDER BY seq", [entityId])).map(fromRow);
  }
  /** Is anything of this entity not on the server yet, whatever its state (waiting, refused, needs the person)? */
  async anyUnsynced(entity: string): Promise<boolean> {
    const db = await this.db();
    return !!(await db.getFirstAsync<{ one: number }>("SELECT 1 AS one FROM outbox WHERE entity = ? AND status <> 'SYNCED' LIMIT 1", [entity]));
  }
  async listQueued() {
    const db = await this.db();
    return (await db.getAllAsync<Row>("SELECT * FROM outbox WHERE status = 'QUEUED' ORDER BY seq")).map(fromRow);
  }
  /**
   * Review H7: EVERY op not on the server yet (no limit — nothing unsynced may disappear from counts, dependencies,
   * the Sync centre or the logout warning), plus the newest SYNCED ops as history. Newest first.
   */
  async listAll() {
    const db = await this.db();
    return (
      await db.getAllAsync<Row>(
        `SELECT * FROM outbox WHERE status <> 'SYNCED'
         UNION ALL SELECT * FROM (SELECT * FROM outbox WHERE status = 'SYNCED' ORDER BY seq DESC LIMIT ?)
         ORDER BY seq DESC`,
        [SYNCED_HISTORY],
      )
    ).map(fromRow);
  }
  /**
   * Review H7: deletes SYNCED ops older than `before` beyond the newest `keep`, except those an unsynced op still
   * depends on. Never touches an op that is not SYNCED. Returns how many were removed.
   */
  async pruneSynced(before: number, keep = SYNCED_HISTORY) {
    const db = await this.db();
    const r = await db.runAsync(
      `DELETE FROM outbox WHERE status = 'SYNCED' AND updated_at < ?
         AND operation_id NOT IN (SELECT depends_on FROM outbox WHERE status <> 'SYNCED' AND depends_on IS NOT NULL)
         AND operation_id NOT IN (SELECT operation_id FROM outbox WHERE status = 'SYNCED' ORDER BY seq DESC LIMIT ?)`,
      [before, keep],
    );
    return r.changes;
  }
  async nextSeq() {
    const db = await this.db();
    const r = await db.getFirstAsync<{ m: number | null }>('SELECT MAX(seq) AS m FROM outbox');
    return (r?.m ?? 0) + 1;
  }
  async resetInFlight() {
    const db = await this.db();
    const r = await db.runAsync("UPDATE outbox SET status = 'QUEUED' WHERE status = 'SYNCING'");
    return r.changes;
  }
  /**
   * Review M2: ONE statement (atomic on its own): the op and the ops that depend on it change together, so a crash can
   * never leave `depends_on` pointing at an id that no longer exists.
   */
  /** Code review 3 A: new queue places in two statements of one transaction (seq is UNIQUE: negatives in between). */
  async reorder(places: ReadonlyMap<string, number>) {
    if (!places.size) return;
    const db = await this.db();
    const ids = [...places.keys()];
    const marks = ids.map(() => '?').join(',');
    await db.runAsync(`UPDATE outbox SET seq = -seq WHERE operation_id IN (${marks})`, ids);
    for (const [id, seq] of places) await db.runAsync('UPDATE outbox SET seq = ? WHERE operation_id = ?', [seq, id]);
  }
  async rekey(oldId: string, newId: string) {
    const db = await this.db();
    await db.runAsync(
      `UPDATE outbox SET
         operation_id = CASE WHEN operation_id = ? THEN ? ELSE operation_id END,
         depends_on = CASE WHEN depends_on = ? THEN ? ELSE depends_on END
       WHERE operation_id = ? OR depends_on = ?`,
      [oldId, newId, oldId, newId, oldId, oldId],
    );
  }
}

export class SqliteCursorStore implements CursorStore {
  constructor(private readonly db: () => Promise<SQLiteDatabase>) {}
  async get(ds: PullDataset) {
    const db = await this.db();
    const r = await db.getFirstAsync<{ cursor: string | null }>('SELECT cursor FROM sync_cursors WHERE dataset = ?', [ds]);
    return r?.cursor ?? null;
  }
  async set(ds: PullDataset, cursor: string | null) {
    const db = await this.db();
    await db.runAsync('INSERT INTO sync_cursors (dataset, cursor) VALUES (?, ?) ON CONFLICT(dataset) DO UPDATE SET cursor = excluded.cursor', [ds, cursor]);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// PHASE9 §1: local file references (core/fieldwork/files.ts)
// ---------------------------------------------------------------------------------------------------------------

const FILE_COLS: Record<keyof LocalFileRef, string> = {
  id: 'id', purpose: 'purpose', parentType: 'parent_type', parentId: 'parent_id', ownerEntityId: 'owner_entity_id', localUri: 'local_uri', mime: 'mime',
  sizeBytes: 'size_bytes', sha256: 'sha256', fileName: 'file_name', capturedAt: 'captured_at', lat: 'lat', lng: 'lng',
  status: 'status', attempts: 'attempts', lastError: 'last_error', nextAttemptAt: 'next_attempt_at', serverStatus: 'server_status',
  unconfirmedTries: 'unconfirmed_tries', createdAt: 'created_at', updatedAt: 'updated_at',
};

function fileFromRow(r: Record<string, unknown>): LocalFileRef {
  const out = {} as Record<string, unknown>;
  for (const [k, c] of Object.entries(FILE_COLS)) out[k] = r[c] ?? null;
  out.unconfirmedTries = typeof r.unconfirmed_tries === 'number' ? r.unconfirmed_tries : 0; // round 5 (8): null = 0
  return out as LocalFileRef;
}

export class SqliteFileRefStore implements FileRefStore {
  constructor(private readonly db: () => Promise<SQLiteDatabase>) {}
  async insert(f: LocalFileRef) {
    const d = await this.db();
    const keys = Object.keys(FILE_COLS) as (keyof LocalFileRef)[];
    await d.runAsync(
      `INSERT INTO files (${keys.map((k) => FILE_COLS[k]).join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      keys.map((k) => (k === 'unconfirmedTries' ? (f.unconfirmedTries ?? 0) : ((f[k] ?? null) as string | number | null))),
    );
    queueChanged();
  }
  async get(id: string) {
    const d = await this.db();
    const r = await d.getFirstAsync<Record<string, unknown>>('SELECT * FROM files WHERE id = ?', [id]);
    return r ? fileFromRow(r) : null;
  }
  async update(id: string, patch: Partial<LocalFileRef>) {
    const keys = (Object.keys(patch) as (keyof LocalFileRef)[]).filter((k) => k !== 'id' && FILE_COLS[k]);
    if (!keys.length) return;
    const d = await this.db();
    await d.runAsync(`UPDATE files SET ${keys.map((k) => `${FILE_COLS[k]} = ?`).join(', ')} WHERE id = ?`, [
      ...keys.map((k) => (patch[k] ?? null) as string | number | null),
      id,
    ]);
    queueChanged();
  }
  async listAll() {
    const d = await this.db();
    return (await d.getAllAsync<Record<string, unknown>>('SELECT * FROM files ORDER BY created_at, rowid')).map(fileFromRow);
  }
  async remove(id: string) {
    const d = await this.db();
    await d.runAsync('DELETE FROM files WHERE id = ?', [id]);
    queueChanged();
  }
  async resetInFlight() {
    const d = await this.db();
    const r = await d.runAsync("UPDATE files SET status = 'PENDING_UPLOAD', attempts = attempts + 1 WHERE status = 'UPLOADING'");
    return r.changes;
  }
}

// ---- PHASE10 §2.2: GPS buffer (`gps_samples`, encrypted DB) ----

type SampleRow = { id: number; t: string; lat: number; lng: number; acc: number | null; speed: number | null; heading: number | null; is_mock: number; battery: number | null; provider: string; sent_at?: number | null };
const sampleOf = (r: SampleRow): StoredSample => ({
  id: r.id, t: r.t, lat: r.lat, lng: r.lng, acc: r.acc, speed: r.speed, heading: r.heading, isMock: !!r.is_mock, battery: r.battery,
  provider: r.provider as BackgroundSample['provider'], sentAt: r.sent_at ?? null,
});
const BUFFER_STATE_KEY = 'gps.buffer';

export class SqliteSampleStore implements SampleStore {
  constructor(private readonly db: () => Promise<SQLiteDatabase>) {}
  async append(samples: readonly BackgroundSample[]) {
    const db = await this.db();
    await db.withTransactionAsync(async () => {
      for (const s of samples) {
        await db.runAsync('INSERT INTO gps_samples (t, lat, lng, acc, speed, heading, is_mock, battery, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
          s.t, s.lat, s.lng, s.acc, s.speed, s.heading, s.isMock ? 1 : 0, s.battery, s.provider,
        ]);
      }
    });
  }
  // Code review H1 #6: points inside a held range (a day waiting for its check-in / correction) stay (t: ISO, UTC 'Z').
  private static heldSql(held?: readonly SampleRange[]): { sql: string; args: (string | number)[] } {
    const r = SqliteSampleStore.rangesSql(held);
    return r ? { sql: ` AND NOT ${r.sql}`, args: r.args } : { sql: '', args: [] };
  }
  /** The ranges as one condition (time, and id after `afterId` / up to `untilId` when given — sampleInRange). */
  private static rangesSql(ranges?: readonly SampleRange[]): { sql: string; args: (string | number)[] } | null {
    if (!ranges?.length) return null;
    const parts = ranges.map((h) => `(t >= ?${h.until === null ? '' : ' AND t < ?'}${h.afterId == null ? '' : ' AND id > ?'}${h.untilId == null ? '' : ' AND id <= ?'})`);
    const args = ranges.flatMap((h) => [h.from, ...(h.until === null ? [] : [h.until]), ...(h.afterId == null ? [] : [h.afterId]), ...(h.untilId == null ? [] : [h.untilId])]);
    return { sql: `(${parts.join(' OR ')})`, args };
  }
  async removeInRanges(ranges: readonly SampleRange[], keep: readonly number[] = []) {
    const r = SqliteSampleStore.rangesSql(ranges);
    if (!r) return 0;
    const notIn = keep.length ? ` AND id NOT IN (${keep.map(() => '?').join(',')})` : '';
    return (await (await this.db()).runAsync(`DELETE FROM gps_samples WHERE sent_at IS NULL${notIn} AND ${r.sql}`, [...keep, ...r.args])).changes;
  }
  async newestId() {
    const r = await (await this.db()).getFirstAsync<{ n: number | null }>("SELECT MAX(seq) AS n FROM sqlite_sequence WHERE name = 'gps_samples'");
    return r?.n ?? null;
  }
  async count(held?: readonly SampleRange[]) {
    const h = SqliteSampleStore.heldSql(held);
    const r = await (await this.db()).getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM gps_samples WHERE sent_at IS NULL${h.sql}`, h.args);
    return r?.n ?? 0;
  }
  async oldest(limit: number, held?: readonly SampleRange[]) {
    const h = SqliteSampleStore.heldSql(held);
    return (await (await this.db()).getAllAsync<SampleRow>(`SELECT * FROM gps_samples WHERE sent_at IS NULL${h.sql} ORDER BY id LIMIT ?`, [...h.args, limit])).map(sampleOf);
  }
  async markSent(ids: readonly number[], at: number) {
    const db = await this.db();
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      await db.runAsync(`UPDATE gps_samples SET sent_at = ? WHERE id IN (${part.map(() => '?').join(',')})`, [at, ...part]);
    }
  }
  async pruneSent(before: number) {
    const r = await (await this.db()).runAsync('DELETE FROM gps_samples WHERE sent_at IS NOT NULL AND sent_at < ?', [before]);
    return r.changes;
  }
  async byIds(ids: readonly number[]) {
    if (!ids.length) return [];
    const out: StoredSample[] = [];
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      out.push(...(await (await this.db()).getAllAsync<SampleRow>(`SELECT * FROM gps_samples WHERE id IN (${part.map(() => '?').join(',')}) ORDER BY id`, [...part])).map(sampleOf));
    }
    return out;
  }
  async remove(ids: readonly number[]) {
    const db = await this.db();
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      await db.runAsync(`DELETE FROM gps_samples WHERE id IN (${part.map(() => '?').join(',')})`, [...part]);
    }
  }
  async dropOldest(n: number, keep: readonly number[]) {
    const db = await this.db();
    const notIn = keep.length ? `WHERE id NOT IN (${keep.map(() => '?').join(',')})` : '';
    const notInUnsent = notIn ? `${notIn} AND sent_at IS NULL` : 'WHERE sent_at IS NULL';
    const r = await db.runAsync(`DELETE FROM gps_samples WHERE id IN (SELECT id FROM gps_samples ${notInUnsent} ORDER BY id LIMIT ?)`, [...keep, n]);
    return r.changes;
  }
  async getState(): Promise<BufferState> {
    const r = await (await this.db()).getFirstAsync<{ value: string }>('SELECT value FROM session_vault WHERE key = ?', [BUFFER_STATE_KEY]);
    if (!r) return { ...EMPTY_STATE };
    try {
      return { ...EMPTY_STATE, ...(JSON.parse(r.value) as Partial<BufferState>) };
    } catch {
      return { ...EMPTY_STATE };
    }
  }
  async setState(s: BufferState) {
    await (await this.db()).runAsync('INSERT OR REPLACE INTO session_vault (key, value) VALUES (?, ?)', [BUFFER_STATE_KEY, JSON.stringify(s)]);
  }
  async since(iso: string, limit: number) {
    return (await (await this.db()).getAllAsync<SampleRow>('SELECT * FROM (SELECT * FROM gps_samples WHERE t >= ? ORDER BY id DESC LIMIT ?) ORDER BY id', [iso, limit])).map(sampleOf);
  }
}
