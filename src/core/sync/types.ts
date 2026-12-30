/** Offline-first sync contract (BUILD_GUIDE F.7). Mirrors beatplan_back /mobile/sync/push|pull. */
import type { UnsentWork } from '../unsent';
/**
 * Approval decisions are NOT sync entities (F.7: approvals require online, PHASE6_CONTRACT §11.6). Outbox rows with
 * entity `approval` left by builds before 2026-12-16 are taken out at start (src/core/approvals.ts legacy notes).
 */
export type SyncEntity = 'customer' | 'visit' | 'attendance' | Phase9SyncEntity;
/**
 * PHASE9_CONTRACT §10.3: new push entities. The phone stores and queues them now (screens are Phase 10); the server's
 * per-op validation answers REJECTED / VALIDATION_FAILED for an entity it does not know yet (older server), which the
 * Sync centre shows like any refused op — nothing is dropped.
 */
export type Phase9SyncEntity = 'attendance_correction' | 'leave_request' | 'task' | 'expense_claim' | Phase10SyncEntity;
/** PHASE10 §11.2: offline custom records and form submissions (module `dynamic_entities`), kept as field records. */
export type Phase10SyncEntity = 'entity_record' | 'form_submission';
export const PHASE9_SYNC_ENTITIES: readonly Phase9SyncEntity[] = ['attendance_correction', 'leave_request', 'task', 'expense_claim', 'entity_record', 'form_submission'];
export type SyncOp = 'CREATE' | 'UPDATE' | 'DELETE' | 'ACTION';

/** Per-item status shown in the UI. NOT_SYNCED = local draft never queued. */
export type SyncStatus = 'NOT_SYNCED' | 'QUEUED' | 'SYNCING' | 'SYNCED' | 'FAILED' | 'CONFLICT' | 'BLOCKED_BY_POLICY';

export type PushResultStatus =
  | 'ACCEPTED'
  | 'REJECTED'
  | 'CONFLICT'
  | 'RETRYABLE_FAILURE'
  | 'BLOCKED_BY_POLICY'
  | 'DUPLICATE_ALREADY_PROCESSED';
/** The server has the change (now, or already from an earlier try). Everything else leaves it on the phone. */
const ACCEPTED_STATUSES = ['ACCEPTED', 'DUPLICATE_ALREADY_PROCESSED'] as const satisfies readonly PushResultStatus[];
export const isAcceptedStatus = (s: PushResultStatus): s is (typeof ACCEPTED_STATUSES)[number] => (ACCEPTED_STATUSES as readonly PushResultStatus[]).includes(s);

/**
 * How a closed op ended without being applied as sent: SERVER_WON / SUPERSEDED (Conflict Manager), USED_EXISTING (a
 * suspected duplicate the user replaced with an existing customer, PHASE7 §4), DISCARDED (the user removed an op that
 * can never be sent from the phone — e.g. its customer left their scope; kept, with its payload, in the local log).
 */
/** OBSOLETE (simulator round 3 T3): a later change that no longer fits the server's copy kept by the person. */
export type Resolution = 'SERVER_WON' | 'SUPERSEDED' | 'USED_EXISTING' | 'DISCARDED' | 'OBSOLETE' | null;

export type OutboxOperation = {
  operationId: string;
  /** Monotonic local sequence: defines push order (dependency order). */
  seq: number;
  entity: SyncEntity;
  entityId: string;
  op: SyncOp;
  action?: string | null;
  payload: Record<string, unknown>;
  baseVersion: number | null;
  /** operationId that must be SYNCED before this one may be pushed. */
  dependsOn?: string | null;
  status: SyncStatus;
  attempts: number;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  /** Server error details of the last refusal (e.g. FORBIDDEN { permission } / { reason }). */
  lastErrorDetails?: Record<string, unknown> | null;
  nextAttemptAt: number;
  serverRecord?: Record<string, unknown> | null;
  resolution?: Resolution;
  clientTime: string;
  createdAt: number;
  updatedAt: number;
  /**
   * Code review 3 F: the change this op made to the phone's copy when it was queued, in the server record's shape
   * (camelCase; for a visit its extras too). Re-applied on top of the server's copy when an earlier change of the same
   * record is discarded, so the phone keeps showing exactly what is still queued. Absent → an UPDATE's payload.
   */
  localChange?: Record<string, unknown> | null;
};

