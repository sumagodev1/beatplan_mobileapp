/** Refused sync ops the user cannot fix by retrying (Sync centre › Issues): what they need instead. */
import { attendanceDayOf, CORRECTION_REASONS } from '../api/errorText';
import { CUSTOMER_LEFT_SCOPE, DEPENDENCY_REFUSED, handedOver, permanentRefusal, type OutboxOperation } from './types';
import { DEPENDENCY_MISSING, DUPLICATE_SUSPECTED } from './syncEngine';
import { VISIT_ACTION_MAX_DOCUMENTS, VISIT_ACTION_MAX_PHOTOS } from '../fieldwork/visitRequirements';

export type CorrectionReason = (typeof CORRECTION_REASONS)[number];

/**
 * §11.12 attendance: a check-in the server can never take as sent — the recorded time falls on another day
 * (VALIDATION_FAILED DATE_MISMATCH) or the day is already closed (INVALID_TRANSITION DAY_CLOSED). The user files an
 * attendance correction for `date` instead; retrying would be refused again. Null for any other op.
 */
export function correctionNeeded(op: Pick<OutboxOperation, 'status' | 'lastErrorDetails' | 'payload'>): { reason: CorrectionReason; date: string | null } | null {
  if (op.status !== 'FAILED') return null;
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  const reason = d.reason;
  if (typeof reason !== 'string' || !(CORRECTION_REASONS as readonly string[]).includes(reason)) return null;
  const p = (op.payload ?? {}) as Record<string, unknown>;
  const date = attendanceDayOf({ details: op.lastErrorDetails }).date ?? (typeof p.date === 'string' ? p.date : null);
  return { reason: reason as CorrectionReason, date };
}

/**
 * §11.12 SEC9-L7 / sync: REJECTED DUPLICATE — the server already has this record, or this operation id was already
 * used. Sending it again is refused the same way; the server copy arrives with the next pull.
 */
export const DUPLICATE = 'DUPLICATE';
export function alreadyOnServer(op: Pick<OutboxOperation, 'status' | 'lastErrorCode'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  return op.status === 'FAILED' && op.lastErrorCode === DUPLICATE && !(op.entity === 'attendance' && op.op === 'CREATE');
}

/**
 * Simulator round 4 H1: a check-in refused DUPLICATE. Builds before this one reused the id of the server's row of the
 * day without a check-in (approved leave, a day closed ABSENT / WEEKLY_OFF / HOLIDAY): the server refused it, though
 * the person never checked in there. It is the only copy of the check-in (and of what waits on it: check-out, breaks):
 * never "already on the server", never removable — it is sent again (Retry; the server now takes that id over its
 * placeholder). Only when the server really has a check-in for that date (`details.reason` ALREADY_CHECKED_IN, from the
 * server or marked by the attendance pull) is it final, with its own words.
 */
export const ALREADY_CHECKED_IN = 'ALREADY_CHECKED_IN';
export function checkInDuplicate(op: Pick<OutboxOperation, 'status' | 'lastErrorCode'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  return op.status === 'FAILED' && op.lastErrorCode === DUPLICATE && op.entity === 'attendance' && op.op === 'CREATE';
}
export function checkInOnServer(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  return checkInDuplicate(op) && (op.lastErrorDetails as { reason?: unknown } | null | undefined)?.reason === ALREADY_CHECKED_IN;
}
/**
 * Code review H1 #5: the day was marked present by a correction without times (`details.reason` MARKED_BY_CORRECTION,
 * from the server or marked by the attendance pull). Final (a resend is refused the same way) and never removable: it is
 * the only copy of the person's times — they go into a correction request instead (correctionPrefill).
 */
