/**
 * Code review H1 #1 (re-check P1, P4) — work that needs the day's check-in on the server.
 *
 * The server refuses a visit action into an IN_PROGRESS state when no attendance day covers its recorded time
 * (visit-execution.service.ts, policy `visit.requireAttendance`): FORBIDDEN { reason: ATTENDANCE_REQUIRED }, or
 * DAY_CHECKED_OUT when the day that began before it was already checked out. On the phone:
 *  1. such an op never overtakes the check-in of ITS day still on the phone (`checkInWaitedFor`, the engine's
 *     `alsoWaitsFor`): the latest check-in at or before the op among all of them (sent ones included), and only while
 *     that one is unsent — never when the server already has a day covering the op's time. An older check-in stuck on
 *     another day holds nothing of a later day. The Sync card says which check-in a waiting op waits for;
 *  2. once refused that way, the later ops of its record are held on it (`attendanceRefused`, engine `holdsFollowers`);
 *  3. when a day the server has covers the op's time (accepted, or given / changed by an approved correction), or when
 *     the organization no longer requires attendance, the refused ops and everything that followed them go again, in
 *     order, ONCE per such day (`requeueAfterCheckIn`: the day — id, check-in and check-out — is named in `retriedFor`,
 *     which the engine keeps across refusals). Phones already in that state are repaired the same way.
 */
import type { OutboxOperation } from './types';
import { DEPENDENCY_REFUSED } from './types';

/** Refusal reasons a day on the server covering the op's time lifts by itself (a check-in, or a corrected check-out). */
export const DAY_CHECK_IN_REASONS: ReadonlySet<string> = new Set(['ATTENDANCE_REQUIRED', 'DAY_CHECKED_OUT']);
/** Codes of the ops that followed such a refusal and were refused only because of it. */
const FOLLOWER_CODES: ReadonlySet<string> = new Set(['INVALID_TRANSITION', DEPENDENCY_REFUSED]);
const FOLLOWER_REASONS: ReadonlySet<string> = new Set(['NOT_FROM_STATE', ...DAY_CHECK_IN_REASONS]);

type Op = Pick<OutboxOperation, 'operationId' | 'seq' | 'entity' | 'entityId' | 'op' | 'status' | 'payload' | 'clientTime' | 'dependsOn' | 'lastErrorCode' | 'lastErrorDetails'> &
  Partial<Pick<OutboxOperation, 'resolution' | 'action'>>;

const reasonOf = (o: Pick<OutboxOperation, 'lastErrorDetails'>) => {
  const r = (o.lastErrorDetails as { reason?: unknown } | null | undefined)?.reason;
  return typeof r === 'string' ? r : null;
};

/** Refused because the day had no check-in on the server (yet). */
export function attendanceRefused(o: Pick<OutboxOperation, 'status' | 'lastErrorDetails'>): boolean {
  const r = reasonOf(o);
  return o.status === 'FAILED' && r !== null && DAY_CHECK_IN_REASONS.has(r);
}

/** A visit op that moves the visit into a state the server checks attendance for (`isWorkState(status)`). */
export function needsDayCheckIn(op: Pick<OutboxOperation, 'entity' | 'payload'>, isWorkState: (status: string) => boolean): boolean {
  const to = (op.payload as { status?: unknown } | null)?.status;
  return op.entity === 'visit' && typeof to === 'string' && isWorkState(to);
}

const isCheckIn = (o: Op) => o.entity === 'attendance' && o.op === 'CREATE';
const checkInAtOf = (o: Op) => (typeof o.payload?.checkInAt === 'string' ? (o.payload.checkInAt as string) : null);

/**
 * The check-in still on this phone that `op` must not overtake: the latest check-in recorded at or before `op` among
 * ALL of them (sent ones and the server's days included) — only when that one is still unsent. Null when the server
 * already has a day covering the op's time, or when the op's own day is on the server: the op goes; the server decides.
 */
