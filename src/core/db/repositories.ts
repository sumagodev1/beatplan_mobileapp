import { visitServerFacts, type VisitServerFacts } from '../workflow/visitWorkflow';
import { FOLLOW_UP_REQUESTED_KEY } from '../fieldwork/followUp';
import { JOINED_BY_ME_SQL } from '../fieldwork/visitWire';
import { closedDayOp, EARLY_CHECK_OUT_SQL } from '../fieldwork/breaks';
import { isFinalRefusal } from '../sync/refusals';
import type { SQLiteBindValue, SQLiteDatabase } from 'expo-sqlite';
import { DRAFT_OF_VISIT_SQL, VISIT_FORM_DRAFT_ENTITY, VISIT_LEFT_ENTITY } from '../fieldwork/leftDrafts';
import type { Attendance, Customer, MasterValue, Visit, WithSync } from './models';
import { customerFromServer } from '../customers/record';
import { normalizeCode, normalizePhone, normalizeTaxId, type DuplicateProbe, type DuplicateRow } from '../customers/duplicates';
import { parseBeat, type Beat } from '../beats';
import { parsePlan, parsePlanItem, type Plan, type PlanItem } from '../plans';
import { DROPPED_OWN_PLAN, dropNote } from '../ownPlan';
import type { PublishedForm } from '../api/contracts';
import { inboxBoxOf, type ApprovalDetail, type ApprovalSummary, type InboxBox } from '../approvals';
import { FIELD_ENTITY_DATASET, fieldRowOfServerRecord, isFieldDataset, parseStoredRecord, planFieldChange, type FieldRecordRow } from '../fieldwork/records';
import { CUSTOMER_LEFT_SCOPE, handedOver, type LocalApplier, type OutboxOperation, type PullChange, type PullDataset, type PushResult, type SyncEntity, type SyncStatus } from '../sync/types';

type Db = () => Promise<SQLiteDatabase>;
type R = Record<string, unknown>;

/** Latest outbox status for an entity; no outbox row => it came from the server => SYNCED. */
const SYNC_STATUS_SQL = (alias: string) =>
  `COALESCE((SELECT o.status FROM outbox o WHERE o.entity_id = ${alias}.id ORDER BY o.seq DESC LIMIT 1), 'SYNCED') AS sync_status`;

/**
 * Simulator round 8 T1 — THE rule for "is the person at work": a day row is closed on this phone while the person's
 * own check-out of that date is on the phone and not discarded (waiting, held or refused: any status but SYNCED; a
 * removed one is SYNCED/DISCARDED) and was made at or after this row's check-in. So the server's copy of a day opened by
 * a correction (no check-out yet) is not open while the phone holds the check-out; a later check-in of the same date
 * (a second session), the next day, and a night shift's own date stay as they are. Used by openDay / forDate, i.e. by
 * workingDay and everything built on it (tracking, Attendance, Home, breaks, field work, visit steps).
 * Phase 11 (gaps of 47f1fda, 1): the check-out closes its own row always; another row of the date (the server's copy)
 * when its check-in is not after the check-out OR not after the phone's own row's check-in — so a phone clock behind by
 * more than the time worked (check-out before the server's check-in) still closes it; a check-in made on this phone
 * after the check-out (a second session) is never closed by it.
 * Review of 47f1fda: never a check-out refused as earlier than an event of the day (BEFORE_LAST_EVENT): the server's
 * day stays open and the phone opens it again (reopenEarlyCheckOuts) — the person is still at work and checks out again.
 */
export const CLOSED_ON_PHONE_SQL = (alias: string) =>
  `EXISTS (SELECT 1 FROM outbox co LEFT JOIN attendance cb ON cb.id = co.entity_id
     WHERE co.entity = 'attendance' AND co.op <> 'CREATE' AND co.status <> 'SYNCED' AND json_extract(co.payload, '$.checkOut') = 1
       AND NOT ${EARLY_CHECK_OUT_SQL('co')}
       AND COALESCE(cb.date, (SELECT json_extract(cc.payload, '$.date') FROM outbox cc WHERE cc.entity = 'attendance' AND cc.entity_id = co.entity_id AND cc.op = 'CREATE' LIMIT 1)) = ${alias}.date
       AND (co.entity_id = ${alias}.id OR (
         NOT EXISTS (SELECT 1 FROM outbox ci WHERE ci.entity = 'attendance' AND ci.op = 'CREATE' AND ci.entity_id = ${alias}.id AND ci.seq > co.seq)
         AND (COALESCE(json_extract(co.local_change, '$.checkOutAt'), co.client_time) >= ${alias}.check_in_at OR cb.check_in_at >= ${alias}.check_in_at))))`;

const num = (v: unknown) => (typeof v === 'number' ? v : v == null ? null : Number(v));
/** A visit's stop number starts at 1; the server sends 0 for an unplanned visit (no stop) — treat it as none. */
const stopNo = (v: unknown) => {
  const n = num(v);
  return n !== null && Number.isFinite(n) && n >= 1 ? n : null;
};
const str = (v: unknown) => (v == null ? null : String(v));

/**
 * Local row → Customer. Column values win; the Phase 7 extras live as JSON in `data` (rows written before Phase 7
 * have none → empty Phase 7 fields).
 */
