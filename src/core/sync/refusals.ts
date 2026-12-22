/** Refused sync ops the user cannot fix by retrying (Sync centre › Issues): what they need instead. */
import { attendanceDayOf, CORRECTION_REASONS } from '../api/errorText';
import { CUSTOMER_LEFT_SCOPE, DEPENDENCY_REFUSED, permanentForbidden, type OutboxOperation } from './types';
import { DEPENDENCY_MISSING, DUPLICATE_SUSPECTED } from './syncEngine';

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
export function alreadyOnServer(op: Pick<OutboxOperation, 'status' | 'lastErrorCode'>): boolean {
  return op.status === 'FAILED' && op.lastErrorCode === DUPLICATE;
}

/**
 * Refusals a plain resend can never turn into an acceptance (the same payload meets the same rule): the Sync card shows
 * no Retry for them (simulator run M1). Others (FORBIDDEN, SCOPE_VIOLATION, unknown codes …) may pass later.
 */
export const RETRY_NEVER_HELPS: ReadonlySet<string> = new Set(['VALIDATION_FAILED', 'INVALID_TRANSITION', DUPLICATE, 'NOT_FOUND', 'EVIDENCE_REQUIRED', DEPENDENCY_REFUSED]);
export function retryUseless(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'>): boolean {
  return op.status === 'FAILED' && (RETRY_NEVER_HELPS.has(op.lastErrorCode ?? '') || permanentForbidden(op.lastErrorCode, op.lastErrorDetails) || !!correctionNeeded(op));
}

/** FAILED codes with their own way out (the duplicate sheet; send without the missing dependency) — never removed here. */
const OWN_FLOW: ReadonlySet<string> = new Set([DUPLICATE_SUSPECTED, DEPENDENCY_MISSING]);

/**
 * Ops the user may remove from the phone (confirmed, kept in the local operation log): any op the server refused
 * (FAILED), except those with their own flow; the left-scope marker too. Server wins: the record is loaded again.
 */
export function canDiscard(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'>): boolean {
  if (op.status !== 'FAILED' || !op.lastErrorCode) return false;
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
export function isFinalRefusal(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'>): boolean {
  if (op.status !== 'FAILED' || !retryUseless(op)) return false;
  if (op.lastErrorCode === 'EVIDENCE_REQUIRED') {
    const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
    const missing = Array.isArray(d.missing) ? d.missing : Array.isArray(d.anyOf) ? d.anyOf : [];
    if (missing.some((k) => typeof k === 'string' && FIXABLE_EVIDENCE.has(k))) return false;
  }
  return true;
}