export function checkInWaitedFor(op: Op, all: readonly Op[], serverDays: readonly ServerDay[] = []): string | null {
  if (dayCovering(serverDays, op.clientTime)) return null;
  let best: Op | null = null;
  for (const o of all) {
    if (!isCheckIn(o)) continue;
    const at = checkInAtOf(o);
    if (!at || at > op.clientTime) continue;
    if (!best || at > (checkInAtOf(best) ?? '')) best = o;
  }
  if (!best || best.status === 'SYNCED') return null;
  // A day of the server that began after that check-in and before the op (its outbox row since cleaned away) is the
  // op's own day: nothing of the phone's to wait for.
  const from = Date.parse(checkInAtOf(best)!);
  const until = Date.parse(op.clientTime);
  if (serverDays.some((d) => Date.parse(d.checkInAt) >= from && Date.parse(d.checkInAt) <= until)) return null;
  return best.operationId;
}

/** A day the server has a check-in for (the phone's copy: accepted, or pulled — e.g. given by a correction). */
export type ServerDay = { id: string; checkInAt: string; checkOutAt: string | null };
/** The server's rule: the day covers the recorded time (checked in before it, not checked out before it). */
export function dayCovering(days: readonly ServerDay[], at: string): ServerDay | null {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  return days.find((d) => Date.parse(d.checkInAt) <= t && (!d.checkOutAt || Date.parse(d.checkOutAt) >= t)) ?? null;
}
/** Names a day: an automatic resend is made once for it (a corrected check-in or check-out is a new one). */
export const checkInToken = (d: ServerDay) => `${d.id}@${d.checkInAt}~${d.checkOutAt ?? ''}`;
/** No attendance rule (policy `visit.requireAttendance` false): refused ops, and ops held on a refused check-in, go without it. */
export const NO_ATTENDANCE_RULE = 'NO_ATTENDANCE_RULE';

export type Requeue = { operationId: string; patch: Partial<OutboxOperation> };

/**
 * The ops to queue again now, in order. A head is an op refused ATTENDANCE_REQUIRED / DAY_CHECKED_OUT, or a visit op an
 * older build held DEPENDENCY_REFUSED on a check-in refused for good; it goes again when a day the server has covers
 * its recorded time, or at once when the organization does not require attendance (any more), with every later op of
 * its record refused because of it (each waiting on the one before). Never twice for the same day (or rule change).
 */
export function requeueAfterCheckIn(all: readonly Op[], days: readonly ServerDay[], requireAttendance: boolean): Requeue[] {
  const byId = new Map(all.map((o) => [o.operationId, o]));
  const heldOnCheckIn = (o: Op) => {
    if (o.status !== 'FAILED' || o.lastErrorCode !== DEPENDENCY_REFUSED || o.entity !== 'visit' || !o.dependsOn) return false;
    const dep = byId.get(o.dependsOn);
    return !!dep && isCheckIn(dep) && dep.status === 'FAILED';
  };
  const heads = new Map<string, { head: Op; token: string; viaCheckIn: boolean }>();
  for (const o of [...all].sort((a, b) => a.seq - b.seq)) {
    if (o.resolution || heads.has(o.entityId)) continue;
    const refused = attendanceRefused(o);
    const held = !refused && heldOnCheckIn(o);
    if (!refused && !held) continue;
    let token: string | null = null;
    if (!requireAttendance) token = NO_ATTENDANCE_RULE;
    else {
      const day = dayCovering(days, o.clientTime);
      if (day) token = checkInToken(day);
    }
    if (!token || (o.lastErrorDetails as { retriedFor?: unknown } | null | undefined)?.retriedFor === token) continue;
    heads.set(o.entityId, { head: o, token, viaCheckIn: held });
  }
  const out: Requeue[] = [];
  const queued = (token: string) => ({ status: 'QUEUED' as const, nextAttemptAt: 0, lastErrorCode: null, lastErrorMessage: null, lastErrorDetails: { retriedFor: token } });
  for (const { head, token, viaCheckIn } of heads.values()) {
    out.push({ operationId: head.operationId, patch: { ...queued(token), ...(viaCheckIn ? { dependsOn: null } : {}) } });
    let prev = head.operationId;
    const followers = all
      .filter((o) => o.entityId === head.entityId && o.seq > head.seq && o.status === 'FAILED' && !o.resolution)
      .sort((a, b) => a.seq - b.seq);
    for (const f of followers) {
      const r = reasonOf(f);
      if (!FOLLOWER_CODES.has(f.lastErrorCode ?? '') && !(r && FOLLOWER_REASONS.has(r))) break;
      out.push({ operationId: f.operationId, patch: { ...queued(token), dependsOn: prev } });
      prev = f.operationId;
    }
  }
  return out;
}