export function customerFromRow(r: R): WithSync<Customer> {
  let extra: R = {};
  try {
    extra = r.data ? (JSON.parse(String(r.data)) as R) : {};
  } catch {
    extra = {};
  }
  const c = customerFromServer({
    ...extra,
    id: r.id, code: r.code, name: r.name, phone: r.phone, category: r.category, address: r.address, lat: r.lat, lng: r.lng,
    version: r.version, taxId: r.tax_id ?? extra.taxId, email: r.email ?? extra.email, type: r.type ?? extra.type,
    customerClass: r.class_code ?? extra.customerClass, status: r.status ?? extra.status,
    verificationStatus: r.verification_status ?? extra.verificationStatus, territoryNodeId: r.territory_node_id ?? extra.territoryNodeId,
  });
  return { ...c, syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED' };
}
/** Everything not in a column goes to `data` (JSON). */
function customerData(c: Customer): string {
  return JSON.stringify({
    priority: c.priority, visitFrequency: c.visitFrequency, visitEveryDays: c.visitEveryDays, addressLine2: c.addressLine2, city: c.city,
    district: c.district, state: c.state, pinCode: c.pincode,
    territoryName: c.territoryName, assignedUserId: c.assignedUserId, verificationLabels: c.verificationLabels, verificationCategory: c.verificationCategory,
    locationAccuracyM: c.locationAccuracyM, locationCapturedAt: c.locationCapturedAt, parentCustomerId: c.parentCustomerId,
    contacts: c.contacts, customData: c.customData, active: c.active ?? null,
  });
}
export function visitFromRow(r: R): WithSync<Visit> {
  return {
    id: String(r.id), customerId: String(r.customer_id), plannedDate: String(r.planned_date), sequence: stopNo(r.sequence),
    status: String(r.status), outcome: str(r.outcome), notes: str(r.notes), missedReason: str(r.missed_reason),
    checkInAt: str(r.check_in_at), checkInLat: num(r.check_in_lat), checkInLng: num(r.check_in_lng),
    completedAt: str(r.completed_at), version: num(r.version), syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED',
    checkOutAt: str(r.check_out_at), checkOutLat: num(r.check_out_lat), checkOutLng: num(r.check_out_lng),
    userId: str(r.user_id),
  };
}
export function attendanceFromRow(r: R): WithSync<Attendance> {
  return {
    id: String(r.id), date: String(r.date), checkInAt: str(r.check_in_at), checkInLat: num(r.check_in_lat),
    checkInLng: num(r.check_in_lng), checkOutAt: str(r.check_out_at), checkOutLat: num(r.check_out_lat),
    checkOutLng: num(r.check_out_lng), version: num(r.version), syncStatus: (r.sync_status as SyncStatus) ?? 'SYNCED',
    userId: str(r.user_id),
  };
}

/** SQLite host-parameter limit headroom: IN lists are sent in chunks of this size. */
export const IN_CHUNK = 900;
/** §11.7: the server sends plans whose period ended no earlier than this many days before today; older ones are pruned. */
export const PLANS_WINDOW_DAYS = 35;

function dayMinus(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

export type RepositoryOptions = {
  /** The organization's day (tenant time zone) for date rules such as the plans prune; default the device's UTC day. */
  today?: () => string;
  /** §11.10 policy `planning.syncPullWindowDays` (the server's plans window); default PLANS_WINDOW_DAYS. */
  plansWindowDays?: () => number | null | undefined;
};

/** The plans prune window: the organization's `planning.syncPullWindowDays` when it is a sane day count, else 35. */
export function plansWindow(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 366 ? v : PLANS_WINDOW_DAYS;
}

/** Only active customers assigned to `userId` or in `beatIds` (the ones on this person's beats that day). */
export type OwnCustomers = { userId: string; beatIds: readonly string[] };

/** Code review 3 D: sync_cursors row that marks a full pull after resetRequired as under way (`reset:<dataset>`). */
export const RESET_MARK = 'reset:';

/** A LIKE pattern part that matches the text literally (used with ESCAPE '\'). */
export const likeEscape = (v: string) => v.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export function createRepositories(db: Db, opts: RepositoryOptions = {}) {
  const today = opts.today ?? (() => new Date().toISOString().slice(0, 10));
  const customers = {
    /**
     * Limited search (review M15 / L11): the first `limit` live customers whose name or code contains `needle`, in name
     * order — one indexed query, nothing else loaded into memory. Empty needle → [].
     */
    async search(needle: string, limit = 5, excludeIds: readonly string[] = [], own?: OwnCustomers): Promise<{ id: string; name: string; code: string | null }[]> {
      const q = needle.trim().toLowerCase();
      if (!q) return [];
      const d = await db();
      const like = `%${likeEscape(q)}%`;
      const ex = excludeIds.slice(0, IN_CHUNK);
      const rows = await d.getAllAsync<R>(
        `SELECT id, name, code FROM customers
         WHERE (lower(name) LIKE ? ESCAPE '\\' OR lower(coalesce(code,'')) LIKE ? ESCAPE '\\')${ex.length ? ` AND id NOT IN (${ex.map(() => '?').join(',')})` : ''}
           ${own ? `AND coalesce(active, 1) <> 0
             AND ((CASE WHEN json_valid(data) THEN json_extract(data, '$.assignedUserId') END) = ? OR id IN (SELECT value FROM json_each(?)))` : ''}
         ORDER BY name LIMIT ?`,
        [like, like, ...ex, ...(own ? [own.userId, JSON.stringify(own.beatIds)] : []), Math.max(1, Math.min(50, limit))],
      );
      return rows.map((r) => ({ id: String(r.id), name: String(r.name), code: str(r.code) }));
    },
    /** Search by name, code, address or phone (offline). */
    /**
     * The customer list search: name, code, address or phone, any case; the text is taken literally (% _ \ are not
     * wildcards). A phone as typed (spaces, dashes, +91, part of it) is also matched digits-only against the stored
     * number's last 10 digits. At most 500, in name order.
     */
    async list(search = ''): Promise<WithSync<Customer>[]> {
      const d = await db();
      const text = search.trim().toLowerCase();
      const q = `%${likeEscape(text)}%`;
      const digits = text.replace(/\D/g, '');
      const phoneLike = digits.length >= 3 && /^[\d\s+().-]+$/.test(text) ? `%${digits.length > 10 ? digits.slice(-10) : digits}%` : null;
      const rows = await d.getAllAsync<R>(
        `SELECT c.*, ${SYNC_STATUS_SQL('c')} FROM customers c
         WHERE lower(c.name) LIKE ? ESCAPE '\\' OR lower(coalesce(c.code,'')) LIKE ? ESCAPE '\\' OR lower(coalesce(c.address,'')) LIKE ? ESCAPE '\\'
           OR coalesce(c.phone,'') LIKE ? ESCAPE '\\'${phoneLike ? " OR coalesce(c.phone_key, '') LIKE ?" : ''}
         ORDER BY c.name LIMIT 500`,
        phoneLike ? [q, q, q, q, phoneLike] : [q, q, q, q],
      );
      return rows.map(customerFromRow);
    },
    /**
     * Duplicate-check fields of the stored customers that CAN match `probe` (PHASE7 §4 offline pre-check; review M8):
     * the same normalized phone / tax ID / code (indexed key columns), or a point inside the bounding box of the
     * fuzzy-name radius (lat/lng index). Rows not keyed yet (written before the keys existed) are included and read
     * the old way. The pure matcher (findDuplicates) still decides.
     */
    async duplicateRows(probe: DuplicateProbe, radiusM: number): Promise<DuplicateRow[]> {
      const d = await db();
      const cols = 'id, code, name, phone, tax_id, lat, lng, status, location_accuracy_m, active, dup_keyed';
      const parts: string[] = [`SELECT ${cols}, data FROM customers WHERE dup_keyed IS NULL`];
      const params: (string | number)[] = [];
      const key = (col: string, v: string | null) => {
        if (!v) return;
        parts.push(`SELECT ${cols}, NULL AS data FROM customers WHERE ${col} = ?`);
        params.push(v);
      };
      key('phone_key', normalizePhone(probe.phone));
      key('tax_key', normalizeTaxId(probe.taxId));
      key('code_key', normalizeCode(probe.code));
      const box = boundingBox(probe, radiusM);
      if (box) {
        parts.push(`SELECT ${cols}, NULL AS data FROM customers WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`);
        params.push(box.minLat, box.maxLat, box.minLng, box.maxLng);
      }
      // UNION (not OR): each part uses its own index; duplicates between parts collapse.
      const rows = await d.getAllAsync<R>(parts.join(' UNION '), params);
      return rows.map((r) => {
        let extra: R = {};
        if (r.dup_keyed == null) {
          try {
            extra = r.data ? (JSON.parse(String(r.data)) as R) : {};
          } catch {
            extra = {};
          }
        }
        const accuracy = r.dup_keyed == null ? num(extra.locationAccuracyM) : num(r.location_accuracy_m);
        const active = r.dup_keyed == null ? extra.active : r.active == null ? null : Number(r.active) === 1;
        return {
          id: String(r.id), code: str(r.code), name: String(r.name), phone: str(r.phone), taxId: str(r.tax_id),
          lat: num(r.lat), lng: num(r.lng), status: str(r.status), locationAccuracyM: accuracy !== null && Number.isFinite(accuracy) ? accuracy : null,
          active: typeof active === 'boolean' ? active : null,
        };
      });
    },
    /**
     * Review M4: the customer_verification states this phone has seen on pulled customers (code, workflow category,
     * labels, how many customers are in it) — the published workflow states the phone caches.
     */
    async verificationStates(): Promise<{ code: string; category: string | null; labels: Record<string, string> | null; count: number }[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT verification_status AS code, COUNT(*) AS n, MAX(data) AS data FROM customers
         WHERE verification_status IS NOT NULL GROUP BY verification_status`,
      );
      return rows.map((r) => {
        let extra: R = {};
        try {
          extra = r.data ? (JSON.parse(String(r.data)) as R) : {};
        } catch {
          extra = {};
        }
        const labels = extra.verificationLabels && typeof extra.verificationLabels === 'object' ? (extra.verificationLabels as Record<string, string>) : null;
        return { code: String(r.code), category: str(extra.verificationCategory), labels, count: Number(r.n) || 0 };
      });
    },
    async byIds(ids: readonly string[]): Promise<WithSync<Customer>[]> {
      if (!ids.length) return [];
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT c.*, ${SYNC_STATUS_SQL('c')} FROM customers c WHERE c.id IN (${ids.map(() => '?').join(',')})`,
        [...ids],
      );
      return rows.map(customerFromRow);
    },
    async remove(id: string) {
      const d = await db();
      await d.runAsync('DELETE FROM customers WHERE id = ?', [id]);
    },
    async get(id: string) {
      const d = await db();
      const r = await d.getFirstAsync<R>(`SELECT c.*, ${SYNC_STATUS_SQL('c')} FROM customers c WHERE c.id = ?`, [id]);
      return r ? customerFromRow(r) : null;
    },
    async upsert(c: Customer) {
      const d = await db();
      const accuracy = typeof c.locationAccuracyM === 'number' && Number.isFinite(c.locationAccuracyM) ? c.locationAccuracyM : null;
      await d.runAsync(
        `INSERT INTO customers (id, code, name, phone, category, address, lat, lng, version, tax_id, email, type, class_code, status,
           verification_status, territory_node_id, data, updated_at, phone_key, tax_key, code_key, location_accuracy_m, active, dup_keyed)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET code=excluded.code, name=excluded.name,
         phone=excluded.phone, category=excluded.category, address=excluded.address, lat=excluded.lat, lng=excluded.lng,
         version=excluded.version, tax_id=excluded.tax_id, email=excluded.email, type=excluded.type, class_code=excluded.class_code,
         status=excluded.status, verification_status=excluded.verification_status, territory_node_id=excluded.territory_node_id,
         data=excluded.data, updated_at=excluded.updated_at, phone_key=excluded.phone_key, tax_key=excluded.tax_key,
         code_key=excluded.code_key, location_accuracy_m=excluded.location_accuracy_m, active=excluded.active, dup_keyed=1`,
        [c.id, c.code, c.name, c.phone, c.category, c.address, c.lat, c.lng, c.version, c.taxId, c.email, c.type, c.customerClass,
          c.status, c.verificationStatus, c.territoryNodeId, customerData(c), Date.now(),
          normalizePhone(c.phone), normalizeTaxId(c.taxId), normalizeCode(c.code), accuracy, typeof c.active === 'boolean' ? (c.active ? 1 : 0) : null],
      );
    },
  };

  /** Assigned beats (PHASE7 §5), read-only: written by the pull only. */
  const beats = {
    async list(): Promise<Beat[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>('SELECT data FROM beats ORDER BY name');
      const out: Beat[] = [];
      for (const r of rows) {
        try {
          const b = parseBeat(JSON.parse(String(r.data)));
          if (b) out.push(b);
        } catch {
          // a row this build cannot read is skipped (it is replaced on the next pull)
        }
      }
      return out;
    },
    /** Beats whose customer list contains this customer. */
    async forCustomer(customerId: string): Promise<Beat[]> {
      return (await beats.list()).filter((b) => b.customers.some((c) => c.customerId === customerId));
    },
  };

  /**
   * My plans (PHASE8 §3), read-only: written by the pull only. Plans whose period overlaps a range come back whole
   * (items included, in day + sequence order); the pure helpers in core/plans.ts pick the day's plan.
   */
  const plans = {
    /**
     * §11.7 / review M11: plans whose period ended before `cutoff` are not re-sent by the server; the phone drops them
     * and their items (one transaction). Returns the number of plans removed.
     */
    async pruneEndedBefore(cutoff: string): Promise<number> {
      const d = await db();
      let n = 0;
      await d.withTransactionAsync(async () => {
        await d.runAsync('DELETE FROM plan_items WHERE plan_id IN (SELECT id FROM plans WHERE period_end < ?)', [cutoff]);
        const r = await d.runAsync('DELETE FROM plans WHERE period_end < ?', [cutoff]);
        n = Number((r as { changes?: number } | undefined)?.changes ?? 0);
      });
      return n;
    },
    async overlapping(from: string, to: string): Promise<Plan[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>('SELECT id, data FROM plans WHERE period_start <= ? AND period_end >= ? ORDER BY period_start, kind', [to, from]);
      if (!rows.length) return [];
      const ids = rows.map((r) => String(r.id));
      const itemRows = await d.getAllAsync<R>(
        `SELECT plan_id, data FROM plan_items WHERE plan_id IN (${ids.map(() => '?').join(',')}) ORDER BY date, sequence`,
        ids,
      );
      const byPlan = new Map<string, unknown[]>();
      for (const r of itemRows) {
        try {
          const list = byPlan.get(String(r.plan_id)) ?? [];
          list.push(JSON.parse(String(r.data)));
          byPlan.set(String(r.plan_id), list);
        } catch {
          // an item this build cannot read is skipped (replaced on the next pull)
        }
      }
      const out: Plan[] = [];
      for (const r of rows) {
        try {
          const p = parsePlan({ ...(JSON.parse(String(r.data)) as R), items: byPlan.get(String(r.id)) ?? [] });
          if (p) out.push(p);
        } catch {
          // skipped, as above
        }
      }
      return out;
    },
    /** The plan items that created these visits (one look-up by the visit index). */
    async itemsForVisits(visitIds: readonly string[]): Promise<Map<string, PlanItem>> {
      const out = new Map<string, PlanItem>();
      if (!visitIds.length) return out;
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT i.visit_id, i.data, p.kind FROM plan_items i JOIN plans p ON p.id = i.plan_id
         WHERE i.visit_id IN (${visitIds.map(() => '?').join(',')}) ORDER BY CASE p.kind WHEN 'DAY' THEN 0 ELSE 1 END`,
        [...visitIds],
      );
      for (const r of rows) {
        const id = String(r.visit_id);
        if (out.has(id)) continue;
        try {
          const item = parsePlanItem(JSON.parse(String(r.data)));
          if (item) out.set(id, item);
        } catch {
          // skipped
        }
      }
      return out;
    },
  };

  const visits = {
    /** Customer 360 lite (PHASE7 §8): this customer's visits stored on the phone, newest planned date first. */
    async forCustomer(customerId: string): Promise<WithSync<Visit>[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>(
        `SELECT v.*, ${SYNC_STATUS_SQL('v')} FROM visits v WHERE v.customer_id = ? ORDER BY v.planned_date DESC, v.sequence LIMIT 100`,
        [customerId],
      );
      return rows.map(visitFromRow);
    },
    /**
     * The day's visits. `owner` (review B4): `{ mine: userId }` = the user's own (owner NULL counts as own: created here
     * or stored before owners were kept), `{ team: userId }` = other people's visits pulled through the data scope (a
     * later team view; never worked on from this phone). Without `owner`: every visit on the phone.
     */
    async listForDate(date: string, owner?: { mine: string } | { team: string }): Promise<(WithSync<Visit> & VisitServerFacts & { customerName: string | null; customerAddress: string | null; joint?: boolean; source: string | null })[]> {
      const d = await db();
      // Simulator H7 / sim run 2 H1: a visit I really joined (I am an active JOINT participant) is in my list too,
      // marked joint — never every team visit the server marked role JOINT. Read from the stored copy, so rows stored
      // by an earlier build are right at once.
      const me = owner ? ('mine' in owner ? owner.mine : owner.team) : null;
      const jointSql = me ? JOINED_BY_ME_SQL : '0';
      const ownerSql = !owner ? '' : 'mine' in owner ? ` AND (v.user_id IS NULL OR v.user_id = ? OR ${jointSql})` : ` AND v.user_id IS NOT NULL AND v.user_id <> ? AND NOT ${jointSql}`;
      const rows = await d.getAllAsync<R>(
        // Sim run 2 L8: a team member's customer not on this phone: the name the visit itself carries, when it does.
        `SELECT v.*, COALESCE(c.name, CASE WHEN json_valid(v.data) THEN COALESCE(json_extract(v.data, '$.customerName'), json_extract(v.data, '$.customer.name')) END) AS customer_name, c.address AS customer_address, CASE WHEN json_valid(v.data) THEN json_extract(v.data, '$.source') END AS source, ${jointSql} AS joint, ${SYNC_STATUS_SQL('v')}
         FROM visits v LEFT JOIN customers c ON c.id = v.customer_id WHERE v.planned_date = ?${ownerSql} ORDER BY v.sequence`,
        me ? [me, date, me, me] : [date],
      );
      // `source` and the server's facts (plan item, flags, category, workflow version): "visits done" counts by them.
      return rows.map((r) => ({ ...visitFromRow(r), ...visitServerFacts(r.data), customerName: str(r.customer_name), customerAddress: str(r.customer_address), joint: Number(r.joint) === 1, source: str(r.source) }));
    },
    async get(id: string) {
      const d = await db();
      const r = await d.getFirstAsync<R>(`SELECT v.*, ${SYNC_STATUS_SQL('v')} FROM visits v WHERE v.id = ?`, [id]);
      return r ? visitFromRow(r) : null;
    },
    /** Which of these visit ids are on the phone (review M12): one `IN` query per 900 ids, not one query per id. */
    async existing(ids: readonly string[]): Promise<Set<string>> {
      const out = new Set<string>();
      const unique = [...new Set(ids)];
      if (!unique.length) return out;
      const d = await db();
      for (let i = 0; i < unique.length; i += IN_CHUNK) {
        const part = unique.slice(i, i + IN_CHUNK);
        const rows = await d.getAllAsync<R>(`SELECT id FROM visits WHERE id IN (${part.map(() => '?').join(',')})`, part);
        for (const r of rows) out.add(String(r.id));
      }
      return out;
    },
    /**
     * PHASE9 §6.3: the extended VisitRecord as the server sent it last (purpose, source, radius result, outcomes,
     * evidence file ids, participants, flags, role …). Empty for visits created here and not synced yet.
     */
    async extras(id: string): Promise<R> {
      const d = await db();
      const r = await d.getFirstAsync<R>('SELECT data FROM visits WHERE id = ?', [id]);
      return parseStoredRecord(r?.data);
    },
    async setExtras(id: string, record: R) {
      const d = await db();
      await d.runAsync('UPDATE visits SET data = ? WHERE id = ?', [JSON.stringify(record), id]);
    },
    /**
     * Simulator round 5 H3: a visit created on this phone before the purpose was kept with it has its purpose only in
     * its CREATE: taken from there into the stored record (where a pulled visit has it), so the purpose's rules apply
     * on the phone. Only where the stored record does not name a purpose at all (a server copy that says none — JSON
     * null — wins). Returns how many visits were repaired.
     */
    async restorePurposesFromCreates(): Promise<number> {
      const d = await db();
      // Review 3bcfab4 #10: one statement — a pull writing the visit's record meanwhile is never overwritten with an
      // older copy read before it (the row is read and written by SQLite at once, only while it still has no purpose).
      const purposeOf = `(SELECT json_extract(o.payload, '$.purposeCode') FROM outbox o
          WHERE o.entity = 'visit' AND o.op = 'CREATE' AND o.entity_id = visits.id AND json_valid(o.payload) AND json_type(o.payload, '$.purposeCode') = 'text'
          ORDER BY o.seq DESC LIMIT 1)`;
      const r = await d.runAsync(
        `UPDATE visits SET data = json_set(CASE WHEN data IS NOT NULL AND json_valid(data) AND json_type(data) = 'object' THEN data ELSE '{}' END, '$.purposeCode', ${purposeOf})
          WHERE (data IS NULL OR NOT json_valid(data) OR json_type(data) != 'object' OR json_type(data, '$.purposeCode') IS NULL) AND ${purposeOf} IS NOT NULL`,
      );
      return r.changes;
    },
    /** A local customer was replaced by an existing one (duplicate "use existing"): its visits follow (review H2). */
    async repointCustomer(fromId: string, toId: string) {
      const d = await db();
      await d.runAsync('UPDATE visits SET customer_id = ?, updated_at = ? WHERE customer_id = ?', [toId, Date.now(), fromId]);
    },
    async upsert(v: Visit) {
      const d = await db();
      await d.runAsync(
        `INSERT INTO visits (id, customer_id, planned_date, sequence, status, outcome, notes, missed_reason, check_in_at,
           check_in_lat, check_in_lng, completed_at, version, updated_at, check_out_at, check_out_lat, check_out_lng, user_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET customer_id=excluded.customer_id, planned_date=excluded.planned_date,
           sequence=excluded.sequence, status=excluded.status, outcome=excluded.outcome, notes=excluded.notes,
           missed_reason=excluded.missed_reason, check_in_at=excluded.check_in_at, check_in_lat=excluded.check_in_lat,
           check_in_lng=excluded.check_in_lng, completed_at=excluded.completed_at, version=excluded.version, updated_at=excluded.updated_at,
           check_out_at=excluded.check_out_at, check_out_lat=excluded.check_out_lat, check_out_lng=excluded.check_out_lng,
           user_id=COALESCE(excluded.user_id, visits.user_id)`,
        [v.id, v.customerId, v.plannedDate, v.sequence, v.status, v.outcome, v.notes, v.missedReason, v.checkInAt,
          v.checkInLat, v.checkInLng, v.completedAt, v.version, Date.now(), v.checkOutAt ?? null, v.checkOutLat ?? null, v.checkOutLng ?? null, v.userId ?? null],
      );
    },
  };

  /**
   * Review 2 #1: a manager's phone also holds the team's attendance days (the pull covers the visible scope). The person's
   * own day = rows of `me`, or rows created on this phone before the server named the person (user_id NULL).
   */
  const mineSql = (me: string | null | undefined) => (me ? { sql: ' AND (a.user_id = ? OR a.user_id IS NULL)', args: [me] } : { sql: '', args: [] as string[] });
  const attendance = {
    async forDate(date: string, me: string | null | undefined) {
      const d = await db();
      const m = mineSql(me);
      // Simulator round 4 H1: a check-in made on this phone over a server placeholder of the day (approved leave, a day
      // closed ABSENT / WEEKLY_OFF / HOLIDAY) has its own id; should the placeholder come back with a pull before the
      // check-in is sent, the row with the check-in is the day (never the placeholder, never two days).
      const r = await d.getFirstAsync<R>(
        // Round 8 T1: a row that looks open but whose day the phone checked out (the server's copy) is never the day.
        `SELECT a.*, ${SYNC_STATUS_SQL('a')} FROM attendance a WHERE a.date = ?${m.sql}
           ORDER BY (a.check_in_at IS NOT NULL AND a.check_out_at IS NULL AND ${CLOSED_ON_PHONE_SQL('a')}), a.check_in_at IS NULL, a.user_id IS NULL, a.updated_at DESC LIMIT 1`,
        [date, ...m.args],
      );
      return r ? attendanceFromRow(r) : null;
    },
    /**
     * P10-S1: the latest day still open on this phone (checked in, no check-out — a queued offline check-out counts as
     * one), on or before `maxDate`: a night shift or a day left open past midnight. Only the person's own days.
     * Round 8 T1: never a row closed on the phone (CLOSED_ON_PHONE_SQL).
     */
    async openDay(maxDate: string, me: string | null | undefined) {
      const d = await db();
      const m = mineSql(me);
      const r = await d.getFirstAsync<R>(
        `SELECT a.*, ${SYNC_STATUS_SQL('a')} FROM attendance a WHERE a.check_in_at IS NOT NULL AND a.check_out_at IS NULL AND a.date <= ?${m.sql}
           AND NOT ${CLOSED_ON_PHONE_SQL('a')} ORDER BY a.date DESC LIMIT 1`,
        [maxDate, ...m.args],
      );
      return r ? attendanceFromRow(r) : null;
    },
    /** Phase 11: one day row by its id (a Sync card of that day's change). */
    async byId(id: string) {
      const r = await (await db()).getFirstAsync<R>(`SELECT a.*, ${SYNC_STATUS_SQL('a')} FROM attendance a WHERE a.id = ?`, [id]);
      return r ? attendanceFromRow(r) : null;
    },
    async upsert(a: Attendance) {
      const d = await db();
      await d.runAsync(
        `INSERT INTO attendance (id, user_id, date, check_in_at, check_in_lat, check_in_lng, check_out_at, check_out_lat, check_out_lng, version, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET user_id=COALESCE(excluded.user_id, attendance.user_id), check_in_at=excluded.check_in_at, check_in_lat=excluded.check_in_lat,
         check_in_lng=excluded.check_in_lng, check_out_at=excluded.check_out_at, check_out_lat=excluded.check_out_lat,
         check_out_lng=excluded.check_out_lng, version=excluded.version, updated_at=excluded.updated_at`,
        [a.id, a.userId ?? null, a.date, a.checkInAt, a.checkInLat, a.checkInLng, a.checkOutAt, a.checkOutLat, a.checkOutLng, a.version, Date.now()],
      );
    },
    /** PHASE9 §3.3: the extended AttendanceRecord as last sent by the server (status codes, flags, geofence …). */
    async extras(id: string): Promise<R> {
      const d = await db();
      const r = await d.getFirstAsync<R>('SELECT data FROM attendance WHERE id = ?', [id]);
      return parseStoredRecord(r?.data);
    },
    async setExtras(id: string, record: R) {
      const d = await db();
      await d.runAsync('UPDATE attendance SET data = ? WHERE id = ?', [JSON.stringify(record), id]);
    },
    /**
     * Code review H1 #1: my days the server has a check-in for (its copy: accepted, or pulled — e.g. given by an approved
     * correction), with no check-in of this phone still waiting on them. From `sinceDate` on.
     */
    async serverCheckIns(me: string | null | undefined, sinceDate: string): Promise<{ id: string; date: string; checkInAt: string; checkOutAt: string | null }[]> {
      const d = await db();
      const m = mineSql(me);
      const rows = await d.getAllAsync<{ id: string; date: string; check_in_at: string; check_out_at: string | null }>(
        `SELECT a.id, a.date, a.check_in_at, a.check_out_at FROM attendance a WHERE a.check_in_at IS NOT NULL AND a.version IS NOT NULL AND a.date >= ?${m.sql}
           AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.entity = 'attendance' AND o.entity_id = a.id AND o.op = 'CREATE' AND o.status <> 'SYNCED')
         ORDER BY a.check_in_at`,
        [sinceDate, ...m.args],
      );
      return rows.map((r) => ({ id: r.id, date: r.date, checkInAt: r.check_in_at, checkOutAt: r.check_out_at }));
    },
    /** Simulator round 4 H1: drops a server placeholder of the day this phone's check-in replaces. */
    async remove(id: string) {
      const d = await db();
      await d.runAsync('DELETE FROM attendance WHERE id = ?', [id]);
    },
  };

  /**
   * PHASE9 §10.2: Phase 9 sync records (core/fieldwork/records.ts). Read by entity; written by the applier (pull /
   * accepted push) and by local offline actions (Phase 10 screens).
   */
  const fieldRecords = {
    async list(entity: string): Promise<FieldRecordRow[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>('SELECT * FROM field_records WHERE entity = ? ORDER BY updated_at DESC', [entity]);
      return rows.map(fieldRowFromDb);
    },
    async listDataset(dataset: string): Promise<FieldRecordRow[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>('SELECT * FROM field_records WHERE dataset = ? ORDER BY entity, updated_at DESC', [dataset]);
      return rows.map(fieldRowFromDb);
    },
    async get(entity: string, id: string): Promise<FieldRecordRow | null> {
      const d = await db();
      const r = await d.getFirstAsync<R>('SELECT * FROM field_records WHERE entity = ? AND id = ?', [entity, id]);
      return r ? fieldRowFromDb(r) : null;
    },
    async put(row: Omit<FieldRecordRow, 'updatedAt'>) {
      const d = await db();
      await d.runAsync(
        'INSERT OR REPLACE INTO field_records (entity, id, dataset, version, record, updated_at) VALUES (?,?,?,?,?,?)',
        [row.entity, row.id, row.dataset, row.version, JSON.stringify(row.record), Date.now()],
      );
    },
    async remove(entity: string, id: string) {
      const d = await db();
      await d.runAsync('DELETE FROM field_records WHERE entity = ? AND id = ?', [entity, id]);
    },
    async counts(): Promise<Record<string, number>> {
      const d = await db();
      const rows = await d.getAllAsync<{ entity: string; n: number }>('SELECT entity, COUNT(*) AS n FROM field_records GROUP BY entity');
      return Object.fromEntries(rows.map((r) => [r.entity, Number(r.n)]));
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
   * Approvals inbox cache (PHASE6_CONTRACT §11.6): the last fetched inbox (box mine / delegated) and details, so the
   * inbox and a request stay readable offline. Decisions are online-only: nothing here is waiting to be sent.
   */
  const approvals = {
    async list(box?: InboxBox): Promise<(ApprovalSummary & { box: InboxBox })[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>(`SELECT a.* FROM approvals a ${box ? 'WHERE a.box = ?' : ''} ORDER BY a.sort_key`, box ? [box] : []);
      return rows.map((r) => ({ ...(JSON.parse(String(r.summary)) as ApprovalSummary), box: String(r.box) as InboxBox }));
    },
    async get(id: string): Promise<{ summary: ApprovalSummary; detail: ApprovalDetail | null; box: InboxBox; fetchedAt: number } | null> {
      const d = await db();
      const r = await d.getFirstAsync<R>('SELECT a.* FROM approvals a WHERE a.id = ?', [id]);
      if (!r) return null;
      return {
        summary: JSON.parse(String(r.summary)) as ApprovalSummary,
        detail: r.detail ? (JSON.parse(String(r.detail)) as ApprovalDetail) : null,
        box: String(r.box) as InboxBox,
        fetchedAt: Number(r.fetched_at),
      };
    },
    /**
     * A fresh server inbox replaces the cached one (server wins): requests no longer in it are removed. `box` is
     * `delegated` when the request is in the delegated box (I decide as a delegate), else `mine`. A stored detail is
     * kept while the request version is the same.
     */
    async replaceInbox(entries: { item: ApprovalSummary; box: InboxBox }[]) {
      const d = await db();
      await d.withTransactionAsync(async () => {
        const keep = new Set(entries.map((e) => e.item.id));
        const rows = await d.getAllAsync<R>('SELECT id FROM approvals');
        for (const r of rows) if (!keep.has(String(r.id))) await d.runAsync('DELETE FROM approvals WHERE id = ?', [String(r.id)]);
        for (const [i, { item, box }] of entries.entries()) {
          const prev = await d.getFirstAsync<R>('SELECT version, detail FROM approvals WHERE id = ?', [item.id]);
          const detail = prev && num(prev.version) === item.version ? (prev.detail as string | null) : null;
          await d.runAsync(
            'INSERT OR REPLACE INTO approvals (id, box, status, summary, detail, version, sort_key, fetched_at) VALUES (?,?,?,?,?,?,?,?)',
            [item.id, box, item.status, JSON.stringify(item), detail, item.version, String(i).padStart(5, '0'), Date.now()],
          );
        }
      });
    },
    /** A fresh detail (opened online, or reloaded after a decision / conflict): the server copy wins locally. */
    async putDetail(detail: ApprovalDetail, summary: ApprovalSummary) {
      const d = await db();
      const prev = await d.getFirstAsync<R>('SELECT box, sort_key FROM approvals WHERE id = ?', [detail.id]);
      const box: InboxBox = prev ? (String(prev.box) as InboxBox) : inboxBoxOf(summary);
      await d.runAsync(
        'INSERT OR REPLACE INTO approvals (id, box, status, summary, detail, version, sort_key, fetched_at) VALUES (?,?,?,?,?,?,?,?)',
        [detail.id, box, detail.status, JSON.stringify(summary), JSON.stringify(detail), detail.version, prev ? String(prev.sort_key) : `9-${detail.id}`, Date.now()],
      );
    },
  };

  /** Review M3: local operation log — ops the user removed from the phone, with what they carried. */
  const opLog = {
    async add(kind: string, op: Pick<OutboxOperation, 'operationId' | 'entity' | 'entityId' | 'payload'>, details: R | null = null) {
      const d = await db();
      await d.runAsync(
        'INSERT INTO op_log (at, kind, operation_id, entity, entity_id, payload, details) VALUES (?,?,?,?,?,?,?)',
        [Date.now(), kind, op.operationId, op.entity, op.entityId, JSON.stringify(op.payload ?? {}), details ? JSON.stringify(details) : null],
      );
    },
    async list(limit = 100): Promise<{ at: number; kind: string; operationId: string; entity: string; entityId: string; payload: R; details: R | null }[]> {
      const d = await db();
      const rows = await d.getAllAsync<R>('SELECT * FROM op_log ORDER BY id DESC LIMIT ?', [limit]);
      return rows.map((r) => ({
        at: Number(r.at), kind: String(r.kind), operationId: String(r.operation_id), entity: String(r.entity), entityId: String(r.entity_id),
        payload: r.payload ? (JSON.parse(String(r.payload)) as R) : {}, details: r.details ? (JSON.parse(String(r.details)) as R) : null,
      }));
    },
  };

  /** Simulator round 4 H1: a row of this phone with a check-in on the same date (same person), still waiting to be sent. */
  async function replacedByLocalCheckIn(id: string, rec: R): Promise<boolean> {
    const d = await db();
    const user = typeof rec.userId === 'string' ? rec.userId : null;
    const r = await d.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM attendance a WHERE a.date = ? AND a.id <> ? AND a.check_in_at IS NOT NULL AND (a.user_id IS NULL OR ? IS NULL OR a.user_id = ?)
         AND EXISTS (SELECT 1 FROM outbox o WHERE o.entity = 'attendance' AND o.entity_id = a.id AND o.op = 'CREATE' AND o.status <> 'SYNCED')`,
      [rec.date as string, id, user, user],
    );
    return (r?.n ?? 0) > 0;
  }
  async function hasPendingOps(entityId: string) {
    const d = await db();
    const r = await d.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE entity_id = ? AND status IN ('QUEUED','SYNCING','FAILED','CONFLICT','BLOCKED_BY_POLICY')",
      [entityId],
    );
    return (r?.n ?? 0) > 0;
  }

  /**
   * Review 2 #11: the only unsent work on this attendance day is what the server can never take (final refusals,
   * a check-out / break on a day it already closed) — its closed copy may replace the local one (the refusals stay
   * under Sync). Otherwise one refused break kept the auto-closed day open on the phone past the cursor.
   */
  async function onlyDeadOps(entityId: string, dead: (op: OutboxOperation) => boolean = (op) => isFinalRefusal(op) || !!closedDayOp(op)) {
    const d = await db();
    const rows = await d.getAllAsync<R>(
      "SELECT entity, op, action, status, payload, server_record, last_error_code, last_error_message, last_error_details FROM outbox WHERE entity_id = ? AND status IN ('QUEUED','SYNCING','FAILED','CONFLICT','BLOCKED_BY_POLICY')",
      [entityId],
    );
    const json = (v: unknown) => (typeof v === 'string' && v ? (JSON.parse(v) as R) : null);
    return rows.length > 0 && rows.every((r) => {
      const op = {
        entity: String(r.entity), op: String(r.op), action: (r.action as string | null) ?? null, status: String(r.status), payload: json(r.payload) ?? {},
        serverRecord: json(r.server_record), lastErrorCode: (r.last_error_code as string | null) ?? null, lastErrorMessage: (r.last_error_message as string | null) ?? null,
        lastErrorDetails: json(r.last_error_details),
      } as unknown as OutboxOperation & { lastErrorMessage: string | null };
      return dead(op);
    });
  }

  async function writeRecord(entity: SyncEntity | string, rec: R) {
    if (entity === 'customer') return customers.upsert(customerFromServer(rec));
    if (entity === 'visit') {
      const v = fromCamelVisit(rec);
      await visits.upsert(v);
      // P10-B2: the follow-up the person asked for is phone-only; the server's record does not replace it. A record
      // that names it (a queued change re-applied over the server's copy, code review 3 F) sets it; null clears it.
      const own = Object.prototype.hasOwnProperty.call(rec, FOLLOW_UP_REQUESTED_KEY);
      const asked = own ? rec[FOLLOW_UP_REQUESTED_KEY] : (await visits.extras(v.id))[FOLLOW_UP_REQUESTED_KEY];
      const { [FOLLOW_UP_REQUESTED_KEY]: _drop, ...data } = rec;
      void _drop;
      return visits.setExtras(v.id, asked === undefined || asked === null ? data : { ...data, [FOLLOW_UP_REQUESTED_KEY]: asked });
    }
    if (entity === 'attendance') {
      const a = fromCamelAttendance(rec);
      await attendance.upsert(a);
      return attendance.setExtras(a.id, rec);
    }
    // PHASE9: tasks, claims, leave requests, corrections (and any entity a newer server adds) are kept as sent.
    if (typeof rec.id === 'string' || FIELD_ENTITY_DATASET[entity]) return fieldRecords.put(fieldRowOfServerRecord(entity, rec, String(rec.id ?? '')));
  }

  /** Applies server state locally. Local records with unsynced edits are never overwritten by a pull. */
  const applier: LocalApplier = {
    async onAccepted(op: OutboxOperation, result: PushResult) {
      if (op.entity === 'visit' && op.op === 'ACTION' && op.action === 'leave_joint') {
        // Simulator H7 / PHASE10 §11.8: after leaving, the visit is no longer mine to show (role cleared now); the
        // server's tombstone in the same sync removes the copy (the pull keeps rows with unsynced work), unless the
        // visit is also in my own visit scope (a manager's team), where it stays as a team copy.
        // Sim run 2 H1: my participation goes from the copy too (participants decide "joined").
        const d = await db();
        const row = await d.getFirstAsync<{ data: string | null }>('SELECT data FROM visits WHERE id = ?', [op.entityId]);
        let rec: R = {};
        try {
          rec = row?.data ? (JSON.parse(row.data) as R) : {};
        } catch {
          rec = {};
        }
        // The phone that left is the joiner: JOINT entries go from the local copy until the server's copy arrives.
        const parts = Array.isArray(rec.participants) ? (rec.participants as R[]).filter((p) => p.role !== 'JOINT') : rec.participants;
        await d.runAsync('UPDATE visits SET data = ? WHERE id = ?', [JSON.stringify({ ...rec, role: null, ...(parts !== undefined ? { participants: parts } : {}) }), op.entityId]);
        return;
      }
      if (result.serverRecord && !(await hasNewerOps(op))) await writeRecord(op.entity, result.serverRecord);
      else if (result.serverVersion != null) await setVersion(op.entity, op.entityId, result.serverVersion);
      // Breaks: the server's running break / total are never edited on the phone (its unsent actions are folded on top),
      // so they are taken even while later changes of the day wait (the folded view stays right in between).
      if (op.entity === 'attendance' && result.serverRecord && (await hasNewerOps(op))) {
        const keep = await attendance.extras(op.entityId).catch(() => null);
        if (keep) {
          const s = result.serverRecord;
          await attendance.setExtras(op.entityId, { ...keep, onBreakSince: s.onBreakSince ?? null, breakMinutes: s.breakMinutes ?? keep.breakMinutes ?? 0 });
        }
      }
    },
    async applyChanges(dataset: PullDataset, changes: PullChange[]) {
      const d = await db();
      await d.withTransactionAsync(async () => {
        // Code review 3 D: a full pull after resetRequired notes what it sent (a masters value also by listKey:code).
        if (await resetUnderWay(dataset)) {
          for (const ch of changes) {
            await d.runAsync('INSERT OR IGNORE INTO pull_seen (dataset, id) VALUES (?, ?)', [dataset, ch.id]);
            const m = dataset === 'masters' && ch.record ? masterRecord(ch.record, ch.id) : null;
            if (m) await d.runAsync('INSERT OR IGNORE INTO pull_seen (dataset, id) VALUES (?, ?)', [dataset, `${m.listKey}:${m.code}`]);
            if (m?.id) await d.runAsync('INSERT OR IGNORE INTO pull_seen (dataset, id) VALUES (?, ?)', [dataset, m.id]);
          }
        }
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
          if (dataset === 'beats') {
            // Read-only dataset: the server copy always wins; a record this build cannot read is dropped.
            const b = !ch.deleted && ch.record ? parseBeat(ch.record) : null;
            if (!b) await d.runAsync('DELETE FROM beats WHERE id = ?', [ch.id]);
            else await d.runAsync('INSERT OR REPLACE INTO beats (id, name, data, version, updated_at) VALUES (?,?,?,?,?)', [b.id, b.name, JSON.stringify(ch.record), b.version, Date.now()]);
            continue;
          }
          if (dataset === 'plans') {
            // Read-only dataset: the server copy always wins (tombstone or a record this build cannot read → removed).
            const p = !ch.deleted && ch.record ? parsePlan(ch.record) : null;
            if (ch.deleted) {
              const old = await d.getFirstAsync<{ data: string }>('SELECT data FROM plans WHERE id = ?', [ch.id]);
              const was = old ? parsePlan({ ...JSON.parse(old.data), items: [] }) : null;
              const at = Date.now();
              const note = dropNote(was, ch.cancellation, at);
              if (note) {
                await d.runAsync('INSERT OR REPLACE INTO field_records (entity, id, dataset, version, record, updated_at) VALUES (?,?,?,?,?,?)', [
                  DROPPED_OWN_PLAN, ch.id, DROPPED_OWN_PLAN, null, JSON.stringify(note), at,
                ]);
              }
            }
            await d.runAsync('DELETE FROM plan_items WHERE plan_id = ?', [ch.id]);
            await d.runAsync('DELETE FROM plans WHERE id = ?', [ch.id]);
            if (!p) continue;
            // The plan row keeps the record without items; each item row keeps the server's item as sent (wire names).
            const { items: rawItems, ...head } = ch.record as R & { items?: unknown };
            const rawById = new Map((Array.isArray(rawItems) ? (rawItems as R[]) : []).map((x) => [String(x.id), x]));
            await d.runAsync('INSERT INTO plans (id, kind, period_start, period_end, data, version, updated_at) VALUES (?,?,?,?,?,?,?)', [
              p.id, p.kind, p.periodStart, p.periodEnd, JSON.stringify(head), p.version, Date.now(),
            ]);
            for (const i of p.items) {
              // customer_id: '' for an ACTIVITY item without a customer (column NOT NULL since the Phase 8 migration).
              await d.runAsync('INSERT OR REPLACE INTO plan_items (id, plan_id, date, sequence, visit_id, customer_id, data) VALUES (?,?,?,?,?,?,?)', [
                i.id, p.id, i.date, i.sequence, i.visitId, i.customerId ?? '', JSON.stringify({ ...rawById.get(i.id), planId: p.id }),
              ]);
            }
            continue;
          }
          if (isFieldDataset(dataset)) {
            // PHASE9 §10.3: generic field records (tombstones applied; local work protected; unknown entities kept).
            const act = planFieldChange(dataset, ch, await hasPendingOps(ch.id));
            if (act.kind === 'delete') await d.runAsync('DELETE FROM field_records WHERE entity = ? AND id = ?', [act.entity, act.id]);
            else if (act.kind === 'upsert') {
              await d.runAsync('INSERT OR REPLACE INTO field_records (entity, id, dataset, version, record, updated_at) VALUES (?,?,?,?,?,?)', [
                act.row.entity, act.row.id, act.row.dataset, act.row.version, JSON.stringify(act.row.record), Date.now(),
              ]);
            }
            continue;
          }
          if (dataset === 'customers' && ch.deleted) {
            // §11.8.7: the customer left the caller's scope (reassigned, transferred, moved territory) or was deleted:
            // it goes from the phone even with unsent edits. Those edits are not dropped: every unsynced op on it (queued,
            // held, in conflict, refused — review M3) becomes an issue under Sync (the server would refuse them now), kept
            // with its payload; the user removes it from the phone (logged) or retries once the customer is back.
            // The name is kept with the issue: the row is gone, and the Sync card must still say which customer it was.
            // The push runs before the pull, so an edit may already have been refused (SCOPE_VIOLATION / NOT_FOUND)
            // before this tombstone arrived: it gets the same clear explanation.
            const gone = await d.getFirstAsync<{ name: string | null }>('SELECT name FROM customers WHERE id = ?', [ch.id]);
            await d.runAsync('DELETE FROM customers WHERE id = ?', [ch.id]);
            const details = gone?.name ? { reason: CUSTOMER_LEFT_SCOPE.reason, name: gone.name } : { reason: CUSTOMER_LEFT_SCOPE.reason };
            await d.runAsync(
              `UPDATE outbox SET status = 'FAILED', last_error_code = ?, last_error_message = ?, last_error_details = ?, updated_at = ?
               WHERE entity = 'customer' AND entity_id = ? AND status NOT IN ('SYNCED', 'SYNCING')`,
              [CUSTOMER_LEFT_SCOPE.code, 'Customer is no longer in your list', JSON.stringify(details), Date.now(), ch.id],
            );
            continue;
          }
          // Simulator round 4 H1: the server's placeholder of a day (leave / closed day, no check-in) that this phone's
          // own check-in replaces — not sent yet — is not stored again: one day per date. The server soft-deletes the
          // placeholder when the check-in arrives (its tombstone follows).
          // Code review H1 #5: a day marked by a correction (source CORRECTION) is never such a placeholder: it is stored.
          const byCorrection = dataset === 'attendance' && !ch.deleted && !!ch.record && !ch.record.checkInAt && ch.record.source === 'CORRECTION';
          if (dataset === 'attendance' && !ch.deleted && ch.record && !ch.record.checkInAt && !byCorrection && typeof ch.record.date === 'string' && (await replacedByLocalCheckIn(ch.id, ch.record))) continue;
          // …and a check-in of this phone refused DUPLICATE for that date learns that the day was marked by a correction.
          if (byCorrection && typeof ch.record?.date === 'string' && typeof ch.record.userId === 'string') {
            await d.runAsync(
              `UPDATE outbox SET last_error_details = ? WHERE entity = 'attendance' AND op = 'CREATE' AND status = 'FAILED' AND last_error_code = 'DUPLICATE'
                 AND entity_id IN (SELECT a.id FROM attendance a WHERE a.date = ? AND (a.user_id = ? OR a.user_id IS NULL))`,
              [JSON.stringify({ reason: 'MARKED_BY_CORRECTION', date: ch.record.date, dayId: ch.id }), ch.record.date, ch.record.userId],
            );
          }
          // …and a check-in of this phone refused DUPLICATE learns here whether the server really has a check-in for that
          // date (then it is final, with its own words; otherwise Retry sends it again — refusals.ts checkInOnServer).
          if (dataset === 'attendance' && !ch.deleted && ch.record?.checkInAt && typeof ch.record.date === 'string' && typeof ch.record.userId === 'string') {
            await d.runAsync(
              `UPDATE outbox SET last_error_details = ? WHERE entity = 'attendance' AND op = 'CREATE' AND status = 'FAILED' AND last_error_code = 'DUPLICATE'
                 AND entity_id IN (SELECT a.id FROM attendance a WHERE a.date = ? AND a.user_id = ?)`,
              [JSON.stringify({ reason: 'ALREADY_CHECKED_IN', date: ch.record.date, dayId: ch.id }), ch.record.date, ch.record.userId],
            );
          }
          let handedBack = false;
          if (await hasPendingOps(ch.id)) {
            // Keep the local edit; the push decides (may CONFLICT). Except a customer that is not on the phone any
            // more: it left the caller's scope with unsent edits (§11.8.7, issues kept under Sync) and is now back
            // (reassigned back) — there is no local copy to protect, and skipping it would lose it past the cursor.
            const gone = dataset === 'customers' && !ch.deleted && !!ch.record && !(await d.getFirstAsync('SELECT 1 AS x FROM customers WHERE id = ?', [ch.id]));
            const closedDay = dataset === 'attendance' && !ch.deleted && typeof ch.record?.checkOutAt === 'string' && !!ch.record.checkOutAt && (await onlyDeadOps(ch.id));
            // Review of 6a1e12d (3): only work the server kept for the office after a hand-over is left: the visit's
            // copy on the server (it came back, planned again) replaces the local one; the records stay under Sync.
            handedBack = dataset === 'visits' && !ch.deleted && !!ch.record && (await onlyDeadOps(ch.id, handedOver));
            if (!gone && !closedDay && !handedBack) continue;
          }
          const table = dataset === 'customers' ? 'customers' : dataset === 'visits' ? 'visits' : 'attendance';
          if (ch.deleted && table === 'visits') await noteVisitsLeaving(d, '?', [ch.id]);
          if (ch.deleted) await d.runAsync(`DELETE FROM ${table} WHERE id = ?`, [ch.id]);
          // a follow-up asked in the handed-over work is not this visit's any more (review of 3d78a62, Y6)
          // (not when the server's copy is completed again: that follow-up is the new completion's, Y7)
          else if (ch.record) await writeRecord(ch.entity, handedBack && !ch.record.completedAt ? { ...ch.record, [FOLLOW_UP_REQUESTED_KEY]: null } : ch.record);
        }
      });
    },
    /** After a dataset's pull completed: plans older than the server's 35-day window are pruned (§11.7). */
    async afterPull(dataset: PullDataset) {
      if (dataset === 'plans') await plans.pruneEndedBefore(dayMinus(today(), plansWindow(opts.plansWindowDays?.())));
    },
    async beginReset(dataset: PullDataset) {
      const d = await db();
      await d.withTransactionAsync(async () => {
        await d.runAsync('DELETE FROM pull_seen WHERE dataset = ?', [dataset]);
        await d.runAsync('INSERT OR REPLACE INTO sync_cursors (dataset, cursor) VALUES (?, ?)', [RESET_MARK + dataset, '1']);
      });
    },
    async finishReset(dataset: PullDataset) {
      if (!(await resetUnderWay(dataset))) return;
      const d = await db();
      const seen = 'SELECT id FROM pull_seen WHERE dataset = ?';
      const unsent = "SELECT entity_id FROM outbox WHERE status != 'SYNCED'";
      await d.withTransactionAsync(async () => {
        if (dataset === 'plans') {
          await d.runAsync(`DELETE FROM plan_items WHERE plan_id NOT IN (${seen})`, [dataset]);
          await d.runAsync(`DELETE FROM plans WHERE id NOT IN (${seen})`, [dataset]);
        } else if (dataset === 'masters') {
          await d.runAsync(`DELETE FROM masters WHERE id NOT IN (${seen}) AND list_key || ':' || code NOT IN (${seen})`, [dataset, dataset]);
        } else if (dataset === 'terminology') {
          await d.runAsync(`DELETE FROM terminology WHERE key NOT IN (${seen})`, [dataset]);
        } else if (dataset === 'beats') {
          await d.runAsync(`DELETE FROM beats WHERE id NOT IN (${seen})`, [dataset]);
        } else if (isFieldDataset(dataset)) {
          await d.runAsync(`DELETE FROM field_records WHERE dataset = ? AND id NOT IN (${seen}) AND id NOT IN (${unsent})`, [dataset, dataset]);
        } else {
          const table = ({ customers: 'customers', visits: 'visits', attendance: 'attendance' } as Record<string, string>)[dataset];
          if (table === 'visits') await noteVisitsLeaving(d, `SELECT id FROM visits WHERE id NOT IN (${seen}) AND id NOT IN (${unsent})`, [dataset]);
          if (table) await d.runAsync(`DELETE FROM ${table} WHERE id NOT IN (${seen}) AND id NOT IN (${unsent})`, [dataset]);
        }
        await d.runAsync('DELETE FROM pull_seen WHERE dataset = ?', [dataset]);
        await d.runAsync('DELETE FROM sync_cursors WHERE dataset = ?', [RESET_MARK + dataset]);
      });
    },
    async resetDataset(dataset: PullDataset) {
      const d = await db();
      // A reset under way ends here (the rows go now).
      await d.runAsync('DELETE FROM pull_seen WHERE dataset = ?', [dataset]);
      await d.runAsync('DELETE FROM sync_cursors WHERE dataset = ?', [RESET_MARK + dataset]);
      if (dataset === 'plans') {
        await d.runAsync('DELETE FROM plan_items');
        await d.runAsync('DELETE FROM plans');
        return;
      }
      if (isFieldDataset(dataset)) {
        // Records with unsynced local work stay (the user's own work), like the other datasets.
        await d.runAsync("DELETE FROM field_records WHERE dataset = ? AND id NOT IN (SELECT entity_id FROM outbox WHERE status != 'SYNCED')", [dataset]);
        return;
      }
      const table = { customers: 'customers', visits: 'visits', attendance: 'attendance', masters: 'masters', terminology: 'terminology', beats: 'beats' }[dataset];
      if (table === 'masters' || table === 'terminology' || table === 'beats') await d.runAsync(`DELETE FROM ${table}`);
      else {
        if (table === 'visits') await noteVisitsLeaving(d, "SELECT id FROM visits WHERE id NOT IN (SELECT entity_id FROM outbox WHERE status != 'SYNCED')", []);
        await d.runAsync(`DELETE FROM ${table} WHERE id NOT IN (SELECT entity_id FROM outbox WHERE status != 'SYNCED')`);
      }
    },
    async applyServerRecord(entity: SyncEntity, record: R) {
      await writeRecord(entity, record);
    },
    /**
     * Simulator run M1 — server wins after the user removed a refused op: the local copy of the record goes (unless
     * other unsynced work is on it) so the next full pull of its dataset brings the server's copy back.
     */
    async forgetRecord(entity: string, id: string, toUserName: string | null = null) {
      const d = await db();
      const keep = "SELECT entity_id FROM outbox WHERE status != 'SYNCED'";
      const table = ({ customer: 'customers', visit: 'visits', attendance: 'attendance' } as Record<string, string>)[entity];
      if (table === 'visits') await noteVisitsLeaving(d, `SELECT id FROM visits WHERE id = ? AND id NOT IN (${keep})`, [id], toUserName);
      if (table) await d.runAsync(`DELETE FROM ${table} WHERE id = ? AND id NOT IN (${keep})`, [id]);
      else await d.runAsync(`DELETE FROM field_records WHERE entity = ? AND id = ? AND id NOT IN (${keep})`, [entity, id]);
    },
  };

  /**
   * P11-M71: a visit leaving the phone (tombstone, full load, server wins, hand-over settled) while a form typed for it
   * is still a draft: what the Sync centre needs to name it afterwards (customer, date, who has it now when known) is
   * kept beside the draft (field_records entity VISIT_LEFT_ENTITY, a dataset no pull touches). Same transaction.
   */
  async function noteVisitsLeaving(d: SQLiteDatabase, idsSql: string, params: SQLiteBindValue[], toUserName: string | null = null) {
    const at = Date.now();
    await d.runAsync(
      `INSERT OR REPLACE INTO field_records (entity, id, dataset, version, record, updated_at)
       SELECT '${VISIT_LEFT_ENTITY}', v.id, '${VISIT_LEFT_ENTITY}', NULL,
         json_object('visitId', v.id, 'customerId', v.customer_id, 'customerName', COALESCE((SELECT c.name FROM customers c WHERE c.id = v.customer_id), CASE WHEN json_valid(v.data) THEN COALESCE(json_extract(v.data, '$.customerName'), json_extract(v.data, '$.customer.name')) END),
           'plannedDate', v.planned_date, 'leftAt', ?,
           'toUserName', ?),
         ?
       FROM visits v WHERE v.id IN (${idsSql})
         AND EXISTS (SELECT 1 FROM field_records f WHERE f.entity = '${VISIT_FORM_DRAFT_ENTITY}' AND ${DRAFT_OF_VISIT_SQL})`,
      [at, toUserName, at, ...params],
    );
  }

  /** Code review 3 D: a full pull after resetRequired has not reached its last page yet (kept across restarts). */
  async function resetUnderWay(dataset: PullDataset): Promise<boolean> {
    const d = await db();
    return !!(await d.getFirstAsync('SELECT 1 AS x FROM sync_cursors WHERE dataset = ?', [RESET_MARK + dataset]));
  }

  async function hasNewerOps(op: OutboxOperation) {
    const d = await db();
    // Only changes still to send (a closed copy kept as history — code review 3 A — is not a newer change).
    const r = await d.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE entity_id = ? AND seq > ? AND status != 'SYNCED'", [op.entityId, op.seq]);
    return (r?.n ?? 0) > 0;
  }
  async function setVersion(entity: string, id: string, version: number) {
    const d = await db();
    if (FIELD_ENTITY_DATASET[entity]) {
      await d.runAsync('UPDATE field_records SET version = ? WHERE entity = ? AND id = ?', [version, entity, id]);
      return;
    }
    const table = entity === 'customer' ? 'customers' : entity === 'visit' ? 'visits' : 'attendance';
    await d.runAsync(`UPDATE ${table} SET version = ? WHERE id = ?`, [version, id]);
  }

  async function outboxCounts() {
    const d = await db();
    const rows = await d.getAllAsync<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM outbox GROUP BY status');
    return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Partial<Record<SyncStatus, number>>;
  }

  return { customers, beats, plans, visits, attendance, fieldRecords, masters, terminology, forms, approvals, applier, outboxCounts, opLog };
}


