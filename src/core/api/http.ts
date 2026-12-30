import { sessionChanged, sessionNumber } from './refreshTurn';
import { ApiError, type ApiEnvelope, isAlreadySaved, isRetryableCode, toErrorCode } from './types';

export type HttpContext = {
  baseUrl: string;
  platform: string;
  appVersion: string;
  buildNumber: number;
  getOrgCode: () => string | null;
  getDeviceId: () => string | null;
  getAccessToken: () => string | null;
  /** Exchanges the refresh token (single-flight here). See RefreshOutcome. */
  refresh: () => Promise<RefreshOutcome>;
  /** Server says this build/tenant is blocked, or the session definitively ended (UNAUTHENTICATED). */
  onBlocked: (code: 'FORCE_UPDATE_REQUIRED' | 'MAINTENANCE_BLOCKED' | 'DEVICE_REVOKED' | 'UNAUTHENTICATED', details?: Record<string, unknown>) => void;
  uuid: () => string;
  /**
   * Backend b2e4d64: a write answered 409 ALREADY_SAVED (the first attempt with its key was saved): the caller counts it
   * as done; the app reads the current state (a sync). Optional (headless tracking does not need it).
   */
  onAlreadySaved?: (path: string) => void;
  /** The session a call belongs to, when that is not the one at the moment it is made (the sending behind the screen). */
  session?: () => number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Result of a refresh attempt:
 *  - token: new access token, the call is retried once;
 *  - transient: network / timeout / 429 / 5xx / 409 — tokens are KEPT and this (retryable) error is thrown so
 *    callers (sync) back off and try later;
 *  - rejected: the server refused. UNAUTHENTICATED / TOKEN_EXPIRED → the session ends (onBlocked). Account-state
 *    codes (ACCOUNT_INACTIVE, TENANT_SUSPENDED, DEVICE_REVOKED, …) were already handled once by the API
 *    interceptor with their own notice, so the client only rethrows that error.
 */
export type RefreshOutcome =
  | { token: string }
  | { transient: ApiError }
  | { rejected: true; code: string; error?: ApiError };

/** Only these 401 codes mean "access token no longer valid" (INVALID_CREDENTIALS etc. never trigger a refresh). */
const REFRESHABLE = new Set(['UNAUTHENTICATED', 'TOKEN_EXPIRED']);
/** 401 reasons (C4) where a refresh cannot help: the whole session is gone. */
const FINAL_REASONS = new Set(['SESSION_REVOKED', 'REFRESH_TOKEN_REUSE']);

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  idempotencyKey?: string;
  query?: Record<string, string | number | undefined | null>;
  /** Return { data, pagination } of the envelope (keyset-paged lists) instead of data only. */
  envelope?: boolean;
};

