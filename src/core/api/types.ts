/** Standard API envelope and stable error codes (BUILD_GUIDE Part H.1). */
export const ERROR_CODES = [
  'UNAUTHENTICATED', 'TOKEN_EXPIRED', 'FORBIDDEN', 'CHANNEL_NOT_ALLOWED', 'SCOPE_VIOLATION',
  'TENANT_SUSPENDED', 'SUBSCRIPTION_EXPIRED', 'ENTITLEMENT_NOT_AVAILABLE', 'MODULE_NOT_ENABLED',
  'FEATURE_NOT_INCLUDED', 'USER_LIMIT_EXCEEDED', 'HIERARCHY_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED',
  'STORAGE_LIMIT_EXCEEDED', 'VALIDATION_FAILED', 'INVALID_TRANSITION', 'EVIDENCE_REQUIRED',
  'CONFLICT', 'DUPLICATE', 'NOT_FOUND', 'RATE_LIMITED', 'FORCE_UPDATE_REQUIRED',
  'MAINTENANCE_BLOCKED', 'DEVICE_NOT_ALLOWED', 'DEVICE_REVOKED', 'INTERNAL_ERROR',
  // Phase 2 (auth, sessions, devices) — PHASE2_CONTRACT §1
  'INVALID_CREDENTIALS', 'ACCOUNT_INACTIVE', 'ACCOUNT_LOCKED', 'DEVICE_LIMIT_REACHED', 'PASSWORD_POLICY_FAILED',
  // Phase 6 (PHASE6_CONTRACT §0). Approvals use CONFLICT / FORBIDDEN + details.reason (§11.6), no codes of their own.
  'UNSUPPORTED_OPERATOR',
  // Phase 7 (PHASE7_CONTRACT §4): 409 with details { candidates } — create / update of a suspected duplicate customer.
  'DUPLICATE_SUSPECTED',
  // Phase 7 §11.6: 409 with details { impact } — a beat change with future work needs confirmImpact (web only today).
  'IMPACT_CONFIRMATION_REQUIRED',
  // Phase 8 (PHASE8_CONTRACT §11.0): 409 { metricCode?, nodeId?, parentValue, allocated, remaining } — target shares.
  'EXCEEDS_PARENT',
  // Phase 9 (PHASE9_CONTRACT §10.8): 403 { disclosureVersion, policyHash } — GPS batch without current consent;
  // 409 { available, requested } — leave beyond the balance.
  'CONSENT_REQUIRED', 'INSUFFICIENT_BALANCE',
  // Phase 11 (PHASE11_CONTRACT 13.B7a): exports are made on the web; the phone only has to name them, never UNKNOWN.
  'EXPORT_NOT_READY', 'EXPORT_EXPIRED', 'EXPORT_SCOPE_CHANGED',
  // Phase 11 (contract §9): 503 of a report that ran too long, or of a report file whose days are still being prepared;
  // reports are on the web only.
  'REPORT_TIMEOUT', 'REPORT_BUILDING',
  // Phase 11 (P11-C82): 409 — the request names another person than the signed-in one (`forUserId`); nothing was stored.
  'PERSON_MISMATCH',
  // client-side only
  'NETWORK_ERROR', 'TIMEOUT', 'UNKNOWN',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type ApiSuccess<T> = {
  success: true;
  data: T;
  meta: { requestId: string; timestamp: string };
  pagination?: { nextCursor: string | null; hasMore: boolean };
};
export type ApiFailure = {
  success: false;
  error: { code: ErrorCode; message: string; details?: unknown; retryable: boolean };
  meta: { requestId: string };
};
export type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

export class ApiError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly details?: unknown,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function toErrorCode(code: unknown): ErrorCode {
  return (ERROR_CODES as readonly string[]).includes(code as string) ? (code as ErrorCode) : 'UNKNOWN';
}

/** Error codes that are not the user's fault and are worth retrying automatically. */
export function isRetryableCode(code: ErrorCode): boolean {
  return code === 'NETWORK_ERROR' || code === 'TIMEOUT' || code === 'RATE_LIMITED' || code === 'INTERNAL_ERROR';
}

/** The server refuses this record to me: no permission, outside my scope, or (the same answer on purpose) not found. */
export function isNoAccess(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'FORBIDDEN' || e.code === 'SCOPE_VIOLATION' || e.code === 'NOT_FOUND');
}

/** Safely read a number from `error.details` (e.g. retryAfterSeconds, maxDevices). */
export function detailNumber(e: unknown, key: string): number | null {
  const d = e instanceof ApiError ? (e.details as Record<string, unknown> | undefined) : undefined;
  const v = d?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
/** details.reason of an ApiError or a sync TransportError (same shape: code + details). */
function reasonOf(e: unknown): string | null {
  const d = e && typeof e === 'object' ? (e as { details?: unknown }).details : null;
  const r = d && typeof d === 'object' ? (d as { reason?: unknown }).reason : null;
  return typeof r === 'string' ? r : null;
}
/**
 * Backend b2e4d64 (P11-K25): 409 CONFLICT reason ALREADY_SAVED, retryable false — the first attempt with this
 * Idempotency-Key was saved; its answer was lost. Counts as done (never as a refusal); then read the current state.
 */
export function isAlreadySaved(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'CONFLICT' && reasonOf(e) === 'ALREADY_SAVED';
}
/**
 * Backend 58f69c9 (P11-K27): 503 INTERNAL_ERROR reason RESULT_UNKNOWN — it is not known whether it was saved. Never a
 * reason to drop work: retryable → the same key again; otherwise read the state first and decide by it.
 */
export function isResultUnknown(e: unknown): boolean {
  return reasonOf(e) === 'RESULT_UNKNOWN';
}
/**
 * P11-C82: 409 — the server has somebody else signed in. Nothing was stored and no id used up: the work stays on the
 * phone as it was and goes when its own person is signed in. Never a reason to drop it, never sent without the name.
 */
export const isPersonMismatch = (e: unknown): boolean => e instanceof ApiError && e.code === 'PERSON_MISMATCH';
/**
 * Third review of 12f7f38 (9): the server forgets an Idempotency-Key 24 hours after it saw it. An entry whose repeat
 * would add a second record (a comment, a profile correction request) that has only got RESULT_UNKNOWN since then is
 * no longer sent by itself: "Could not be confirmed yet", and the person decides. One hour short of the 24 as margin
 * (the key was saved a little before the first unknown answer came).
 */
export const RESULT_UNKNOWN_ASK_AFTER_MS = 23 * 3_600_000;

/** C4: why a 401 UNAUTHENTICATED ended the session (details.reason). */
export const SESSION_END_REASONS = ['REFRESH_TOKEN_REUSE', 'SESSION_REVOKED', 'SESSION_EXPIRED', 'TOKEN_INVALID'] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];
export function sessionEndReason(e: unknown): SessionEndReason | null {
  const r = detailString(e, 'reason');
  return r && (SESSION_END_REASONS as readonly string[]).includes(r) ? (r as SessionEndReason) : null;
}

/** Safely read a string from `error.details` (e.g. TENANT_SUSPENDED status). */
export function detailString(e: unknown, key: string): string | null {
  const d = e instanceof ApiError ? (e.details as Record<string, unknown> | undefined) : undefined;
  const v = d?.[key];
  return typeof v === 'string' ? v : null;
}