/** Review M8: the lat/lng box around `p` that holds every point within `radiusM` (null without a point). */
export function boundingBox(p: { lat?: number | null; lng?: number | null }, radiusM: number): { minLat: number; maxLat: number; minLng: number; maxLng: number } | null {
  if (typeof p.lat !== 'number' || typeof p.lng !== 'number' || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
  const dLat = radiusM / 111_320;
  const cos = Math.cos((p.lat * Math.PI) / 180);
  // Near the poles the box spans every longitude.
  const dLng = cos > 1e-6 ? Math.min(180, radiusM / (111_320 * cos)) : 180;
  // A little slack so rounding never drops a point right on the radius (the matcher measures exactly).
  const k = 1.01;
  return { minLat: p.lat - dLat * k, maxLat: p.lat + dLat * k, minLng: p.lng - dLng * k, maxLng: p.lng + dLng * k };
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
    sequence: stopNo(r.sequence), status: String(r.status), outcome: str(r.outcome), notes: str(r.notes),
    missedReason: str(r.missedReason), checkInAt: str(r.checkInAt), checkInLat: num(r.checkInLat), checkInLng: num(r.checkInLng),
    completedAt: str(r.completedAt), version: num(r.version),
    checkOutAt: str(r.checkOutAt), checkOutLat: num(r.checkOutLat), checkOutLng: num(r.checkOutLng),
    userId: str(r.userId ?? r.user_id),
  };
}
function fromCamelAttendance(r: R): Attendance {
  return {
    id: String(r.id), date: String(r.date), checkInAt: str(r.checkInAt), checkInLat: num(r.checkInLat), checkInLng: num(r.checkInLng),
    checkOutAt: str(r.checkOutAt), checkOutLat: num(r.checkOutLat), checkOutLng: num(r.checkOutLng), version: num(r.version),
    userId: str(r.userId),
  };
}
export type Repositories = ReturnType<typeof createRepositories>;

function fieldRowFromDb(r: R): FieldRecordRow {
  return {
    entity: String(r.entity), id: String(r.id), dataset: String(r.dataset), version: num(r.version), record: parseStoredRecord(r.record),
    updatedAt: Number(r.updated_at ?? 0),
  };
}
