/**
 * PHASE9 §3.3 / PHASE10 #13: breaks on the open attendance day — ACTION `break_start` | `break_end` (payload
 * `{ lat?, lng?, accuracyM?, isMock? }`), only when policy `attendance.trackBreaks` is on (the server refuses
 * VALIDATION_FAILED issue NOT_ALLOWED otherwise). The server keeps `onBreakSince` (running break) and `breakMinutes`
 * (total of ended breaks); a check-out during a break ends it and adds its minutes; an automatic check-out clears it.
 *
 * The phone shows the server's values with its own unsent break actions folded on top (phone time; the server's
 * corrected time replaces them once accepted). Refused actions are left out (they wait under Sync › Issues).
 */
import type { Bootstrap } from '../api/contracts';
import { isFinalRefusal } from '../sync/refusals';
import type { OutboxOperation } from '../sync/types';

export const BREAK_START = 'break_start';
export const BREAK_END = 'break_end';

export type BreakOp = Pick<OutboxOperation, 'operationId' | 'seq' | 'entity' | 'entityId' | 'op' | 'action' | 'status' | 'clientTime' | 'resolution' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'>;

export type BreakEntry = {
  /** Phone time of the start (the server's for a break the phone did not record). */
  start: string;
  /** Null = still running. */
  end: string | null;
  /** The break ended with the check-out (the server ends a running break there). */
  endedByCheckOut: boolean;
  /** One of its actions is not on the server yet. */
  pending: boolean;
};

export type BreakState = {
  /** The running break's start, else null. */
  onBreakSince: string | null;
  /** Minutes of ended breaks (the server's total, plus unsent ended breaks). */
  minutes: number;
  history: BreakEntry[];
  /** A break action is waiting to be sent. */
  pending: boolean;
};

/** Policy `attendance.trackBreaks` (effective policy in the bootstrap; off when missing, as on the server). */
export function trackBreaks(boot: Pick<Bootstrap, 'policy'> | null | undefined): boolean {
  return (boot?.policy?.attendance as { trackBreaks?: unknown } | undefined)?.trackBreaks === true;
}

export function isBreakOp(op: Pick<OutboxOperation, 'entity' | 'op' | 'action'>): boolean {
  return op.entity === 'attendance' && op.op === 'ACTION' && (op.action === BREAK_START || op.action === BREAK_END);
}

/**
 * Simulator round 3 T3: after "Keep server copy" on an attendance day, the waiting break actions that no longer fit the
 * server's day as it is now — a break end with no break open, a break start while one is open or after the day closed.
 * They are closed quietly (the person is told); a check-out still goes (its own rules are the server's), and it ends an
 * open break. Other records and other changes: nothing.
 */
export function obsoleteBreakFollowers(server: Record<string, unknown>, followers: readonly Pick<OutboxOperation, 'operationId' | 'entity' | 'op' | 'action' | 'payload'>[]): string[] {
  let on = typeof server.onBreakSince === 'string' && !!server.onBreakSince;
  let closed = typeof server.checkOutAt === 'string' && !!server.checkOutAt;
  const out: string[] = [];
  for (const f of followers) {
    if (f.entity !== 'attendance') continue;
    if (isBreakOp(f)) {
      const fits = f.action === BREAK_START ? !on && !closed : on && !closed;
      if (!fits) out.push(f.operationId);
      else on = f.action === BREAK_START;
    } else if (f.op === 'UPDATE' && (f.payload as { checkOut?: unknown } | null)?.checkOut === true) {
      on = false;
      closed = true;
    }
  }
  return out;
}

/** Still counts: not closed by a resolution and not refused for good. */
function live(op: BreakOp): boolean {
  if (op.resolution) return false;
  return !(op.status === 'FAILED' && isFinalRefusal(op));
}

const minutesBetween = (from: string, to: string) => Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000));

/**
 * The day's break state. `server` = the stored server record of the day (`onBreakSince`, `breakMinutes`); `ops` = this
 * phone's operations (any entity — the day's break actions are picked here); `day.checkOutAt` = the day's check-out
 * (local or server).
 */
