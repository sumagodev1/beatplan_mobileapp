import { FIELD_REASONS } from '../core/api/errorText';
/**
 * Sync centre grouping and the "why on hold" message (pure, unit-tested; no React Native imports).
 * M-M1: work held until the organization turns a feature / the subscription back on is its own neutral group,
 * never an issue (red) and never in alert badges.
 */
import { isModuleEnabled, showsSubscriptionInactive, type ModuleSet } from '../core/modules';
import { isHeldOp, permanentForbidden, type OutboxOperation } from '../core/sync/types';
import { forbiddenInfo, LOCATION_DISCLOSURE_REASON } from '../core/authz';
export {
  alreadyOnServer, canDiscard, checkInDuplicate, checkInOnServer, checkInRefusedAgain, completionRefusal, correctionNeeded, DUPLICATE, EVIDENCE_REQUIRED, evidenceMissing,
  evidenceResolvable, leftScopeIssue, RESOLVABLE_EVIDENCE, retryUseless, collapseLeftScope, customerLeftScope,
} from '../core/sync/refusals';

export type SyncTab = 'queue' | 'conflicts' | 'failed' | 'hold';
export const SYNC_TABS: readonly SyncTab[] = ['queue', 'conflicts', 'failed', 'hold'];
/** Tabs whose count is an alert (red). Queue and On hold are neutral. */
export const ALERT_TABS: ReadonlySet<SyncTab> = new Set<SyncTab>(['conflicts', 'failed']);

/**
 * Sim run 2 M2: the Sync centre's counts include files — waiting files are queued work, refused / missing files are
 * issues — so "Everything is synced" never shows above a file that did not reach the server.
 */
/**
 * Simulator report 1, F10: task comments on the phone count too — waiting ones in the queue; refused ones and those
 * that could not be confirmed (they wait for the person's decision) as issues.
 */
export function syncTabCounts(
  lists: Record<SyncTab, readonly unknown[]>,
  files: { pending: number; failed: number; missing: number; held: number },
  comments: readonly { state: string }[] = [],
): Record<SyncTab, number> {
  const commentsIn = (...states: string[]) => comments.filter((c) => states.includes(c.state)).length;
  return {
    queue: lists.queue.length + Math.max(0, files.pending - files.held) + commentsIn('WAITING'), // `held` is part of `pending`
    conflicts: lists.conflicts.length,
    failed: lists.failed.length + files.failed + files.missing + commentsIn('FAILED', 'UNCONFIRMED'),
    hold: lists.hold.length + files.held,
  };
}

export function groupOperations(ops: readonly OutboxOperation[]): Record<SyncTab, OutboxOperation[]> {
  return {
    queue: ops.filter((o) => o.status === 'QUEUED' || o.status === 'SYNCING'),
    conflicts: ops.filter((o) => o.status === 'CONFLICT'),
    failed: ops.filter((o) => o.status === 'FAILED' || (o.status === 'BLOCKED_BY_POLICY' && !isHeldOp(o))),
    hold: ops.filter(isHeldOp),
  };
}

type BootLike = { modules?: ModuleSet; tenant?: { subscriptionActive?: boolean | null } | null } | null | undefined;

/**
 * Message next to the held items (M-M2): the subscription message while it is not active, else the same
 * "turned off" message as Home for the held items' modules that are still off; null when nothing is off.
 */
export function heldReason(boot: BootLike, heldModules: readonly string[]): { kind: 'subscription' } | { kind: 'modules'; keys: string[] } | null {
  if (showsSubscriptionInactive(boot)) return { kind: 'subscription' };
  const keys = [...new Set(heldModules)].filter((k) => !isModuleEnabled(boot?.modules, k));
  return keys.length ? { kind: 'modules', keys } : null;
}

export interface OpTitleDeps {
  statusLabel: (code: unknown) => string;
  opLabel: string;
  entityLabel: string;
  date: string;
  t: (key: string, opts?: Record<string, unknown>) => string;
  /** Name of the record on the phone (customers; a visit's outlet), when the payload has none. */
  recordName?: string | null;
}

/** Human title for an outbox item: a name, a workflow state, check-in/out with the day, never a raw id. */
export function opTitle(op: Pick<OutboxOperation, 'entity' | 'op' | 'action' | 'payload' | 'lastErrorDetails'>, d: OpTitleDeps): string {
  const p = (op.payload ?? {}) as Record<string, unknown>;
  if (p.name) return String(p.name);
  // A customer edit sends only the changed fields: the name stored on the phone, or (customer gone from the phone,
  // §11.8.7) the name kept with the issue.
  if (op.entity === 'customer') {
    const kept = op.lastErrorDetails?.name;
    if (d.recordName) return d.recordName;
    if (typeof kept === 'string' && kept) return kept;
  }
  // Simulator run L3: a visit card names its outlet, with what happened ("Shree Stores · Completed").
  if (op.entity === 'visit' && d.recordName) {
    const what = p.status ? d.statusLabel(p.status) : op.action ? d.opLabel : null;
    return what ? `${d.recordName} · ${what}` : d.recordName;
  }
  if (op.entity === 'attendance') {
    // Simulator low: "Start field work" (an ACTION) is not a check-out.
    if (op.op === 'ACTION' && op.action) return d.t('sync.opTitle.record', { entity: d.opLabel, date: d.date });
    return d.t(op.op === 'CREATE' ? 'sync.opTitle.attendanceIn' : 'sync.opTitle.attendanceOut', { date: d.date });
  }
  if (p.status) return d.statusLabel(p.status);
  if (op.action) return d.opLabel;
  return d.t('sync.opTitle.record', { entity: d.entityLabel, date: d.date });
}