export const MARKED_BY_CORRECTION = 'MARKED_BY_CORRECTION';
export function checkInMarkedByCorrection(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  return checkInDuplicate(op) && (op.lastErrorDetails as { reason?: unknown } | null | undefined)?.reason === MARKED_BY_CORRECTION;
}
/** Refused DUPLICATE again after it was sent again (the engine marks `repeated`): sending once more never helps. */
export function checkInRefusedAgain(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  return checkInDuplicate(op) && (op.lastErrorDetails as { repeated?: unknown } | null | undefined)?.repeated === true;
}
/**
 * Simulator round 4 H1: a check-in refused DUPLICATE without a reason (the server cannot use its id) that has not been
 * given a new id yet — FAILED, or queued again by Retry. The engine moves it to a new id before the next push.
 */
export function rekeyableCheckIn(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'entity' | 'op'>): boolean {
  if (op.entity !== 'attendance' || op.op !== 'CREATE' || op.lastErrorCode !== DUPLICATE) return false;
  if (op.status !== 'FAILED' && op.status !== 'QUEUED') return false;
  const d = (op.lastErrorDetails ?? {}) as { reason?: unknown; rekeyed?: unknown; repeated?: unknown };
  return !d.reason && !d.rekeyed && !d.repeated;
}
/** The check-in is final (no Retry): the server has a check-in for that date, or refused this one twice. */
export function checkInFinal(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  return checkInOnServer(op) || checkInRefusedAgain(op) || checkInMarkedByCorrection(op);
}

/**
 * Refusals a plain resend can never turn into an acceptance (the same payload meets the same rule): the Sync card shows
 * no Retry for them (simulator run M1). Others (FORBIDDEN, SCOPE_VIOLATION, unknown codes …) may pass later.
 */
export const RETRY_NEVER_HELPS: ReadonlySet<string> = new Set(['VALIDATION_FAILED', 'INVALID_TRANSITION', DUPLICATE, 'NOT_FOUND', 'EVIDENCE_REQUIRED', DEPENDENCY_REFUSED]);
export function retryUseless(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  if (checkInDuplicate(op)) return checkInFinal(op);
  return op.status === 'FAILED' && (RETRY_NEVER_HELPS.has(op.lastErrorCode ?? '') || permanentRefusal(op.lastErrorCode, op.lastErrorDetails) || !!correctionNeeded(op));
}

/** FAILED codes with their own way out (the duplicate sheet; send without the missing dependency) — never removed here. */
const OWN_FLOW: ReadonlySet<string> = new Set([DUPLICATE_SUSPECTED, DEPENDENCY_MISSING]);

/**
 * Ops the user may remove from the phone (confirmed, kept in the local operation log): any op the server refused
 * (FAILED), except those with their own flow; the left-scope marker too. Server wins: the record is loaded again.
 */
export function canDiscard(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  if (op.status !== 'FAILED' || !op.lastErrorCode) return false;
  // P11-C49: handed-over work is on the server (kept for the office) — "Seen", never Remove
  if (handedOver(op)) return false;
  // Simulator round 4 H1: the only copy of a check-in is never offered for removal (unless the server has its own).
  if (checkInDuplicate(op) && !checkInOnServer(op)) return false;
  return !OWN_FLOW.has(op.lastErrorCode);
}

/** The left-scope issue (§11.8.7) — removed through its own flow (discardLeftScopeOp). */
export function leftScopeIssue(op: Pick<OutboxOperation, 'lastErrorCode' | 'lastErrorDetails'>): boolean {
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  return op.lastErrorCode === CUSTOMER_LEFT_SCOPE.code && d.reason === CUSTOMER_LEFT_SCOPE.reason;
}

/** Evidence kinds the phone can add from Sync (gps / comment): an EVIDENCE_REQUIRED naming only these is fixable. */
const FIXABLE_EVIDENCE: ReadonlySet<string> = new Set(['gps', 'comment']);
/**
 * Simulator re-test (1): a refused op that will never be accepted as it is and that the user cannot fix from Sync
 * (no Retry, no evidence to add, no duplicate sheet): the changes waiting on it are shown as blocked by it.
 */
