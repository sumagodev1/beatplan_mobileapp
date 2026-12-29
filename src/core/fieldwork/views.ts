/**
 * PHASE10 N.11 — pure view logic of the field screens (tasks, expenses, leave, corrections, activity). No React, no
 * storage: unit-tested. Statuses, actions and labels are tenant data (workflow / records); nothing is decided here
 * that the server decides — these only describe what the phone shows while an op waits.
 */
import type { WorkflowDef, WorkflowTransition } from '../api/contracts';
import type { OutboxOperation, SyncStatus } from '../sync/types';
import { hasAnyPermission, type AuthzLike } from '../authz';
import type { ExpenseItemView, ExpenseTypePolicy } from './reads';
import type { TaskRecord } from './contract';

/** Worst first: a conflict / refusal must stay visible over a later queued op. */
const SYNC_RANK: Record<SyncStatus, number> = { CONFLICT: 6, FAILED: 5, BLOCKED_BY_POLICY: 4, SYNCING: 3, QUEUED: 2, NOT_SYNCED: 1, SYNCED: 0 };

export type LocalSyncInfo = {
  /** Worst status of the record's unsynced ops (null = nothing waits). */
  status: SyncStatus | null;
  /** Latest waiting ACTION (e.g. 'accept') — the screen shows "Accept · waiting to sync". */
  pendingAction: string | null;
  /** The record exists only on the phone (its CREATE has not reached the server). */
  localOnly: boolean;
  lastErrorCode: string | null;
  lastErrorDetails: Record<string, unknown> | null;
  count: number;
  /** Code review 3 B2: the newest action still to be sent (a refused one is not). */
  waitingAction: string | null;
  /** Code review 3 B2: the newest action the server refused (or that waited on a refused change). */
  refusedAction: string | null;
};

export function syncInfoOf(ops: readonly OutboxOperation[]): LocalSyncInfo {
  // Oldest first whatever order the caller has (code review 3 A: listAll is newest first, unsyncedOpsFor oldest first).
  const open = ops.filter((o) => o.status !== 'SYNCED').sort((a, b) => a.seq - b.seq);
  let worst: OutboxOperation | null = null;
  for (const o of open) if (!worst || SYNC_RANK[o.status] > SYNC_RANK[worst.status]) worst = o;
  const lastAction = [...open].reverse().find((o) => o.op === 'ACTION');
  // Code review 3 B2: a refused action is not waiting (a claim is editable again and the person submits again).
  const waiting = [...open].reverse().find((o) => o.op === 'ACTION' && o.status !== 'FAILED');
  const refused = [...open].reverse().find((o) => o.op === 'ACTION' && o.status === 'FAILED');
  return {
    status: worst?.status ?? null,
    pendingAction: lastAction?.action ?? null,
    waitingAction: waiting?.action ?? null,
    refusedAction: refused?.action ?? null,
    localOnly: open.some((o) => o.op === 'CREATE'),
    lastErrorCode: worst && (worst.status === 'FAILED' || worst.status === 'CONFLICT' || worst.status === 'BLOCKED_BY_POLICY') ? (worst.lastErrorCode ?? null) : null,
    lastErrorDetails: worst?.lastErrorDetails ?? null,
    count: open.length,
  };
}

/** Group the outbox by record id (one pass). */
export function syncInfoById(ops: readonly OutboxOperation[]): Map<string, LocalSyncInfo> {
  const by = new Map<string, OutboxOperation[]>();
  for (const o of ops) if (o.status !== 'SYNCED') by.set(o.entityId, [...(by.get(o.entityId) ?? []), o]);
  return new Map([...by].map(([id, list]) => [id, syncInfoOf(list)]));
}

// ---- Tasks ----------------------------------------------------------------------------------------------------
export type TaskBucket = 'overdue' | 'today' | 'upcoming' | 'noDue' | 'done';
export const TASK_BUCKETS: readonly TaskBucket[] = ['overdue', 'today', 'upcoming', 'noDue', 'done'];

/** Closed / cancelled (workflow category DONE / CANCELLED) → done; else by due date against the org's today. */
export function taskBucket(t: Pick<TaskRecord, 'statusCategory' | 'dueAt' | 'overdue'>, today: string, dayOf: (iso: string) => string): TaskBucket {
  if (t.statusCategory === 'DONE' || t.statusCategory === 'CANCELLED') return 'done';
  if (!t.dueAt) return 'noDue';
  const day = dayOf(t.dueAt);
  if (t.overdue || day < today) return 'overdue';
  return day === today ? 'today' : 'upcoming';
}

export function sortTasks<T extends Pick<TaskRecord, 'dueAt' | 'title'>>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.title.localeCompare(b.title));
}

/**
 * Actions the assignee may take from `status` (task workflow of the bootstrap): transitions whose `permissions`
 * (any-of) the user holds. A workflow without permissions on a transition leaves the decision to the server, except
 * manager actions, which a field user never sees because the server lists their permissions (seed v2).
 */
export function taskActions(wf: WorkflowDef | undefined, status: string, authz: AuthzLike): WorkflowDef['transitions'] {
  if (!wf) return [];
  return wf.transitions.filter((t) => t.from === status && (!t.permissions?.length || hasAnyPermission(authz, t.permissions)));
}

/** The executor permission of the task workflow (server EXECUTOR_PERMS). */
export const TASK_EXECUTE_PERMISSION = 'task.record.execute';
const isExecutor = (t: WorkflowTransition) => !t.permissions?.length || t.permissions.includes(TASK_EXECUTE_PERMISSION);

/**
 * Does this transition check the category's evidence? Mirrors the server (tasks.service): a transition that declares
 * `evidence`, or the executor's "submit" transition = the first executor transition that declares evidence, else the
 * one named `submit` (the server's own default).
 */