/**
 * Review L6: a queued op that waits behind an earlier op of the same record which is blocked (refused for
 * authorization) or in conflict. The engine keeps record order, so it is not sent until that one is resolved; the card
 * says so instead of looking stuck. (Ops behind held ops are held themselves and explained as such.)
 */
export function waitsForEarlierChange(
  op: Pick<OutboxOperation, 'entityId' | 'seq' | 'status'>,
  all: readonly Pick<OutboxOperation, 'entityId' | 'seq' | 'status' | 'lastErrorCode'>[],
): boolean {
  if (op.status !== 'QUEUED') return false;
  return all.some(
    (o) => o.entityId === op.entityId && o.seq < op.seq && (o.status === 'CONFLICT' || (o.status === 'BLOCKED_BY_POLICY' && !isHeldOp(o as OutboxOperation))),
  );
}

/** Any op refused because the role lacks a permission (Issues shows "ask your administrator" guidance once). */
export function hasPermissionRefusals(ops: readonly Pick<OutboxOperation, 'lastErrorCode' | 'lastErrorDetails' | 'status'>[]): boolean {
  return ops.some((o) => o.status !== 'SYNCED' && !!forbiddenInfo(o)?.permission);
}

/**
 * Readable reason of an op refused for authorization (PHASE4: push FORBIDDEN { permission } / { reason }), or null for
 * any other error (the generic error text applies). `code` is what support needs ("FORBIDDEN · customer.record.create").
 * It stays under Issues (never "On hold": only the organization's module / subscription switches are held).
 */
export function forbiddenText(op: Pick<OutboxOperation, 'lastErrorCode' | 'lastErrorDetails'>): { key: string; code: string; disclosure: boolean } | null {
  const info = forbiddenInfo(op);
  if (!info) return null;
  if (info.reason === LOCATION_DISCLOSURE_REASON) return { key: 'sync.forbiddenDisclosure', code: `FORBIDDEN · ${info.reason}`, disclosure: true };
  // Review M11: held until today's "Start field work" is accepted, then sent automatically.
  if (info.reason === 'FIELD_WORK_NOT_STARTED') return { key: 'errors.field.FIELD_WORK_NOT_STARTED', code: `FORBIDDEN · ${info.reason}`, disclosure: false };
  // Simulator re-test (1): refused for a rule of the work itself (ATTENDANCE_REQUIRED …), not a permission.
  if (permanentForbidden(op.lastErrorCode, op.lastErrorDetails)) {
    const known = !!info.reason && (FIELD_REASONS as readonly string[]).includes(info.reason);
    return { key: known ? `errors.field.${info.reason}` : 'errors.FORBIDDEN_permanent', code: info.reason ? `FORBIDDEN · ${info.reason}` : 'FORBIDDEN', disclosure: false };
  }
  // PHASE7 §11.7.4: a transition with several permissions names them all (any one of them is enough).
  const keys = info.anyOf.length > 1 ? info.anyOf.join(' / ') : info.permission;
  return {
    key: info.permission ? 'sync.forbiddenPermission' : 'errors.FORBIDDEN',
    code: keys ? `FORBIDDEN · ${keys}` : 'FORBIDDEN',
    disclosure: false,
  };
}


/**
 * What the Conflict Manager shows for each copy. A customer edit compares the fields the edit changed (its payload),
 * never the customer's status code; visits keep notes / workflow state.
 */
/**
 * Sim run 2 C2: an attendance conflict names the times on both sides (it showed nothing). My side: the check-in /
 * check-out I made (its own time, the operation's clientTime when the payload has none). Server side: its check-in and
 * check-out, or that the day is still open.
 */
export type AttendanceConflictText = { when: (iso: string) => string; mineAt: string; t: (key: string, o?: Record<string, unknown>) => string };
export function attendanceConflictValue(payload: Record<string, unknown>, record: Record<string, unknown>, a: AttendanceConflictText): string {
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  if (record === payload) {
    const parts: string[] = [];
    const inAt = str(payload.checkInAt);
    if (inAt) parts.push(a.t('sync.att.in', { time: a.when(inAt) }));
    if (payload.checkOut === true || str(payload.checkOutAt)) parts.push(a.t('sync.att.out', { time: a.when(str(payload.checkOutAt) ?? a.mineAt) }));
    return parts.join(' · ') || a.when(a.mineAt);
  }
  const inAt = str(record.checkInAt);
  const outAt = str(record.checkOutAt);
  return [inAt ? a.t('sync.att.in', { time: a.when(inAt) }) : null, outAt ? a.t('sync.att.out', { time: a.when(outAt) }) : a.t('sync.att.notOut')].filter(Boolean).join(' · ');
}

