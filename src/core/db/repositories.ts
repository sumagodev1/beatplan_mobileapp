import type { SQLiteDatabase } from 'expo-sqlite';
import type { Attendance, Customer, MasterValue, Visit, WithSync } from './models';
import type { PublishedForm } from '../api/contracts';
import type { ApprovalDetail, ApprovalSummary, InboxBox } from '../approvals';
import type { LocalApplier, OutboxOperation, PullChange, PullDataset, PushResult, SyncEntity, SyncStatus } from '../sync/types';

type Db = () => Promise<SQLiteDatabase>;
type R = Record<string, unknown>;

/** Latest outbox status for an entity; no outbox row => it came from the server => SYNCED. */
const SYNC_STATUS_SQL = (alias: string) =>
  `COALESCE((SELECT o.status FROM outbox o WHERE o.entity_id = ${alias}.id ORDER BY o.seq DESC LIMIT 1), 'SYNCED') AS sync_status`;

const num = (v: unknown) => (typeof v === 'number' ? v : v == null ? null : Number(v));
const str = (v: unknown) => (v == null ? null : String(v));

export function customerFromRow(r: R): WithSync<Customer> {
  return {
    id: String(r.id), code: str(r.code), name: String(r.name), phone: str(r.phone), category: str(r.category),
    address: str(r.address), lat: num(r.lat), lng: num(r.lng), version: num(r.version), syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED',
  };
}
export function visitFromRow(r: R): WithSync<Visit> {
  return {
    id: String(r.id), customerId: String(r.customer_id), plannedDate: String(r.planned_date), sequence: num(r.sequence),
    status: String(r.status), outcome: str(r.outcome), notes: str(r.notes), missedReason: str(r.missed_reason),
    checkInAt: str(r.check_in_at), checkInLat: num(r.check_in_lat), checkInLng: num(r.check_in_lng),
    completedAt: str(r.completed_at), version: num(r.version), syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED',
  };
}
export function attendanceFromRow(r: R): WithSync<Attendance> {
  return {
    id: String(r.id), date: String(r.date), checkInAt: str(r.check_in_at), checkInLat: num(r.check_in_lat),
    checkInLng: num(r.check_in_lng), checkOutAt: str(r.check_out_at), checkOutLat: num(r.check_out_lat),
    checkOutLng: num(r.check_out_lng), version: num(r.version), syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED',
  };
}