export function breakState(
  server: { onBreakSince?: unknown; breakMinutes?: unknown } | null | undefined,
  ops: readonly BreakOp[],
  day: { id: string; checkOutAt: string | null },
): BreakState {
  const mine = ops.filter((o) => o.entityId === day.id && isBreakOp(o) && live(o)).sort((a, b) => a.seq - b.seq);
  const pendingOps = mine.filter((o) => o.status !== 'SYNCED');
  let on = typeof server?.onBreakSince === 'string' && server.onBreakSince ? server.onBreakSince : null;
  let minutes = typeof server?.breakMinutes === 'number' && server.breakMinutes > 0 ? Math.floor(server.breakMinutes) : 0;
  for (const o of pendingOps) {
    if (o.action === BREAK_START) {
      if (!on) on = o.clientTime;
    } else if (on) {
      minutes += minutesBetween(on, o.clientTime);
      on = null;
    }
  }
  // A check-out during a break ends it (server: break minutes up to the check-out).
  if (on && day.checkOutAt) {
    minutes += minutesBetween(on, day.checkOutAt);
    on = null;
  }

  // History: the phone's own break actions in order; a running break the phone did not record comes from the server.
  const history: BreakEntry[] = [];
  for (const o of mine) {
    const last = history.at(-1);
    if (o.action === BREAK_START) {
      if (!last || last.end !== null) history.push({ start: o.clientTime, end: null, endedByCheckOut: false, pending: o.status !== 'SYNCED' });
    } else if (last && last.end === null) {
      last.end = o.clientTime;
      last.pending = last.pending || o.status !== 'SYNCED';
    }
  }
  const open = history.at(-1);
  const serverOn = typeof server?.onBreakSince === 'string' && server.onBreakSince ? server.onBreakSince : null;
  if (serverOn && (!open || open.end !== null) && !pendingOps.length) history.push({ start: serverOn, end: null, endedByCheckOut: false, pending: false });
  const tail = history.at(-1);
  if (tail && tail.end === null && day.checkOutAt) {
    tail.end = day.checkOutAt;
    tail.endedByCheckOut = true;
  }
  return { onBreakSince: on, minutes, history, pending: pendingOps.length > 0 };
}

/** Minutes of a break (running: up to `now`). */
export function breakMinutesOf(e: Pick<BreakEntry, 'start' | 'end'>, now: number): number {
  return minutesBetween(e.start, e.end ?? new Date(now).toISOString());
}

/**
 * The server's refusal of a break action, in its own words (the server sends no reason code: VALIDATION_FAILED issue
 * NOT_ALLOWED when breaks are off; INVALID_TRANSITION 'Already on a break' / 'Not on a break' / 'Not checked in').
 * Returns a FIELD_REASONS code, or null for any other op / refusal.
 */
export function breakRefusalReason(op: Pick<OutboxOperation, 'entity' | 'op' | 'action' | 'status' | 'lastErrorCode' | 'lastErrorDetails'> & { lastErrorMessage?: string | null }): BreakReason | null {
  if (!isBreakOp(op) || op.status !== 'FAILED') return null;
  const d = (op.lastErrorDetails ?? {}) as { reason?: unknown; issues?: unknown };
  if (typeof d.reason === 'string' && (BREAK_REASONS as readonly string[]).includes(d.reason)) return d.reason as BreakReason;
  if (op.lastErrorCode === 'VALIDATION_FAILED' && Array.isArray(d.issues) && d.issues.some((i) => (i as { code?: unknown })?.code === 'NOT_ALLOWED')) return 'BREAKS_OFF';
  if (op.lastErrorCode !== 'INVALID_TRANSITION') return null;
  const m = (op.lastErrorMessage ?? '').toLowerCase();
  if (m.includes('already on a break')) return 'ALREADY_ON_BREAK';
  if (m.includes('not on a break')) return 'NOT_ON_BREAK';
  return 'BREAK_DAY_NOT_OPEN';
}
export const BREAK_REASONS = ['BREAKS_OFF', 'ALREADY_ON_BREAK', 'NOT_ON_BREAK', 'BREAK_DAY_NOT_OPEN'] as const;
export type BreakReason = (typeof BREAK_REASONS)[number];

/**
 * Security audit 3 A2 (backend 3c1c93c): a check-out the server refused because it is earlier than an event it already
 * recorded for the day (VALIDATION_FAILED issue BEFORE_LAST_EVENT). The day stays open on the server: the phone opens it
 * again and the person checks out again; the next check-out replaces this one.
 */
export function earlyCheckOut(op: Pick<OutboxOperation, 'entity' | 'op' | 'status' | 'payload' | 'lastErrorCode' | 'lastErrorDetails'>): boolean {
  if (op.entity !== 'attendance' || op.op !== 'UPDATE' || op.status !== 'FAILED' || op.lastErrorCode !== 'VALIDATION_FAILED' || !op.payload?.checkOut) return false;
  const issues = (op.lastErrorDetails as { issues?: unknown } | null | undefined)?.issues;
  return Array.isArray(issues) && issues.some((i) => (i as { code?: unknown } | null)?.code === 'BEFORE_LAST_EVENT');
}
/**
 * Review of 47f1fda: `earlyCheckOut` as SQL over an outbox row (alias `o`), for the "closed on this phone" rule
 * (repositories CLOSED_ON_PHONE_SQL). The two must mean the same; a test runs both over the same rows.
 */