export function isFinalRefusal(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'> & Partial<Pick<OutboxOperation, 'entity' | 'op'>>): boolean {
  if (op.status !== 'FAILED' || !retryUseless(op)) return false;
  if (op.lastErrorCode === 'EVIDENCE_REQUIRED') {
    const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
    const missing = Array.isArray(d.missing) ? d.missing : Array.isArray(d.anyOf) ? d.anyOf : [];
    if (missing.some((k) => typeof k === 'string' && FIXABLE_EVIDENCE.has(k))) return false;
  }
  return true;
}

/**
 * Code review H1 #5: the correction request a check-in refused MARKED_BY_CORRECTION leads to — its date, and the times
 * the phone has (check-in from the refused op, check-out from the phone's copy of the day), in the organization's zone
 * as HH:MM. Kind WRONG_TIME (both times), MISSED_CHECK_IN when there is no check-out yet.
 */
export function correctionPrefill(
  op: Pick<OutboxOperation, 'payload' | 'lastErrorDetails'>,
  checkOutAt: string | null,
  clock: (iso: string) => string | null,
): { date: string; kind: 'WRONG_TIME' | 'MISSED_CHECK_IN'; in: string | null; out: string | null } | null {
  const p = (op.payload ?? {}) as Record<string, unknown>;
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  const date = typeof d.date === 'string' ? d.date : typeof p.date === 'string' ? p.date : null;
  if (!date) return null;
  const inAt = typeof p.checkInAt === 'string' ? p.checkInAt : null;
  return { date, kind: checkOutAt ? 'WRONG_TIME' : 'MISSED_CHECK_IN', in: inAt ? clock(inAt) : null, out: checkOutAt ? clock(checkOutAt) : null };
}

/** PHASE7 §11.7.4: the server refused an op until evidence is added (`details.missing`: gps / comment / …). */
export const EVIDENCE_REQUIRED = 'EVIDENCE_REQUIRED';
/** Evidence kinds the phone can add from Sync › Issues (others — photo, signature, form — arrive in Phase 9). */
export const RESOLVABLE_EVIDENCE: ReadonlySet<string> = new Set(['gps', 'comment']);

/**
 * What an op refused with EVIDENCE_REQUIRED lacks (`details.missing`, else `details.anyOf`), or null for any other op.
 * An empty list = the server named nothing (the generic text applies).
 */
export function evidenceMissing(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails'>): string[] | null {
  if (op.status !== 'FAILED' || op.lastErrorCode !== EVIDENCE_REQUIRED) return null;
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  const list = Array.isArray(d.missing) && d.missing.length ? d.missing : Array.isArray(d.anyOf) ? d.anyOf : [];
  return [...new Set(list.filter((k): k is string => typeof k === 'string' && k.length > 0))];
}

/** The user can add everything that is missing on the phone (comment typed, GPS captured) and send again. */
export function evidenceResolvable(missing: readonly string[] | null): boolean {
  return !!missing && missing.length > 0 && missing.every((k) => RESOLVABLE_EVIDENCE.has(k));
}

/**
 * Simulator round 5 H3: a refused completion of a visit that the person fixes ON THE VISIT (photos, signature, the
 * purpose's form, an outcome, the minimum time — what the Sync card cannot add): the missing items (server words:
 * `details.missing`, or `minimum_time` for a MIN_DURATION refusal), or null for any other op. `isCompletion` = the op
 * moves the visit to a DONE-category state (the tenant's workflow decides). Never only "Remove": the visit opens with
 * everything entered before, the person adds what is missing and sends it again.
 */