export type NewOperation = Pick<OutboxOperation, 'entity' | 'entityId' | 'op' | 'payload' | 'baseVersion'> & {
  action?: string | null;
  dependsOn?: string | null;
  /** Sim run 2 C2: the moment the person acted (kept when a conflict is resolved "keep mine"); default now. */
  clientTime?: string;
  /** Code review 3 F: see OutboxOperation.localChange. */
  localChange?: Record<string, unknown> | null;
};

export type PushRequestItem = {
  operationId: string;
  entity: SyncEntity;
  entityId: string;
  op: SyncOp;
  action?: string | null;
  payload: Record<string, unknown>;
  baseVersion: number | null;
  clientTime: string;
};

export type PushResult = {
  operationId: string;
  status: PushResultStatus;
  serverVersion?: number;
  serverRecord?: Record<string, unknown>;
  /**
   * details (optional): PHASE4 FORBIDDEN carries { permission } or { reason: 'LOCATION_DISCLOSURE' }; PHASE7 §11.5
   * customer ops: DUPLICATE_SUSPECTED { candidates }, VALIDATION_FAILED { issues[{path, code}] }, DUPLICATE { field }.
   */
  error?: { code: string; message: string; details?: PushErrorDetails };
};

/**
 * `beats` (PHASE7 §5): assigned beats with their customer sequence, read-only. `plans` (PHASE8 §3): my weekly / daily
 * plans with their items, read-only (delta + tombstones).
 */
export type PullDataset = 'customers' | 'visits' | 'attendance' | 'masters' | 'terminology' | 'beats' | 'plans' | Phase9PullDataset;
/**
 * PHASE9_CONTRACT §10.3: new pull datasets (`tasks` assigned to me, own `expenses` claims, `leave` = own requests +
 * balances + own corrections). Kept as generic field records (core/fieldwork/records.ts); unknown records are kept.
 */
export type Phase9PullDataset = 'tasks' | 'expenses' | 'leave' | 'entity_records';
/** + PHASE10 §11.2 `entity_records` (own records of `mobileOffline` entities). */
export const PHASE9_PULL_DATASETS: readonly Phase9PullDataset[] = ['tasks', 'expenses', 'leave', 'entity_records'];

export type PullChange = {
  entity: string;
  id: string;
  version: number;
  deleted: boolean;
  record?: Record<string, unknown>;
  /** PHASE10 §11.9.7, dataset `plans`: why a cancelled / rejected plan left the pull (absent: deleted, or an older server). */
  cancellation?: { status: string; reason: string | null; kind: string; date: string; weekPlanId: string | null };
};

export type PullResponse = {
  changes: PullChange[];
  nextCursor: string;
  hasMore: boolean;
  resetRequired: boolean;
};

/**
 * PHASE9_CONTRACT §3.2: the push body carries the phone's clock when it SENT the batch (`deviceTime`); the server
 * computes the skew (deviceTime − server receive time) and corrects each op's `clientTime` with it (bounded,
 * CLOCK_SKEW flag beyond tolerance). Older servers ignore the field (the envelope is not strict).
 */
/** `unsent` (P11-C51): what stays on the phone besides this push, numbers only; only to a server with UNSENT_COUNTS. */
/** `forUserId` (P11-C82): the person these operations belong to; only to a server with FOR_USER_ID. */
export type PushMeta = { deviceTime: string; unsent?: UnsentWork; forUserId?: string };

export interface SyncTransport {
  push(operations: PushRequestItem[], meta?: PushMeta): Promise<PushResult[]>;
  pull(dataset: PullDataset, cursor: string | null): Promise<PullResponse>;
}

