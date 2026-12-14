import { describeError, isAccountStateError, policyFailures } from '../core/api/errorText';
import { withErrorInterceptor } from '../core/api/interceptor';
import { ApiError, ERROR_CODES } from '../core/api/types';
import type { BeatplanApi } from '../core/api/contracts';
import en from '../i18n/locales/en.json';
import hi from '../i18n/locales/hi.json';
import mr from '../i18n/locales/mr.json';

const err = (code: ConstructorParameters<typeof ApiError>[0], details?: unknown) => new ApiError(code, 'x', false, details);
const has = (key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en) !== undefined;

describe('error → translated message', () => {
  it('rate limit / lockout include the server wait time', () => {
    expect(describeError(err('RATE_LIMITED', { retryAfterSeconds: 20 }))).toEqual({ key: 'errors.RATE_LIMITED_seconds', params: { seconds: 20 } });
    expect(describeError(err('ACCOUNT_LOCKED', { retryAfterSeconds: 900 }))).toEqual({ key: 'errors.ACCOUNT_LOCKED_minutes', params: { minutes: 15 } });
    expect(describeError(err('ACCOUNT_LOCKED'))).toEqual({ key: 'errors.ACCOUNT_LOCKED' });
  });
  it('tenant status and device limit details', () => {
    expect(describeError(err('TENANT_SUSPENDED', { status: 'EXPIRED' })).key).toBe('errors.TENANT_EXPIRED');
    expect(describeError(err('TENANT_SUSPENDED', { status: 'ARCHIVED' })).key).toBe('errors.TENANT_ARCHIVED');
    expect(describeError(err('DEVICE_LIMIT_REACHED', { maxDevices: 2 }))).toEqual({ key: 'errors.DEVICE_LIMIT_REACHED_max', params: { count: 2 } });
  });
  it('every Phase 2 error code has an English message', () => {
    for (const code of ['INVALID_CREDENTIALS', 'ACCOUNT_INACTIVE', 'ACCOUNT_LOCKED', 'DEVICE_LIMIT_REACHED', 'PASSWORD_POLICY_FAILED', 'CHANNEL_NOT_ALLOWED', 'TENANT_SUSPENDED', 'DEVICE_REVOKED', 'RATE_LIMITED'] as const) {
      expect(has(describeError(err(code)).key)).toBe(true);
    }
  });
  it('every error code (incl. Phase 3 entitlement / quota codes) has a message in en, hi and mr', () => {
    for (const dict of [en, hi, mr] as unknown as { errors: Record<string, string> }[]) {
      expect(ERROR_CODES.filter((c) => !dict.errors[c])).toEqual([]);
    }
  });
  it('non-API errors → UNKNOWN; account-state codes are recognised', () => {
    expect(describeError(new Error('boom'))).toEqual({ key: 'errors.UNKNOWN' });
    expect(isAccountStateError(err('DEVICE_LIMIT_REACHED'))).toBe(true);
    expect(isAccountStateError(err('INVALID_CREDENTIALS'))).toBe(false);
  });
  it('maps PASSWORD_POLICY_FAILED details.rules to known rules only', () => {
    expect(policyFailures(err('PASSWORD_POLICY_FAILED', { rules: ['upper', 'weird', 'digit'] }))).toEqual(['upper', 'digit']);
    expect(policyFailures(err('INVALID_CREDENTIALS'))).toEqual([]);
  });
});

describe('API error interceptor', () => {
  it('sees errors from every method (incl. sync) and re-throws them unchanged', async () => {
    const revoked = err('DEVICE_REVOKED', { wipe: true });
    const api = { syncPull: jest.fn(async () => Promise.reject(revoked)), me: jest.fn(async () => ({ ok: 1 })) } as unknown as BeatplanApi;
    const seen: unknown[] = [];
    const wrapped = withErrorInterceptor(api, (e, method) => seen.push([method, e]));
    await expect(wrapped.syncPull('customers', null)).rejects.toBe(revoked);
    await expect(wrapped.me()).resolves.toEqual({ ok: 1 });
    expect(seen).toEqual([['syncPull', revoked]]);
  });
  it('a throwing handler never masks the original error', async () => {
    const e = err('NETWORK_ERROR');
    const api = { me: async () => Promise.reject(e) } as unknown as BeatplanApi;
    const wrapped = withErrorInterceptor(api, () => {
      throw new Error('handler bug');
    });
    await expect(wrapped.me()).rejects.toBe(e);
  });
});