export function completionRefusal(
  op: Pick<OutboxOperation, 'entity' | 'op' | 'status' | 'lastErrorCode' | 'lastErrorDetails'> & { payload?: OutboxOperation['payload'] },
  isCompletion: boolean,
): { missing: string[]; minutes: { lasted: number; required: number } | null } | null {
  if (op.entity !== 'visit' || op.op !== 'ACTION' || op.status !== 'FAILED' || !isCompletion) return null;
  const evidence = evidenceMissing(op);
  if (evidence) return evidenceResolvable(evidence) ? null : { missing: evidence, minutes: null };
  if (op.lastErrorCode !== 'VALIDATION_FAILED') return null;
  // Review of ccb26b6 (2): the server refuses a payload that does not fit with a message only (no issues), so too
  // many files are read from the change itself: more than one action carries.
  const count = (k: string) => (Array.isArray((op.payload as Record<string, unknown> | undefined)?.[k]) ? ((op.payload as Record<string, unknown[]>)[k]!.length) : 0);
  const tooMany = [
    ...(count('photoFileIds') > VISIT_ACTION_MAX_PHOTOS ? ['photos_too_many'] : []),
    ...(count('documentFileIds') > VISIT_ACTION_MAX_DOCUMENTS ? ['documents_too_many'] : []),
  ];
  if (tooMany.length) return { missing: tooMany, minutes: null };
  const raw = (op.lastErrorDetails as { issues?: unknown } | null)?.issues;
  const issues = Array.isArray(raw) ? (raw as { code?: unknown; path?: unknown; params?: Record<string, unknown> }[]) : [];
  // Review 3bcfab4 #6: answers of the purpose's form (`payload.form…`) or an outcome (`payload.outcome[s]`) the server
  // did not take are fixed on the visit too, as are too many photos or documents; any other issue keeps the general card.
  const kindOf = (i: (typeof issues)[number]): string | null => {
    if (i?.code === 'MIN_DURATION') return 'minimum_time';
    const path = typeof i?.path === 'string' ? i.path : '';
    if (/^(payload\.)?form(\.|$)/.test(path)) return 'form_values';
    if (/^(payload\.)?outcomes?(\.|\[|$)/.test(path)) return 'outcome_value';
    // P11-C49 review (5): more files than one action carries (10 photos, 5 documents): removed on the visit
    if (/^(payload\.)?photoFileIds(\.|\[|$)/.test(path)) return 'photos_too_many';
    if (/^(payload\.)?documentFileIds(\.|\[|$)/.test(path)) return 'documents_too_many';
    return null;
  };
  const kinds = issues.map(kindOf);
  if (!kinds.length || kinds.some((k) => k === null)) return null;
  const hit = issues.find((i) => i?.code === 'MIN_DURATION');
  const p = hit?.params ?? {};
  const lasted = typeof p.actualMinutes === 'number' ? p.actualMinutes : typeof p.minutes === 'number' ? p.minutes : null;
  const required = typeof p.minMinutes === 'number' ? p.minMinutes : typeof p.required === 'number' ? p.required : null;
  return { missing: [...new Set(kinds as string[])], minutes: hit && lasted !== null && required !== null ? { lasted: Math.floor(lasted), required } : null };
}

/** §11.8.7: the op's customer left the user's list (the pull tombstoned it); the change was kept, not sent. */
export function customerLeftScope(op: Pick<OutboxOperation, 'lastErrorCode' | 'lastErrorDetails'>): boolean {
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  return op.lastErrorCode === CUSTOMER_LEFT_SCOPE.code && d.reason === CUSTOMER_LEFT_SCOPE.reason;
}

/**
 * Simulator round 3: a customer that left the user's list with several edits waiting is ONE issue (it was one card per
 * edit). The oldest edit stands for the customer; `also` = its later edits, retried or removed with it.
 */
export function collapseLeftScope(failed: readonly OutboxOperation[]): { shown: OutboxOperation[]; also: Map<string, OutboxOperation[]> } {
  const head = new Map<string, OutboxOperation>();
  const also = new Map<string, OutboxOperation[]>();
  const shown: OutboxOperation[] = [];
  for (const o of [...failed].sort((a, b) => a.seq - b.seq)) {
    if (o.entity !== 'customer' || !customerLeftScope(o)) continue;
    const h = head.get(o.entityId);
    if (h) also.set(h.operationId, [...(also.get(h.operationId) ?? []), o]);
    else head.set(o.entityId, o);
  }
  const extra = new Set([...also.values()].flat().map((o) => o.operationId));
  for (const o of failed) if (!extra.has(o.operationId)) shown.push(o);
  return { shown, also };
}