export function createHttpClient(ctx: HttpContext) {
  const doFetch = ctx.fetchImpl ?? fetch;
  /** One refresh for all calls of a session; the next person's calls never wait for, or get, the answer to another's. */
  let refreshing: { session: number; outcome: Promise<RefreshOutcome> } | null = null;

  async function send<T>(path: string, opts: RequestOptions, retried: boolean, mine: number): Promise<T> {
    const qs = opts.query
      ? '?' +
        Object.entries(opts.query)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join('&')
      : '';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Request-Id': ctx.uuid(),
      'X-App-Platform': ctx.platform,
      'X-App-Version': ctx.appVersion,
      'X-App-Build': String(ctx.buildNumber),
      // Simulator run M2: API answers (tokens, personal data) must never land in the OS HTTP cache (iOS NSURLCache,
      // Android OkHttp). React Native / Expo expose no call to clear that cache, so nothing is let into it: every API
      // request says no-store (request directive, RFC 9111 §5.2.1.5) and fetch skips the cache (`cache: 'no-store'`).
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    };
    const org = ctx.getOrgCode();
    if (org) headers['X-Organization-Code'] = org;
    const device = ctx.getDeviceId();
    if (device) headers['X-Device-Id'] = device;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    if (opts.auth !== false) {
      const token = ctx.getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    // The time counts until the whole answer is here: headers can come and the body never does.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, refuse) => {
      timer = setTimeout(() => {
        refuse(new ApiError('TIMEOUT', 'Request timed out', true));
        controller.abort();
      }, ctx.timeoutMs ?? 20_000);
    });
    tooLong.catch(() => undefined);
    let res: Response;
    let json: ApiEnvelope<T> | null = null;
    try {
      const asked = doFetch(ctx.baseUrl + path + qs, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
        cache: 'no-store',
      });
      res = await Promise.race([asked, tooLong]);
      const answer = res;
      const body = (async () => (await answer.json()) as ApiEnvelope<T>)().catch((e: unknown) => {
        if (controller.signal.aborted) throw e;
        return null; // not JSON: the status decides
      });
      json = await Promise.race([body, tooLong]);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      const aborted = (e as Error)?.name === 'AbortError';
      throw new ApiError(aborted ? 'TIMEOUT' : 'NETWORK_ERROR', aborted ? 'Request timed out' : 'Network unavailable', true);
    } finally {
      clearTimeout(timer);
    }

    if (json && json.success) return (opts.envelope ? { data: json.data, pagination: json.pagination ?? null } : json.data) as T;

    const code = json && !json.success ? toErrorCode(json.error.code) : res.status >= 500 ? 'NETWORK_ERROR' : 'UNKNOWN';
    const message = json && !json.success ? json.error.message : `HTTP ${res.status}`;
    const retryable = json && !json.success ? json.error.retryable || isRetryableCode(code) : res.status >= 500;

    let details = json && !json.success ? json.error.details : undefined;
    // backend eebae7e: the waiting time of a 503 / 429 also comes as the Retry-After header (seconds)
    const after = Number(res.headers?.get?.('Retry-After') ?? NaN);
    if (Number.isFinite(after) && after > 0 && (details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds === undefined) {
      details = { ...((details as Record<string, unknown> | undefined) ?? {}), retryAfterSeconds: after };
    }
    const error = new ApiError(code, message, retryable, details, res.status);
    if (isAlreadySaved(error)) ctx.onAlreadySaved?.(path);

    if (REFRESHABLE.has(code) && opts.auth !== false && !retried) {
      // Someone else may be signed in by now: their session is not refreshed or ended for this call.
      if (mine !== sessionNumber()) throw sessionChanged();
      const reason = (details as { reason?: unknown } | undefined)?.reason;
      if (typeof reason === 'string' && FINAL_REASONS.has(reason)) {
        ctx.onBlocked('UNAUTHENTICATED', { reason });
        throw error;
      }
      if (refreshing?.session !== mine) {
        const now = { session: mine, outcome: ctx.refresh().finally(() => { if (refreshing === now) refreshing = null; }) };
        refreshing = now;
      }
      const outcome = await refreshing.outcome;
      // Never repeated with another person's token: the server would count this one's work as theirs.
      if (mine !== sessionNumber()) throw sessionChanged();
      if ('token' in outcome) return send<T>(path, opts, true, mine);
      if ('transient' in outcome) throw outcome.transient;
      if (outcome.code === 'UNAUTHENTICATED' || outcome.code === 'TOKEN_EXPIRED') {
        const r = (outcome.error?.details as { reason?: unknown } | undefined)?.reason;
        if (typeof r === 'string') ctx.onBlocked('UNAUTHENTICATED', { reason: r });
        else ctx.onBlocked('UNAUTHENTICATED');
        throw error;
      }
      // Account / tenant / device state: the interceptor already reacted to it on the refresh call.
      throw outcome.error ?? error;
    }
    if (code === 'FORCE_UPDATE_REQUIRED' || code === 'MAINTENANCE_BLOCKED' || code === 'DEVICE_REVOKED') {
      ctx.onBlocked(code);
    }
    throw error;
  }

  return {
    request: <T>(path: string, opts: RequestOptions = {}) => send<T>(path, opts, false, ctx.session?.() ?? sessionNumber()),
  };
}
export type HttpClient = ReturnType<typeof createHttpClient>;
