import type { SQLiteDatabase } from 'expo-sqlite';
import type { CursorStore, OutboxOperation, OutboxStore, PullDataset } from '../sync/types';
import type { FileRefStore, LocalFileRef } from '../fieldwork/files';

type Row = {
  operation_id: string; seq: number; entity: string; entity_id: string; op: string; action: string | null;
  payload: string; base_version: number | null; depends_on: string | null; status: string; attempts: number;
  last_error_code: string | null; last_error_message: string | null; last_error_details: string | null; next_attempt_at: number;
  server_record: string | null; resolution: string | null; client_time: string; created_at: number; updated_at: number;
};

const COLS: Record<keyof OutboxOperation, string> = {
  operationId: 'operation_id', seq: 'seq', entity: 'entity', entityId: 'entity_id', op: 'op', action: 'action',
  payload: 'payload', baseVersion: 'base_version', dependsOn: 'depends_on', status: 'status', attempts: 'attempts',
  lastErrorCode: 'last_error_code', lastErrorMessage: 'last_error_message', lastErrorDetails: 'last_error_details', nextAttemptAt: 'next_attempt_at',
  serverRecord: 'server_record', resolution: 'resolution', clientTime: 'client_time', createdAt: 'created_at', updatedAt: 'updated_at',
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
    clientTime: r.client_time, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

function toDb(key: keyof OutboxOperation, value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (key === 'payload' || key === 'serverRecord' || key === 'lastErrorDetails') return JSON.stringify(value);
  return value as string | number;
}

export class SqliteOutboxStore implements OutboxStore {
  constructor(private readonly db: () => Promise<SQLiteDatabase>) {}

  async insert(op: OutboxOperation) {
    const db = await this.db();
    const keys = Object.keys(COLS) as (keyof OutboxOperation)[];
    await db.runAsync(
      `INSERT INTO outbox (${keys.map((k) => COLS[k]).join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      keys.map((k) => toDb(k, op[k])),
    );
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
  }
  async remove(id: string) {
    const db = await this.db();
    await db.runAsync('DELETE FROM outbox WHERE operation_id = ?', [id]);
  }
  async listUnsyncedFor(entityId: string) {
    const db = await this.db();
    return (await db.getAllAsync<Row>("SELECT * FROM outbox WHERE entity_id = ? AND status <> 'SYNCED' ORDER BY seq", [entityId])).map(fromRow);
  }
  async listQueued() {
    const db = await this.db();
    return (await db.getAllAsync<Row>("SELECT * FROM outbox WHERE status = 'QUEUED' ORDER BY seq")).map(fromRow);
  }
  async listAll() {
    const db = await this.db();
    return (await db.getAllAsync<Row>('SELECT * FROM outbox ORDER BY seq DESC LIMIT 500')).map(fromRow);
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
  createdAt: 'created_at', updatedAt: 'updated_at',
};

function fileFromRow(r: Record<string, unknown>): LocalFileRef {
  const out = {} as Record<string, unknown>;
  for (const [k, c] of Object.entries(FILE_COLS)) out[k] = r[c] ?? null;
  return out as LocalFileRef;
}

export class SqliteFileRefStore implements FileRefStore {
  constructor(private readonly db: () => Promise<SQLiteDatabase>) {}
  async insert(f: LocalFileRef) {
    const d = await this.db();
    const keys = Object.keys(FILE_COLS) as (keyof LocalFileRef)[];
    await d.runAsync(
      `INSERT INTO files (${keys.map((k) => FILE_COLS[k]).join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      keys.map((k) => (f[k] ?? null) as string | number | null),
    );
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
  }
  async listAll() {
    const d = await this.db();
    return (await d.getAllAsync<Record<string, unknown>>('SELECT * FROM files ORDER BY created_at')).map(fileFromRow);
  }
  async remove(id: string) {
    const d = await this.db();
    await d.runAsync('DELETE FROM files WHERE id = ?', [id]);
  }
  async resetInFlight() {
    const d = await this.db();
    const r = await d.runAsync("UPDATE files SET status = 'PENDING_UPLOAD' WHERE status = 'UPLOADING'");
    return r.changes;
  }
}
