import { ApiError, detailNumber, detailString } from './types';
import { approvalErrorReason } from '../approvals';
import { isPasswordRule, type PasswordRule } from '../../validation/password';

export type ErrorText = { key: string; params?: Record<string, unknown> };

/** Codes that mean "you cannot use the app with this account/device" → full state screen, not an inline error. */
export const ACCOUNT_STATE_CODES = ['ACCOUNT_INACTIVE', 'TENANT_SUSPENDED', 'DEVICE_LIMIT_REACHED', 'CHANNEL_NOT_ALLOWED', 'DEVICE_REVOKED', 'DEVICE_NOT_ALLOWED'] as const;
export type AccountStateCode = (typeof ACCOUNT_STATE_CODES)[number];
export function isAccountStateError(e: unknown): e is ApiError & { code: AccountStateCode } {
  return e instanceof ApiError && (ACCOUNT_STATE_CODES as readonly string[]).includes(e.code);
}

/** Error → i18n key + params (pure, testable). Unknown codes fall back to errors.UNKNOWN in the hook. */
export function describeError(e: unknown): ErrorText {
  if (!(e instanceof ApiError)) return { key: 'errors.UNKNOWN' };
  const retry = detailNumber(e, 'retryAfterSeconds');
  if ((e.code === 'RATE_LIMITED' || e.code === 'ACCOUNT_LOCKED') && retry !== null && retry > 0) {
    return retry >= 120
      ? { key: `errors.${e.code}_minutes`, params: { minutes: Math.ceil(retry / 60) } }
      : { key: `errors.${e.code}_seconds`, params: { seconds: Math.ceil(retry) } };
  }
  if (e.code === 'TENANT_SUSPENDED') {
    const status = detailString(e, 'status');
    if (status === 'EXPIRED' || status === 'ARCHIVED') return { key: `errors.TENANT_${status}` };
  }
  if (e.code === 'DEVICE_LIMIT_REACHED') {
    const max = detailNumber(e, 'maxDevices');
    if (max !== null) return { key: 'errors.DEVICE_LIMIT_REACHED_max', params: { count: max } };
  }
  // PHASE6_CONTRACT §11.6: approvals errors are CONFLICT / FORBIDDEN + details.reason (no approval-specific codes).
  const approval = approvalErrorReason(e);
  if (approval) {
    if (approval === 'NOT_APPROVER' && detailString(e, 'scope') === 'OUT_OF_SCOPE') return { key: 'errors.approval.NOT_APPROVER_OUT_OF_SCOPE' };
    return { key: `errors.approval.${approval}` };
  }
  if (e.code === 'FORBIDDEN') {
    // PHASE4_CONTRACT §7: field action before the location disclosure / a permission the role does not have.
    if (detailString(e, 'reason') === 'LOCATION_DISCLOSURE') return { key: 'errors.FORBIDDEN_LOCATION_DISCLOSURE' };
    if (detailString(e, 'permission') || detailString(e, 'capability')) return { key: 'errors.FORBIDDEN_permission' };
  }
  return { key: `errors.${e.code}` };
}

/** PASSWORD_POLICY_FAILED details.rules[] → known rule keys (unknown rule names are ignored). */
export function policyFailures(e: unknown): PasswordRule[] {
  if (!(e instanceof ApiError) || e.code !== 'PASSWORD_POLICY_FAILED') return [];
  const rules = (e.details as { rules?: unknown } | undefined)?.rules;
  return Array.isArray(rules) ? rules.filter(isPasswordRule) : [];
}