/** Persistence for the outbox. Implemented with SQLite in the app and in-memory in tests. */
/** Review H7: how many SYNCED operations the outbox lists as history (every unsynced one is always listed). */
export const SYNCED_HISTORY = 500;

/**
 * The phone's outbox. SqliteOutboxStore is the one the app uses; MemoryOutboxStore (tests, web preview) follows the same
 * rules — order, queue places, history cap, unique ids and places — checked by outboxStoreContract.test.ts against both.
 */
export interface OutboxStore {
  insert(op: OutboxOperation): Promise<void>;
  get(operationId: string): Promise<OutboxOperation | null>;
  update(operationId: string, patch: Partial<OutboxOperation>): Promise<void>;
  remove(operationId: string): Promise<void>;
  /** All ops in QUEUED state, ordered by seq. */
  listQueued(): Promise<OutboxOperation[]>;
  listAll(): Promise<OutboxOperation[]>;
  nextSeq(): Promise<number>;
  /** Crash recovery: anything left SYNCING by a killed app goes back to QUEUED. */
  resetInFlight(): Promise<number>;
  /**
   * Give an op a new operationId, keeping its place (seq) and everything else; ops that depend on it follow. Used when
   * the user re-sends a refused op with a changed payload (the server remembers the refusal under the old id).
   */
  rekey(oldId: string, newId: string): Promise<void>;
  /** Review L8: ops of one record not on the server yet (status ≠ SYNCED), by seq — indexed (entity_id, seq). */
  listUnsyncedFor?(entityId: string): Promise<OutboxOperation[]>;
  /** Review H7: drop old SYNCED history nothing refers to (never an unsynced op). */
  pruneSynced?(before: number, keep?: number): Promise<number>;
  /**
   * Code review 3 A: give ops new queue places. `places` maps operationId → seq; the seqs are a permutation of the ops'
   * own seqs (unique at the end, never in between visible to anyone: one statement / one transaction).
   */
  reorder?(places: ReadonlyMap<string, number>): Promise<void>;
}

/** Applies server data to local tables. */
export interface LocalApplier {
  /** Server accepted an op: store the authoritative version/record. */
  onAccepted(op: OutboxOperation, result: PushResult): Promise<void>;
  /** Apply pulled changes. Must skip entities with unsynced local ops (they will be pushed/conflict). */
  applyChanges(dataset: PullDataset, changes: PullChange[]): Promise<void>;
  /** Full reset of a dataset (cursor expired / scope changed). */
  resetDataset(dataset: PullDataset): Promise<void>;
  /**
   * Code review 3 D: the server asked for a full pull again (resetRequired). The local rows STAY (a pull cut short
   * never leaves the person without today's work); from now on the ids the pull sends are noted, also across restarts.
   */
  beginReset?(dataset: PullDataset): Promise<void>;
  /**
   * Code review 3 D: the full pull reached its last page: rows it did not send go (out of scope, deleted), never a row
   * with unsent work. Nothing when no reset is under way.
   */
  finishReset?(dataset: PullDataset): Promise<void>;
  /** Optional: the dataset's pull reached its last page in this run (housekeeping such as the plans prune, §11.7). */
  afterPull?(dataset: PullDataset): Promise<void>;
  /** Conflict resolved in favour of the server: overwrite local record. */
  applyServerRecord(entity: SyncEntity, record: Record<string, unknown>): Promise<void>;
  /** Optional: drop the local copy of a record without unsynced work (it comes again with a full pull). */
  /** `toUserName`: a visit handed to that person (kept beside a draft left for it, P11-M71). */
  forgetRecord?(entity: string, id: string, toUserName?: string | null): Promise<void>;
}

export interface CursorStore {
  get(dataset: PullDataset): Promise<string | null>;
  set(dataset: PullDataset, cursor: string | null): Promise<void>;
}

