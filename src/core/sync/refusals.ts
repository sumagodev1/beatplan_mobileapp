/** Refused sync ops the user cannot fix by retrying (Sync centre › Issues): what they need instead. */
import { attendanceDayOf, CORRECTION_REASONS } from '../api/errorText';
import { CUSTOMER_LEFT_SCOPE, type OutboxOperation } from './types';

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

/** Ops the user may remove from the phone (kept in the local operation log): they can never be sent as they are. */
export function canDiscard(op: Pick<OutboxOperation, 'status' | 'lastErrorCode' | 'lastErrorDetails' | 'payload'>): boolean {
  const d = (op.lastErrorDetails ?? {}) as Record<string, unknown>;
  const leftScope = op.lastErrorCode === CUSTOMER_LEFT_SCOPE.code && d.reason === CUSTOMER_LEFT_SCOPE.reason;
  return (op.status === 'FAILED' && leftScope) || !!correctionNeeded(op) || alreadyOnServer(op);
}