export function conflictValue(
  entity: string,
  payload: Record<string, unknown>,
  record: Record<string, unknown>,
  statusLabel: (code: unknown) => string,
  att?: AttendanceConflictText,
): string {
  if (entity === 'attendance' && att) return attendanceConflictValue(payload, record, att);
  if (entity === 'customer') {
    const keys = Object.keys(payload).filter((k) => k !== 'duplicateOverride' && k !== 'version' && (payload[k] === null || typeof payload[k] !== 'object'));
    if (keys.length) return keys.map((k) => (record[k] === null || record[k] === undefined || record[k] === '' ? '—' : String(record[k]))).join(' · ');
  }
  return record.notes ? String(record.notes) : statusLabel(record.status);
}

/**
 * Simulator round 3: a customer conflict names each field my change touched, with both values (it showed the values
 * only). Wire name → the customer screen's label key; the position (lat / lng / accuracy / time) is one line. Fields
 * without a known label (and contacts / extra fields, compared on the customer screen) are left out; no line → null.
 */
const CUSTOMER_FIELD_LABEL: Record<string, string> = {
  name: 'customers.name', phone: 'customers.phone', email: 'customers.email', taxId: 'customers.taxId', category: 'customers.category',
  type: 'customers.type', customerClass: 'customers.class', priority: 'customers.priority', visitFrequency: 'customers.frequency',
  visitEveryDays: 'customers.everyDays', address: 'customers.address', city: 'customers.city', pinCode: 'customers.pincode', pincode: 'customers.pincode',
  lat: 'customers.location', lng: 'customers.location', locationAccuracyM: 'customers.location', locationCapturedAt: 'customers.location',
};
export function customerConflictLines(
  payload: Record<string, unknown>,
  server: Record<string, unknown> | null,
  t: (key: string) => string,
  empty = '—',
): RecordConflictLine[] | null {
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? empty : typeof v === 'object' ? empty : String(v));
  const lines: RecordConflictLine[] = [];
  for (const key of Object.keys(payload)) {
    const labelKey = CUSTOMER_FIELD_LABEL[key];
    if (!labelKey || lines.some((l) => l.key === labelKey)) continue;
    if (labelKey === 'customers.location') {
      const at = (r: Record<string, unknown> | null) => (r && typeof r.lat === 'number' && typeof r.lng === 'number' ? `${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}` : empty);
      lines.push({ key: labelKey, label: t(labelKey), mine: at(payload), server: at(server) });
      continue;
    }
    // the server record may use the local name (pincode) or the wire name (pinCode)
    const sv = server ? (server[key] ?? (key === 'pinCode' ? server.pincode : undefined)) : undefined;
    lines.push({ key: labelKey, label: t(labelKey), mine: show(payload[key]), server: show(sv) });
  }
  return lines.length ? lines.map((l) => ({ ...l, key: l.key.replace('customers.', '') })) : null;
}

/**
 * Simulator M1 — a custom-record conflict names the fields (labels from the entity schema) with both values, never the
 * raw keys. Only the fields my change touched. `schema` = the entity's published schema (null: the key is shown as
 * a last resort, and values as text).
 */
export type RecordConflictLine = { key: string; label: string; mine: string; server: string };
type SchemaLike = { fields?: readonly { key: string; labels?: Record<string, string | undefined> | null; options?: readonly { value: string; labels?: Record<string, string | undefined> }[] | string }[] } | null;
export function recordConflictLines(
  payload: Record<string, unknown>,
  server: Record<string, unknown> | null,
  schema: SchemaLike,
  lang: string,
  empty = '—',
): RecordConflictLine[] {
  const mineData = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
  const serverData = (server?.data && typeof server.data === 'object' ? server.data : {}) as Record<string, unknown>;
  const pick = (labels: Record<string, string | undefined> | null | undefined) => (labels ? labels[lang] || labels.en || Object.values(labels).find(Boolean) || null : null);
  const text = (key: string, v: unknown): string => {
    if (v == null || v === '') return empty;
    const f = schema?.fields?.find((x) => x.key === key);
    const opts = f && Array.isArray(f.options) ? f.options : null;
    const one = (x: unknown) => {
      const o = opts?.find((y) => y.value === x);
      return (o && pick(o.labels)) || (typeof x === 'object' ? null : String(x));
    };
    if (Array.isArray(v)) return v.map(one).filter(Boolean).join(', ') || empty;
    if (typeof v === 'boolean') return v ? '✓' : '✗';
    return one(v) ?? empty;
  };
  return Object.keys(mineData).map((key) => {
    const f = schema?.fields?.find((x) => x.key === key);
    return { key, label: pick(f?.labels) ?? key, mine: text(key, mineData[key]), server: text(key, serverData[key]) };
  });
}
