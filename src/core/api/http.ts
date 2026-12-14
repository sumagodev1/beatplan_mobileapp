import { ApiError, type ApiEnvelope, isRetryableCode, toErrorCode } from './types';

export type HttpContext = {
  baseUrl: string;
  platform: string;
  appVersion: string;
  buildNumber: number;
  getOrgCode: () => string | null;
  getDeviceId: () => string | null;
  getAccessToken: () => string | null;
  /** Returns a new access token or null (then the user must log in again). Single-flight. */
  refresh: () => Promise<string | null>;
  /** Server says this build/tenant is blocked: move the app to the gate screen. */
  onBlocked: (code: 'FORCE_UPDATE_REQUIRED' | 'MAINTENANCE_BLOCKED' | 'DEVICE_REVOKED' | 'UNAUTHENTICATED') => void;
  uuid: () => string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  idempotencyKey?: string;
  query?: Record<string, string | number | undefined | null>;
};

export function createHttpClient(ctx: HttpContext) {
  const doFetch = ctx.fetchImpl ?? fetch;
  let refreshing: Promise<string | null> | null = null;

  async function send<T>(path: string, opts: RequestOptions, retried: boolean): Promise<T> {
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
    const timer = setTimeout(() => controller.abort(), ctx.timeoutMs ?? 20_000);
    let res: Response;
    try {
      res = await doFetch(ctx.baseUrl + path + qs, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
    } catch (e) {
      const aborted = (e as Error)?.name === 'AbortError';
      throw new ApiError(aborted ? 'TIMEOUT' : 'NETWORK_ERROR', aborted ? 'Request timed out' : 'Network unavailable', true);
    } finally {
      clearTimeout(timer);
    }

    let json: ApiEnvelope<T> | null = null;
    try {
      json = (await res.json()) as ApiEnvelope<T>;
    } catch {
      json = null;
    }

    if (json && json.success) return json.data;

    const code = json && !json.success ? toErrorCode(json.error.code) : res.status >= 500 ? 'NETWORK_ERROR' : 'UNKNOWN';
    const message = json && !json.success ? json.error.message : `HTTP ${res.status}`;
    const retryable = json && !json.success ? json.error.retryable || isRetryableCode(code) : res.status >= 500;

    if ((code === 'TOKEN_EXPIRED' || res.status === 401) && opts.auth !== false && !retried) {
      refreshing ??= ctx.refresh().finally(() => (refreshing = null));
      const token = await refreshing;
      if (token) return send<T>(path, opts, true);
      ctx.onBlocked('UNAUTHENTICATED');
    }
    if (code === 'FORCE_UPDATE_REQUIRED' || code === 'MAINTENANCE_BLOCKED' || code === 'DEVICE_REVOKED') {
      ctx.onBlocked(code);
    }
    throw new ApiError(code, message, retryable, json && !json.success ? json.error.details : undefined, res.status);
  }

  return {
    request: <T>(path: string, opts: RequestOptions = {}) => send<T>(path, opts, false),
  };
}
export type HttpClient = ReturnType<typeof createHttpClient>;
