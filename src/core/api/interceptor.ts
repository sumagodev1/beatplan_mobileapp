import type { BeatplanApi } from './contracts';

/**
 * Wraps every API method so app-wide error handling (device revoked → wipe, force update,
 * maintenance, account/tenant state during a session) runs for EVERY call — including sync,
 * and in mock mode where requests never pass through the HTTP client. The error is re-thrown.
 * Each error object is handled ONCE: e.g. ACCOUNT_INACTIVE from /auth/refresh is rethrown by the HTTP client
 * from the call that needed the refresh, and must not end the session (or wipe) a second time.
 */
export function withErrorInterceptor(api: BeatplanApi, onError: (e: unknown, method: keyof BeatplanApi) => void): BeatplanApi {
  const wrapped = {} as Record<string, unknown>;
  const seen = new WeakSet<object>();
  for (const key of Object.keys(api) as (keyof BeatplanApi)[]) {
    const fn = api[key] as unknown as (...args: unknown[]) => Promise<unknown>;
    wrapped[key] = (...args: unknown[]) =>
      fn(...args).catch((e: unknown) => {
        const isObject = typeof e === 'object' && e !== null;
        if (isObject && seen.has(e)) throw e;
        if (isObject) seen.add(e);
        try {
          onError(e, key);
        } catch {
          /* handler must never mask the original error */
        }
        throw e;
      });
  }
  return wrapped as unknown as BeatplanApi;
}