export type SyncReport = {
  pushed: number;
  accepted: number;
  conflicts: number;
  failed: number;
  retrying: number;
  pulled: number;
  /** Ops the server answered BLOCKED_BY_POLICY (kept on the phone, not failed). */
  blocked: number;
  /** Pull datasets skipped because their module is not enabled. */
  skippedDatasets?: PullDataset[];
  error?: string;
  skipped?: 'OFFLINE' | 'ALREADY_RUNNING' | 'BLOCKED' | 'PAUSED';
};

/**
 * Outbox counts for badges. Everything except SYNCED is unsynced work (see unsyncedTotal).
 * `blocked` = BLOCKED_BY_POLICY ops that need the user (an issue); `held` = ops kept on the phone until the
 * organization turns a feature / the subscription back on (MODULE_NOT_ENABLED / SUBSCRIPTION_EXPIRED): not an
 * issue of the user, so never red and never in alert badges — but still unsynced work.
 */
export type SyncCounts = { pending: number; failed: number; conflicts: number; blocked: number; held: number };

export const EMPTY_COUNTS: SyncCounts = { pending: 0, failed: 0, conflicts: 0, blocked: 0, held: 0 };

/** Every op not yet on the server, held ones included (logout / previous-user / update warnings). */
export function unsyncedTotal(c: SyncCounts): number {
  return c.pending + c.failed + c.conflicts + (c.blocked ?? 0) + (c.held ?? 0);
}

/** Work that wants attention (alert badges, bell dot): unsynced minus what is on hold. */
export function attentionTotal(c: SyncCounts): number {
  return unsyncedTotal(c) - (c.held ?? 0);
}

/** Red "Issues" count: failed + policy blocks the user can act on (held ops are not issues). */
export function issueTotal(c: SyncCounts): number {
  return c.failed + (c.blocked ?? 0);
}

/** Server codes of a BLOCKED_BY_POLICY result that mean "kept until the organization turns it back on". */
export const MODULE_NOT_ENABLED = 'MODULE_NOT_ENABLED';
export const SUBSCRIPTION_EXPIRED = 'SUBSCRIPTION_EXPIRED';
export const HELD_CODES: readonly string[] = [MODULE_NOT_ENABLED, SUBSCRIPTION_EXPIRED];

/** An op on hold (neutral "On hold" group in the Sync centre). */
export function isHeldOp(op: Pick<OutboxOperation, 'status' | 'lastErrorCode'>): boolean {
  return op.status === 'BLOCKED_BY_POLICY' && HELD_CODES.includes(op.lastErrorCode ?? '');
}

/** SyncPushResult.error.details (every field the server may send; contractDrift.test.ts compares them). */
export type PushErrorDetails = {
  permission?: string;
  reason?: string;
  candidates?: Record<string, unknown>[];
  issues?: Record<string, unknown>[];
  field?: string;
  /** PHASE7 §11.7.4: EVIDENCE_REQUIRED — what the transition lacks (gps / comment). */
  missing?: string[];
  /** PHASE7 §11.7.4: FORBIDDEN by a transition's permissions — any one of them would allow it. */
  anyOf?: string[];
  /** PHASE7 review H1 / UI review M15: DUPLICATE_SUSPECTED — how many matches are outside the caller's scope (redacted). */
  hiddenMatches?: number;
  /** PHASE9 §11.3: CONFLICT OPEN_DAY_EXISTS — the attendance day still open. */
  dayId?: string;
  /** PHASE9 §11.3 OPEN_DAY_EXISTS / §11.12 DAY_CLOSED: the attendance day concerned. */
  date?: string;
  /** PHASE9 §11.12 DATE_MISMATCH: the organization-local day of the recorded (server-corrected) check-in time. */
  recordedDate?: string;
  /** PHASE9 §11.12 DATE_MISMATCH / DAY_CLOSED: the recorded (server-corrected) check-in time. */
  recordedAt?: string;
  /** PHASE9 §11.3: BLOCKED_BY_POLICY OUTSIDE_GEOFENCE — how far from the anchor, and its radius (metres). */
  distanceM?: number;
  radiusM?: number;
  /** Backend 9a47ef3: REJECTED FORBIDDEN that a resend can never turn into an acceptance (see permanentForbidden). */
  permanent?: boolean;
  /** P11-C49 CONFLICT HANDED_OVER: to whom the visit went, when, and the server's conflict record. */
  toUserId?: string;
  toUserName?: string | null;
  handedOverAt?: string;
  conflictId?: string;
  /** Phone-only: when the person marked handed-over work as seen (never sent). */
  seenAt?: string;
};