export function createRepositories(db: Db) {
  const customers = {
    async list(search = ''): Promise<WithSync<Customer>[]> {
      const d = await db();
      const q = `%${search.trim().toLowerCase()}%`;
      const rows = await d.getAllAsync<R>(
        `SELECT c.*, ${SYNC_STATUS_SQL('c')} FROM customers c
         WHERE lower(c.name) LIKE ? OR lower(coalesce(c.code,'')) LIKE ? OR lower(coalesce(c.address,'')) LIKE ?
         ORDER BY c.name LIMIT 500`,
        [q, q, q],
      );
      return rows.map(customerFromRow);
    },
    async get(id: string) {
      const d = await db();
      const r = await d.getFirstAsync<R>(`SELECT c.*, ${SYNC_STATUS_SQL('c')} FROM customers c WHERE c.id = ?`, [id]);
      return r ? customerFromRow(r) : null;
    },
    async upsert(c: Customer) {
      const d = await db();
      await d.runAsync(
        `INSERT INTO customers (id, code, name, phone, category, address, lat, lng, version, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code, name=excluded.name,
         phone=excluded.phone, category=excluded.category, address=excluded.address, lat=excluded.lat, lng=excluded.lng,
         version=excluded.version, updated_at=excluded.updated_at`,
        [c.id, c.code, c.name, c.phone, c.category, c.address, c.lat, c.lng, c.version, Date.now()],
      );
    },
  };

  const visits = {
    async listForDate(date: string): Promise<(WithSync<Visit> & { customerName: string | null; customerAddress: string | null })[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT v.*, c.name AS customer_name, c.address AS customer_address, ${SYNC_STATUS_SQL('v')}
         FROM visits v LEFT JOIN customers c ON c.id = v.customer_id WHERE v.planned_date = ? ORDER BY v.sequence`,
        [date],
      );
      return rows.map((r) => ({ ...visitFromRow(r), customerName: str(r.customer_name), customerAddress: str(r.customer_address) }));
    },
    async get(id: string) {
      const d = await db();
      const r = await d.getFirstAsync<R>(`SELECT v.*, ${SYNC_STATUS_SQL('v')} FROM visits v WHERE v.id = ?`, [id]);
      return r ? visitFromRow(r) : null;
    },
    async upsert(v: Visit) {
      const d = await db();
      await d.runAsync(
        `INSERT INTO visits (id, customer_id, planned_date, sequence, status, outcome, notes, missed_reason, check_in_at,
           check_in_lat, check_in_lng, completed_at, version, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET customer_id=excluded.customer_id, planned_date=excluded.planned_date,
           sequence=excluded.sequence, status=excluded.status, outcome=excluded.outcome, notes=excluded.notes,
           missed_reason=excluded.missed_reason, check_in_at=excluded.check_in_at, check_in_lat=excluded.check_in_lat,
           check_in_lng=excluded.check_in_lng, completed_at=excluded.completed_at, version=excluded.version, updated_at=excluded.updated_at`,
        [v.id, v.customerId, v.plannedDate, v.sequence, v.status, v.outcome, v.notes, v.missedReason, v.checkInAt,
          v.checkInLat, v.checkInLng, v.completedAt, v.version, Date.now()],
      );
    },
  };

  const attendance = {
    async forDate(date: string) {
      const d = await db();
      const r = await d.getFirstAsync<R>(`SELECT a.*, ${SYNC_STATUS_SQL('a')} FROM attendance a WHERE a.date = ?`, [date]);
      return r ? attendanceFromRow(r) : null;
    },
    async upsert(a: Attendance) {
      const d = await db();
      await d.runAsync(
        `INSERT INTO attendance (id, date, check_in_at, check_in_lat, check_in_lng, check_out_at, check_out_lat, check_out_lng, version, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET check_in_at=excluded.check_in_at, check_in_lat=excluded.check_in_lat,
         check_in_lng=excluded.check_in_lng, check_out_at=excluded.check_out_at, check_out_lat=excluded.check_out_lat,
         check_out_lng=excluded.check_out_lng, version=excluded.version, updated_at=excluded.updated_at`,
        [a.id, a.date, a.checkInAt, a.checkInLat, a.checkInLng, a.checkOutAt, a.checkOutLat, a.checkOutLng, a.version, Date.now()],
      );
    },
  };

  const masters = {
    /** Active values of a list, in order (inactive values stay stored for history but are not offered). */
    async list(listKey: string, opts: { includeInactive?: boolean } = {}): Promise<MasterValue[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT m.*, COALESCE(m.parent_code, p.code) AS resolved_parent FROM masters m
         LEFT JOIN masters p ON p.id IS NOT NULL AND p.id = m.parent_id
         WHERE m.list_key = ?${opts.includeInactive ? '' : ' AND m.active = 1'} ORDER BY m.sort, m.code`,
        [listKey],
      );
      return rows.map(masterFromRow);
    },
  };

  const terminology = {
    async all(): Promise<Record<string, Record<string, string>>> {
      const d = await db();
      const rows = await d.getAllAsync<R>('SELECT * FROM terminology');
      return Object.fromEntries(rows.map((r) => [String(r.key), JSON.parse(String(r.labels))]));
    },
  };

  /** Published forms (PHASE6 §3), stored offline; refetched when the tenant configuration version changes. */
  const forms = {
    async get(key: string): Promise<(PublishedForm & { configVersion: number | null; fetchedAt: number }) | null> {
      const d = await db();
      const r = await d.getFirstAsync<R>('SELECT * FROM forms WHERE form_key = ?', [key]);
      if (!r) return null;
      return { ...(JSON.parse(String(r.definition)) as PublishedForm), configVersion: num(r.config_version), fetchedAt: Number(r.fetched_at) };
    },
    async put(form: PublishedForm, configVersion: number | null) {
      const d = await db();
      await d.runAsync(
        'INSERT OR REPLACE INTO forms (form_key, version, definition, config_version, fetched_at) VALUES (?,?,?,?,?)',
        [form.key, form.version, JSON.stringify(form), configVersion, Date.now()],
      );
    },
    async keys(): Promise<string[]> {
      const d = await db();
      return (await d.getAllAsync<R>('SELECT form_key FROM forms ORDER BY form_key')).map((r) => String(r.form_key));
    },
    async remove(key: string) {
      const d = await db();
      await d.runAsync('DELETE FROM forms WHERE form_key = ?', [key]);
    },
  };

  /**
   * Approvals inbox cache (PHASE6 §8): the last fetched list per box and details, so the inbox opens offline and a
   * decision can be queued without network. Sync status comes from the outbox (entity_id = request id).
   */
  const approvals = {
    async list(box?: InboxBox): Promise<(ApprovalSummary & { box: InboxBox; syncStatus: SyncStatus })[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT a.*, ${SYNC_STATUS_SQL('a')} FROM approvals a ${box ? 'WHERE a.box = ?' : ''} ORDER BY a.sort_key`,
        box ? [box] : [],
      );
      return rows.map((r) => ({ ...(JSON.parse(String(r.summary)) as ApprovalSummary), box: String(r.box) as InboxBox, syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED' }));
    },
    async get(id: string): Promise<{ summary: ApprovalSummary; detail: ApprovalDetail | null; box: InboxBox; syncStatus: SyncStatus; fetchedAt: number } | null> {
      const d = await db();
      const r = await d.getFirstAsync<R>(`SELECT a.*, ${SYNC_STATUS_SQL('a')} FROM approvals a WHERE a.id = ?`, [id]);
      if (!r) return null;
      return {
        summary: JSON.parse(String(r.summary)) as ApprovalSummary,
        detail: r.detail ? (JSON.parse(String(r.detail)) as ApprovalDetail) : null,
        box: String(r.box) as InboxBox,
        syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED',
        fetchedAt: Number(r.fetched_at),
      };
    },
    /**
     * A fresh server page for a box replaces the cached one. Requests with a decision still on the phone stay (they
     * must never disappear before the server answered); their server copy is updated when it is in the page.
     */
    async replaceBox(box: InboxBox, items: ApprovalSummary[]) {
      const d = await db();
      await d.withTransactionAsync(async () => {
        const keep = new Set(items.map((i) => i.id));
        const rows = await d.getAllAsync<R>(
          `SELECT a.id FROM approvals a WHERE a.box = ? AND a.id NOT IN (SELECT entity_id FROM outbox WHERE entity = 'approval' AND status != 'SYNCED')`,
          [box],
        );
        for (const r of rows) if (!keep.has(String(r.id))) await d.runAsync('DELETE FROM approvals WHERE id = ?', [String(r.id)]);
        for (const [i, it] of items.entries()) {
          const prev = await d.getFirstAsync<R>('SELECT version, detail FROM approvals WHERE id = ?', [it.id]);
          // The detail stays while the version is the same (history unchanged); otherwise it is fetched again.
          const detail = prev && num(prev.version) === it.version ? (prev.detail as string | null) : null;
          await d.runAsync(
            'INSERT OR REPLACE INTO approvals (id, box, status, summary, detail, version, sort_key, fetched_at) VALUES (?,?,?,?,?,?,?,?)',
            [it.id, box, it.status, JSON.stringify(it), detail, it.version, `${box === 'mine' ? 0 : 1}-${String(i).padStart(5, '0')}`, Date.now()],
          );
        }
      });
    },
    async putDetail(detail: ApprovalDetail, box: InboxBox) {
      const d = await db();
      const prev = await d.getFirstAsync<R>('SELECT box, sort_key FROM approvals WHERE id = ?', [detail.id]);
      const { record: _r, steps: _s, history: _h, ...summary } = detail;
      void _r; void _s; void _h;
      await d.runAsync(
        'INSERT OR REPLACE INTO approvals (id, box, status, summary, detail, version, sort_key, fetched_at) VALUES (?,?,?,?,?,?,?,?)',
        [detail.id, prev ? String(prev.box) : box, detail.status, JSON.stringify(summary), JSON.stringify(detail), detail.version, prev ? String(prev.sort_key) : `9-${detail.id}`, Date.now()],
      );
    },
    /** Server state of a request (decision accepted / conflict resolved): the server copy wins locally. */
    async applyServer(rec: R) {
      const d = await db();
      const id = String(rec.id);
      const prev = await d.getFirstAsync<R>('SELECT summary FROM approvals WHERE id = ?', [id]);
      const merged = { ...(prev ? (JSON.parse(String(prev.summary)) as R) : {}), ...rec };
      if (prev) {
        await d.runAsync('UPDATE approvals SET status = ?, summary = ?, version = ?, detail = NULL WHERE id = ?', [String(merged.status ?? ''), JSON.stringify(merged), num(merged.version), id]);
      } else {
        await d.runAsync(
          'INSERT INTO approvals (id, box, status, summary, detail, version, sort_key, fetched_at) VALUES (?,?,?,?,?,?,?,?)',
          [id, 'mine', String(merged.status ?? ''), JSON.stringify(merged), null, num(merged.version), `9-${id}`, Date.now()],
        );
      }
    },
  };

  async function hasPendingOps(entityId: string) {
    const d = await db();
    const r = await d.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity_id = ? AND status IN ('QUEUED','SYNCING','FAILED','CONFLICT','BLOCKED_BY_POLICY')",
      [entityId],
    );
    return (r?.n ?? 0) > 0;
  }

  async function writeRecord(entity: SyncEntity | string, rec: R) {
    if (entity === 'customer') return customers.upsert(customerFromRow(rec as R) as Customer);
    if (entity === 'visit') return visits.upsert(fromCamelVisit(rec));
    if (entity === 'attendance') return attendance.upsert(fromCamelAttendance(rec));
    if (entity === 'approval') return approvals.applyServer(rec);
  }

  /** Applies server state locally. Local records with unsynced edits are never overwritten by a pull. */
  const applier: LocalApplier = {
    async onAccepted(op: OutboxOperation, result: PushResult) {
      if (result.serverRecord && !(await hasNewerOps(op))) await writeRecord(op.entity, result.serverRecord);
      else if (result.serverVersion != null) await setVersion(op.entity, op.entityId, result.serverVersion);
    },
    async applyChanges(dataset: PullDataset, changes: PullChange[]) {
      const d = await db();
      await d.withTransactionAsync(async () => {
        for (const ch of changes) {
          if (dataset === 'masters') {
            const m = ch.record ? masterRecord(ch.record, ch.id) : null;
            // Tombstones carry the server id (mock: listKey:code); a value whose code changed replaces its old row.
            await d.runAsync('DELETE FROM masters WHERE id = ? OR list_key || \':\' || code = ?', [ch.id, ch.id]);
            if (!ch.deleted && m) {
              await d.runAsync(
                `INSERT OR REPLACE INTO masters (list_key, code, labels, sort, id, active, parent_id, parent_code, color, metadata)
                 VALUES (?,?,?,?,?,?,?,?,?,?)`,
                [m.listKey, m.code, JSON.stringify(m.labels), m.sort, m.id ?? ch.id, m.active === false ? 0 : 1, m.parentId ?? null,
                  m.parentCode ?? null, m.color ?? null, m.metadata ? JSON.stringify(m.metadata) : null],
              );
            }
            continue;
          }
          if (dataset === 'terminology') {
            const t = ch.record as { key: string; labels: unknown } | undefined;
            if (ch.deleted || !t) await d.runAsync('DELETE FROM terminology WHERE key = ?', [ch.id]);
            else await d.runAsync('INSERT OR REPLACE INTO terminology (key, labels) VALUES (?,?)', [t.key, JSON.stringify(t.labels)]);
            continue;
          }
          if (await hasPendingOps(ch.id)) continue; // keep local edit; push decides (may CONFLICT)
          const table = dataset === 'customers' ? 'customers' : dataset === 'visits' ? 'visits' : 'attendance';
          if (ch.deleted) await d.runAsync(`DELETE FROM ${table} WHERE id = ?`, [ch.id]);
          else if (ch.record) await writeRecord(ch.entity, ch.record);
        }
      });
    },
    async resetDataset(dataset: PullDataset) {
      const d = await db();
      const table = { customers: 'customers', visits: 'visits', attendance: 'attendance', masters: 'masters', terminology: 'terminology' }[dataset];
      if (table === 'masters' || table === 'terminology') await d.runAsync(`DELETE FROM ${table}`);
      else await d.runAsync(`DELETE FROM ${table} WHERE id NOT IN (SELECT entity_id FROM outbox WHERE status != 'SYNCED')`);
    },
    async applyServerRecord(entity: SyncEntity, record: R) {
      await writeRecord(entity, record);
    },
  };

  async function hasNewerOps(op: OutboxOperation) {
    const d = await db();
    const r = await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox WHERE entity_id = ? AND seq > ?', [op.entityId, op.seq]);
    return (r?.n ?? 0) > 0;
  }
  async function setVersion(entity: string, id: string, version: number) {
    const d = await db();
    const table = entity === 'customer' ? 'customers' : entity === 'visit' ? 'visits' : entity === 'approval' ? 'approvals' : 'attendance';
    await d.runAsync(`UPDATE ${table} SET version = ? WHERE id = ?`, [version, id]);
  }

  async function outboxCounts() {
    const d = await db();
    const rows = await d.getAllAsync<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM outbox GROUP BY status');
    return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Partial<Record<SyncStatus, number>>;
  }

  return { customers, visits, attendance, masters, terminology, forms, approvals, applier, outboxCounts };
}

/**
 * Pulled master value → local row. Phase 6 fields are optional (PHASE6_CONTRACT §1: "keep the shapes, add new
 * fields as optional"): parentValueId / parentId (dependent lists), parentCode, active, color, metadata.
 */
export function masterRecord(r: R, fallbackId: string): MasterValue {
  const meta = r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata) ? (r.metadata as Record<string, unknown>) : null;
  return {
    listKey: String(r.listKey), code: String(r.code), labels: (r.labels as MasterValue['labels']) ?? {}, sort: num(r.sort) ?? 0,
    id: str(r.id) ?? fallbackId, active: r.active !== false, parentId: str(r.parentValueId ?? r.parentId), parentCode: str(r.parentCode),
    color: str(r.color), metadata: meta,
  };
}
function masterFromRow(r: R): MasterValue {
  let metadata: Record<string, unknown> | null = null;
  try {
    metadata = r.metadata ? (JSON.parse(String(r.metadata)) as Record<string, unknown>) : null;
  } catch {
    metadata = null;
  }
  return {
    listKey: String(r.list_key), code: String(r.code), labels: JSON.parse(String(r.labels)), sort: Number(r.sort),
    id: str(r.id), active: r.active === undefined || r.active === null ? true : Number(r.active) === 1,
    parentId: str(r.parent_id), parentCode: str(r.resolved_parent ?? r.parent_code), color: str(r.color), metadata,
  };
}

/** Server records are camelCase; map to our Visit/Attendance shapes. */
function fromCamelVisit(r: R): Visit {
  return {
    id: String(r.id), customerId: String(r.customerId ?? r.customer_id), plannedDate: String(r.plannedDate ?? r.planned_date),
    sequence: num(r.sequence), status: String(r.status), outcome: str(r.outcome), notes: str(r.notes),
    missedReason: str(r.missedReason), checkInAt: str(r.checkInAt), checkInLat: num(r.checkInLat), checkInLng: num(r.checkInLng),
    completedAt: str(r.completedAt), version: num(r.version),
  };
}
function fromCamelAttendance(r: R): Attendance {
  return {
    id: String(r.id), date: String(r.date), checkInAt: str(r.checkInAt), checkInLat: num(r.checkInLat), checkInLng: num(r.checkInLng),
    checkOutAt: str(r.checkOutAt), checkOutLat: num(r.checkOutLat), checkOutLng: num(r.checkOutLng), version: num(r.version),
  };
}
export type Repositories = ReturnType<typeof createRepositories>;