export const EARLY_CHECK_OUT_SQL = (o: string) =>
  `(${o}.entity = 'attendance' AND ${o}.op = 'UPDATE' AND ${o}.status = 'FAILED' AND ${o}.last_error_code = 'VALIDATION_FAILED'
     AND json_extract(${o}.payload, '$.checkOut') IS NOT NULL AND json_extract(${o}.payload, '$.checkOut') NOT IN (0, '')
     AND CASE WHEN json_valid(${o}.last_error_details) AND json_type(${o}.last_error_details, '$.issues') = 'array'
       THEN EXISTS (SELECT 1 FROM json_each(${o}.last_error_details, '$.issues') ei
         WHERE (CASE WHEN ei.type = 'object' THEN json_extract(ei.value, '$.code') END) = 'BEFORE_LAST_EVENT')
       ELSE 0 END)`;

/**
 * A check-out (or break action) sent for a day the server had already closed — the automatic check-out at the day's
 * end, or a check-out from elsewhere. Real server: the closing bumped the day's version, so the op comes back
 * CONFLICT with the server's closed record; after "keep mine" (or a server without the version check) it is refused
 * INVALID_TRANSITION 'Already checked out'. Nothing more is needed: the person clears it. Null for any other op.
 */
export function closedDayOp(op: Pick<OutboxOperation, 'entity' | 'op' | 'action' | 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'serverRecord'> & { lastErrorMessage?: string | null }): { auto: boolean; at: string | null } | null {
  if (op.entity !== 'attendance' || !(op.op === 'UPDATE' || isBreakOp(op))) return null;
  if (op.status === 'CONFLICT') {
    const s = (op.serverRecord ?? {}) as { checkOutAt?: unknown; autoCheckedOut?: unknown; flags?: unknown };
    if (typeof s.checkOutAt !== 'string' || !s.checkOutAt) return null;
    const auto = s.autoCheckedOut === true || (Array.isArray(s.flags) && s.flags.includes('AUTO_CHECKOUT'));
    return { auto, at: s.checkOutAt };
  }
  if (op.status !== 'FAILED' || op.op !== 'UPDATE') return null;
  const reason = (op.lastErrorDetails as { reason?: unknown } | null | undefined)?.reason;
  if (reason === 'ALREADY_CHECKED_OUT' || (op.lastErrorCode === 'INVALID_TRANSITION' && /already checked out/i.test(op.lastErrorMessage ?? ''))) return { auto: false, at: null };
  return null;
}

type DepOp = Pick<OutboxOperation, 'operationId' | 'seq' | 'entity' | 'entityId' | 'op' | 'action' | 'status' | 'resolution' | 'lastErrorCode' | 'lastErrorDetails' | 'payload' | 'serverRecord' | 'dependsOn'> & { lastErrorMessage?: string | null };

/**
 * Review 2 #2: an earlier day's check-out a new check-in may wait for — one the server can still take: waiting,
 * being sent, held, a retryable failure or an ordinary conflict. Not a refusal for good, not a removed / closed one,
 * and not a check-out of a day the server already closed (nothing to wait for).
 */
export function checkOutStillSendable(op: DepOp): boolean {
  if (op.entity !== 'attendance' || op.op !== 'UPDATE' || op.resolution) return false;
  if (op.status === 'SYNCED') return false;
  if (closedDayOp(op)) return false;
  // Security audit 3 A2: refused as too early, the day stays open and the person checks out again (replacing it).
  if (op.status === 'FAILED' && earlyCheckOut(op as Parameters<typeof earlyCheckOut>[0])) return true;
  if (op.status === 'FAILED') return !isFinalRefusal(op);
  return true;
}

/** The newest earlier check-out still sendable (the check-in goes after it), else null. */
export function earlierCheckOut<T extends DepOp>(ops: readonly T[], dayId: string): T | null {
  return ops.filter((o) => o.entityId !== dayId && checkOutStillSendable(o)).sort((a, b) => b.seq - a.seq)[0] ?? null;
}

/**
 * Check-ins held by an earlier day's check-out that can never be sent (refused for good, removed, or a day the server
 * already closed) — built by older builds (review 2 #2): they are released to go on their own.
 */
export function stuckCheckIns<T extends DepOp>(ops: readonly T[], lookup: (id: string) => DepOp | undefined): T[] {
  return ops.filter((o) => {
    if (o.entity !== 'attendance' || o.op !== 'CREATE' || o.status === 'SYNCED' || !o.dependsOn) return false;
    if (o.status === 'FAILED' && o.lastErrorCode !== 'DEPENDENCY_REFUSED') return false;
    const dep = lookup(o.dependsOn);
    if (!dep || dep.entity !== 'attendance' || dep.op !== 'UPDATE' || dep.entityId === o.entityId) return false;
    if (dep.status === 'SYNCED') return dep.resolution === 'DISCARDED';
    return !checkOutStillSendable(dep);
  });
}
