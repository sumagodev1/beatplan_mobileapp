/** Standard API envelope and stable error codes (BUILD_GUIDE Part H.1). */
export const ERROR_CODES = [
  'UNAUTHENTICATED', 'TOKEN_EXPIRED', 'FORBIDDEN', 'CHANNEL_NOT_ALLOWED', 'SCOPE_VIOLATION',
  'TENANT_SUSPENDED', 'SUBSCRIPTION_EXPIRED', 'ENTITLEMENT_NOT_AVAILABLE', 'MODULE_NOT_ENABLED',
  'FEATURE_NOT_INCLUDED', 'USER_LIMIT_EXCEEDED', 'HIERARCHY_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED',
  'STORAGE_LIMIT_EXCEEDED', 'VALIDATION_FAILED', 'INVALID_TRANSITION', 'EVIDENCE_REQUIRED',
  'CONFLICT', 'DUPLICATE', 'NOT_FOUND', 'RATE_LIMITED', 'FORCE_UPDATE_REQUIRED',
  'MAINTENANCE_BLOCKED', 'DEVICE_NOT_ALLOWED', 'DEVICE_REVOKED',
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
  return code === 'NETWORK_ERROR' || code === 'TIMEOUT' || code === 'RATE_LIMITED';
}