/**
 * A queued customer op whose customer the pull tombstoned (§11.8.7: left the caller's scope, or deleted). The phone
 * removes the customer and turns the op into an issue (FAILED, this code + `details.reason`) instead of dropping it.
 */
export const CUSTOMER_LEFT_SCOPE = { code: 'SCOPE_VIOLATION', reason: 'CUSTOMER_LEFT_SCOPE' } as const;

/**
 * Simulator re-test (1): FORBIDDEN details.reason values that refuse the op AS RECORDED (time, place, owner, the day's
 * attendance) — a resend meets the same rule. The engine stores them as refused (FAILED), not as a policy block that
 * waits for a Retry, so the card offers "Remove from phone" and the ops after them stop waiting silently.
 */
export const PERMANENT_FORBIDDEN_REASONS: ReadonlySet<string> = new Set([
  'ATTENDANCE_REQUIRED', 'DAY_CHECKED_OUT', 'NOT_OWN_VISIT', 'UNPLANNED_NOT_ALLOWED', 'OUT_OF_RADIUS', 'NOT_JOINABLE', 'NOT_ASSIGNEE', 'NOT_DRAFT',
  'OUTSIDE_GEOFENCE', 'MOCK_LOCATION', 'OFFLINE_NOT_ALLOWED',
]);
export function permanentForbidden(code: string | null | undefined, details: unknown): boolean {
  if (code !== 'FORBIDDEN' || !details || typeof details !== 'object') return false;
  const d = details as Record<string, unknown>;
  // Backend 9a47ef3: REJECTED + details.permanent true; the reason list stays for older servers (BLOCKED_BY_POLICY).
  if (d.permanent === true) return true;
  return typeof d.reason === 'string' && PERMANENT_FORBIDDEN_REASONS.has(d.reason) && typeof d.permission !== 'string';
}
/**
 * Review M12: the server marks a refusal no resend can change with `details.permanent: true`, whatever its code
 * (CONFLICT STALE_VERSION / RECORD_LOCKED, FORBIDDEN …). Honoured for every code; the FORBIDDEN reason list stays
 * for older servers.
 */
export function permanentRefusal(code: string | null | undefined, details: unknown): boolean {
  if (details && typeof details === 'object' && (details as Record<string, unknown>).permanent === true) return true;
  return permanentForbidden(code, details);
}
/**
 * P11-C49: work on a visit that was handed to someone else meanwhile. The server keeps it (sent to the office as a
 * conflict record) and answers CONFLICT { reason: HANDED_OVER, permanent, toUserName, handedOverAt, conflictId }; the
 * engine keeps it as FAILED (no server copy to choose). Nothing to fix: the person sees it, then it goes.
 */
export const HANDED_OVER = 'HANDED_OVER';
export function handedOver(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'>): boolean {
  const d = op.lastErrorDetails as Record<string, unknown> | null | undefined;
  return op.status === 'FAILED' && op.lastErrorCode === 'CONFLICT' && d?.reason === HANDED_OVER;
}
/** …and the person has seen it (Sync › "Seen"): no longer something to deal with; it goes once its files are sent. */
export function handedOverSeen(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'>): boolean {
  return handedOver(op) && typeof (op.lastErrorDetails as Record<string, unknown> | null)?.seenAt === 'string';
}
/** A queued op whose dependency the server refused: never sent on its own; shown and removable with it. */
export const DEPENDENCY_REFUSED = 'DEPENDENCY_REFUSED';