export function taskActionNeedsEvidence(wf: WorkflowDef | undefined, tr: WorkflowTransition): boolean {
  if (tr.evidence) return true;
  if (!isExecutor(tr)) return false;
  const submit = wf?.transitions.find((x) => x.evidence && isExecutor(x))?.action ?? 'submit';
  return tr.action === submit;
}

/** What a task action still lacks before queueing — the server's missingTaskEvidence (EVIDENCE_REQUIRED { missing }). */
export function missingTaskEvidence(
  rule: TaskRecord['evidenceRule'],
  tr: Pick<WorkflowTransition, 'evidence' | 'reasonRequired'> | null,
  have: { photos: number; gps: boolean; comment: string },
): ('photo' | 'gps' | 'comment')[] {
  const r = rule ?? { photo: false, gps: false, comment: false, minPhotos: 0 };
  const minPhotos = r.minPhotos || (r.photo ? 1 : 0);
  return [
    ...(have.photos < minPhotos ? (['photo'] as const) : []),
    ...((r.gps || tr?.evidence?.gps) && !have.gps ? (['gps'] as const) : []),
    ...((r.comment || tr?.evidence?.comment || tr?.reasonRequired) && !have.comment.trim() ? (['comment'] as const) : []),
  ];
}

// ---- Expenses -------------------------------------------------------------------------------------------------
export type ItemHint = 'OVER_CAP' | 'RECEIPT_NEEDED' | 'DISTANCE_REQUIRED';

/**
 * Hints the editor shows on an item (the server flags violations itself; a hint never blocks saving a draft). Cap
 * per item only — a PER_DAY / PER_MONTH cap needs every claim of the period, which the server checks.
 */
export function itemHints(item: Pick<ExpenseItemView, 'amount' | 'distanceKm' | 'receiptFileIds'>, policy: ExpenseTypePolicy | undefined): ItemHint[] {
  if (!policy) return [];
  const out: ItemHint[] = [];
  if (policy.capAmount != null && (policy.period === 'PER_ITEM' || policy.period === 'PER_DAY') && item.amount > policy.capAmount) out.push('OVER_CAP');
  const needsReceipt = policy.receiptRequired || (policy.receiptRequiredAbove != null && item.amount > policy.receiptRequiredAbove);
  if (needsReceipt && !item.receiptFileIds.length) out.push('RECEIPT_NEEDED');
  if (policy.distanceBased && !(item.distanceKm != null && item.distanceKm > 0)) out.push('DISTANCE_REQUIRED');
  return out;
}

/** Amount of a distance-based item from its km and the policy rate (rounded to paise). */
export function distanceAmount(km: number, ratePerKm: number | null | undefined): number | null {
  if (ratePerKm == null || !Number.isFinite(km) || km < 0) return null;
  return Math.round(km * ratePerKm * 100) / 100;
}

export const claimTotal = (items: readonly Pick<ExpenseItemView, 'amount'>[]) => Math.round(items.reduce((n, i) => n + (Number.isFinite(i.amount) ? i.amount : 0), 0) * 100) / 100;

/** Claim actions offline: the claim's server `actions` when present, else the bootstrap workflow from its status. */
export function claimActions(
  serverActions: readonly { action: string }[],
  wf: WorkflowDef | undefined,
  status: string,
  phoneActions: readonly string[],
): string[] {
  const from = serverActions.length ? serverActions.map((a) => a.action) : (wf?.transitions.filter((t) => t.from === status).map((t) => t.action) ?? []);
  // The phone sends only what its sync entity accepts (§11.8: submit / withdraw); decisions stay on the web.
  return [...new Set(from)].filter((a) => phoneActions.includes(a));
}

// ---- Leave ----------------------------------------------------------------------------------------------------
/** Calendar days between two ISO dates, inclusive (the server counts working days; this is only the offline hint). */
export function calendarDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

/** Earliest day a request may start (policy `leave.backdateDays`). */
export function earliestLeaveDay(today: string, backdateDays: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - Math.max(0, backdateDays));
  return d.toISOString().slice(0, 10);
}

/** Cancel: own PENDING any time; APPROVED only before the first day (server: FORBIDDEN LEAVE_STARTED after). */
export function canCancelLeave(r: { status: string; fromDate: string }, today: string, pendingCodes: readonly string[], approvedCodes: readonly string[]): boolean {
  if (pendingCodes.includes(r.status)) return true;
  return approvedCodes.includes(r.status) && r.fromDate > today;
}

// ---- Attendance -----------------------------------------------------------------------------------------------
/** Month key `YYYY-MM` shifted by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

// ---- Activity -------------------------------------------------------------------------------------------------
export type ActivityRow = { id: string; entity: string; op: string; action: string | null; status: SyncStatus; at: number; entityId: string };

/** My recent actions on this phone (outbox, newest first, last `days`). */
export function activityRows(ops: readonly OutboxOperation[], now: number, days = 30): ActivityRow[] {
  const since = now - days * 86_400_000;
  return ops
    .filter((o) => o.createdAt >= since)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((o) => ({ id: o.operationId, entity: o.entity, op: o.op, action: o.action ?? null, status: o.status, at: o.createdAt, entityId: o.entityId }));
}

/**
 * 82ebd02 (13.L1): a leave year said with the month it begins in — 2026 with April → "2026–27"; a calendar year
 * (January, or not known) stays "2026". Latin digits.
 */
export function leaveYearLabel(year: number, startMonth?: number | null): string {
  return startMonth && startMonth > 1 ? `${year}–${String((year + 1) % 100).padStart(2, '0')}` : String(year);
}
